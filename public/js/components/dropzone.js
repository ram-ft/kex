import { h, replace } from '../core/dom.js';
import { api } from '../core/api.js';
import { icon } from './icons.js';
import { simpleDrop } from './simpleDrop.js';

// File uploader: a minimal borderless drop area (simpleDrop.js) that is both
// the picker and the progress, then a plain list of files and a footer. Files are queued here and committed together by the page (one git
// commit); each row's hairline divider doubles as its progress bar, driven by
// the real bytes sent for that file (XMLHttpRequest upload progress).
//   • Dragging a file anywhere over the window lights the panel; a drop that
//     misses it doesn't make the browser open the file.
//   • Files can also be pasted while the panel has focus.
//   • Files that are too large are listed with the reason and never sent.
// Look adapted from kokonutui's File Upload (MIT, kokonut-labs).

export const MAX_FILE = 10 * 1024 * 1024;
export const MAX_TOTAL = 25 * 1024 * 1024;
export const MAX_FILES = 100;

export function humanBytes(n) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  const v = n / 1024 ** i;
  return `${v >= 10 || i === 0 ? Math.round(v) : Number(v.toFixed(1))} ${units[i]}`;
}

const isFileDrag = (e) => Boolean(e.dataTransfer?.types?.includes('Files'));
const isImage = (f) => /^image\/(png|jpe?g|gif|webp|avif|bmp)$/i.test(f.type);
const extensionOf = (name) => {
  const dot = name.lastIndexOf('.');
  return dot <= 0 || dot === name.length - 1 ? 'FILE' : name.slice(dot + 1, dot + 5).toUpperCase();
};

export function fileUploader({ onChange, maxFileSize = MAX_FILE, maxFiles = MAX_FILES, maxTotal = MAX_TOTAL } = {}) {
  const rows = new Map(); // id -> { path, file, state, progress, error, thumb, li }
  let seq = 0;
  let busy = false;
  let windowDrag = false;

  const limits = `Up to ${humanBytes(maxFileSize)} each · ${humanBytes(maxTotal)} and ${maxFiles} files per commit`;
  const pour = simpleDrop({ onFiles: (files) => add(files) });
  pour.setNote(limits);
  const zone = pour.el;
  const notice = h('p', { class: 'fu-notice', role: 'alert', hidden: true });
  const list = h('ul', { class: 'fu-list', 'aria-label': 'Files' });
  const summary = h('output', { class: 'fu-summary', 'aria-live': 'polite' });
  const clearBtn = h('button', { class: 'fu-clear', type: 'button' }, 'Clear');
  const footer = h('div', { class: 'fu-footer', hidden: true }, summary, clearBtn);
  const el = h('div', { class: 'fu' }, zone, notice, list, footer);

  const valid = () => [...rows.values()].filter((r) => r.state !== 'rejected');
  const total = () => valid().reduce((s, r) => s + r.file.size, 0);

  function drawZone() {
    const full = valid().length >= maxFiles;
    pour.setArmed(windowDrag && !full);
    pour.setPickable(!full, 'File limit reached');

  }

  function statusText(r) {
    switch (r.state) {
      case 'queued': return 'Ready';
      case 'preparing': return 'Preparing…';
      case 'uploading': return `${Math.round(r.progress)}%`;
      case 'committing': return 'Committing…';
      case 'done': return 'Uploaded';
      default: return r.error || 'Upload failed';
    }
  }

  function checkMark() {
    return h('svg', { class: 'fu-check', viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
      h('path', { d: 'M3.5 8.5 6.5 11.5 12.5 4.5', pathLength: 1 }));
  }

  function drawRow(id) {
    const r = rows.get(id);
    const failed = r.state === 'error' || r.state === 'rejected';
    const thumb = r.thumb
      ? h('span', { class: 'fu-thumb', 'aria-hidden': 'true', style: { backgroundImage: `url("${r.thumb}")` } })
      : h('span', { class: 'fu-ext', 'aria-hidden': 'true' }, extensionOf(r.path));
    const bar = h('span', {
      class: ['fu-bar', `is-${r.state}`], role: 'progressbar', 'aria-label': `Uploading ${r.path}`,
      'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(r.progress)),
    });
    bar.style.transform = `scaleX(${r.progress / 100})`;
    replace(r.inner,
      thumb,
      h('div', { class: 'fu-main' },
        h('p', { class: 'fu-name', title: r.path }, r.path),
        h('p', { class: ['fu-meta', failed && 'is-failed'] },
          h('span', { class: 'fu-size' }, humanBytes(r.file.size)), h('span', { class: 'fu-dot', 'aria-hidden': 'true' }, '·'), statusText(r))),
      h('div', { class: 'fu-actions' },
        r.state === 'done' && h('span', { class: 'fu-done' }, checkMark()),
        !busy && r.state !== 'done' && h('button', {
          class: 'fu-icon-btn', type: 'button', 'aria-label': `Remove ${r.path}`, title: 'Remove',
          onClick: () => { remove(id); zone.focus({ preventScroll: true }); },
        }, icon('x', { size: 14 }))),
      h('span', { class: 'fu-track', 'aria-hidden': failed ? 'true' : undefined }, bar));
  }

  function drawFooter() {
    const all = [...rows.values()];
    footer.hidden = all.length === 0;
    const done = all.filter((r) => r.state === 'done').length;
    const failed = all.filter((r) => r.state === 'error' || r.state === 'rejected').length;
    const ready = valid().length;
    const uploading = all.some((r) => ['preparing', 'uploading', 'committing', 'done'].includes(r.state));
    replace(summary,
      uploading
        ? [h('strong', null, String(done)), ` of ${ready} uploaded`]
        : [h('strong', null, String(ready)), ` ${ready === 1 ? 'file' : 'files'} ready · ${humanBytes(total())}`],
      failed > 0 && h('span', { class: 'fu-failed' }, ` · ${failed} ${failed === 1 ? 'problem' : 'problems'}`));
    clearBtn.hidden = busy;
    if (total() > maxTotal) showNotice(`Together the files are larger than ${humanBytes(maxTotal)}. Remove some, or push them with git.`);
  }

  function changed() {
    drawZone();
    drawFooter();
    onChange?.();
  }

  function showNotice(text) {
    notice.textContent = text || '';
    notice.hidden = !text;
  }

  function add(files) {
    showNotice('');
    let skipped = 0;
    for (const f of files) {
      const path = (f.webkitRelativePath || f.name).replace(/^\/+/, '');
      // Adding a file with the same path replaces the earlier one.
      for (const [id, r] of rows) if (r.path === path) remove(id, { quiet: true });
      const tooBig = f.size > maxFileSize;
      if (!tooBig && valid().length >= maxFiles) { skipped++; continue; }
      const id = `f${++seq}`;
      const inner = h('div', { class: 'fu-row' });
      const li = h('li', { class: 'fu-item' }, inner);
      rows.set(id, {
        path, file: f, progress: 0, inner, li,
        state: tooBig ? 'rejected' : 'queued',
        error: tooBig ? `Larger than ${humanBytes(maxFileSize)}` : null,
        thumb: !tooBig && isImage(f) ? URL.createObjectURL(f) : null,
      });
      drawRow(id);
      list.appendChild(li);
    }
    if (skipped) showNotice(`${skipped} ${skipped === 1 ? 'file was' : 'files were'} not added. The limit is ${maxFiles}.`);
    changed();
  }

  function remove(id, { quiet = false } = {}) {
    const r = rows.get(id);
    if (!r) return;
    if (r.thumb) URL.revokeObjectURL(r.thumb);
    rows.delete(id);
    r.li.classList.add('is-leaving');
    setTimeout(() => r.li.remove(), 200);
    if (!quiet) { showNotice(''); changed(); }
  }

  function clear() {
    for (const id of [...rows.keys()]) remove(id, { quiet: true });
    showNotice('');
    changed();
    zone.focus({ preventScroll: true });
  }

  clearBtn.addEventListener('click', clear);

  // Window-wide drag: wake the zone, and swallow drops that miss it.
  const ac = new AbortController();
  let depth = 0;
  const alive = () => { if (el.isConnected || !el.dataset.mounted) return true; ac.abort(); return false; };
  const endDrag = (e) => {
    if (!alive()) return;
    if (isFileDrag(e)) e.preventDefault();
    depth = 0;
    windowDrag = false;
    drawZone();
  };
  window.addEventListener('dragenter', (e) => { if (!alive() || !isFileDrag(e)) return; depth++; if (!windowDrag) { windowDrag = true; drawZone(); } }, { signal: ac.signal });
  window.addEventListener('dragleave', (e) => { if (!alive() || !isFileDrag(e)) return; depth = Math.max(0, depth - 1); if (!depth) { windowDrag = false; drawZone(); } }, { signal: ac.signal });
  window.addEventListener('dragover', (e) => { if (alive() && isFileDrag(e)) e.preventDefault(); }, { signal: ac.signal });
  window.addEventListener('drop', endDrag, { signal: ac.signal });
  window.addEventListener('dragend', endDrag, { signal: ac.signal });
  requestAnimationFrame(() => { el.dataset.mounted = '1'; });

  const toBase64 = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

  // Commits every valid file in one request. fields: { branch, dir, message, parent_sha, new_branch }.
  async function commit(url, fields) {
    const entries = [...rows.entries()].filter(([, r]) => r.state !== 'rejected');
    if (!entries.length) return null;
    busy = true;
    pour.setArmed(false);
    const bytes = entries.reduce((sum, [, r]) => sum + r.file.size, 0);
    pour.start(entries.length === 1
      ? { name: entries[0][1].path, size: humanBytes(bytes) }
      : { name: `${entries.length} files`, size: humanBytes(bytes), ext: String(entries.length) });
    let ok = false;
    const redraw = () => { for (const [id] of entries) if (rows.has(id)) drawRow(id); drawFooter(); };
    const enc = new TextEncoder();
    try {
      for (const [, r] of entries) { r.state = 'preparing'; r.progress = 0; r.error = null; }
      redraw();
      // Build the JSON body piece by piece so each file's byte range is known.
      const head = JSON.stringify(fields).slice(0, -1);
      const parts = [enc.encode(`${head}${head.length > 1 ? ',' : ''}"files":[`)];
      let offset = parts[0].length;
      const ranges = [];
      for (let i = 0; i < entries.length; i++) {
        const [, r] = entries[i];
        const b64 = enc.encode(await toBase64(r.file));
        const pre = enc.encode(`${i ? ',' : ''}{"path":${JSON.stringify(r.path)},"content":"`);
        parts.push(pre, b64, enc.encode('"}'));
        ranges.push([offset + pre.length, offset + pre.length + b64.length]);
        offset += pre.length + b64.length + 2;
      }
      parts.push(enc.encode(']}'));
      for (const [, r] of entries) r.state = 'uploading';
      redraw();
      let frame = 0;
      const result = await api.upload(url, new Blob(parts, { type: 'application/json' }), {
        onProgress: (loaded, sent) => {
          // The last few percent are the server writing the commit.
          pour.progress((loaded / Math.max(1, sent)) * 0.94);
          entries.forEach(([, r], i) => {
            const [a, b] = ranges[i];
            r.progress = Math.max(0, Math.min(100, ((loaded - a) / Math.max(1, b - a)) * 100));
            if (r.progress >= 100 || loaded >= sent) { r.progress = 100; r.state = 'committing'; }
          });
          clearTimeout(frame);
          frame = setTimeout(redraw, 30);
        },
      });
      clearTimeout(frame);
      for (const [, r] of entries) { r.progress = 100; r.state = 'done'; }
      redraw();
      await pour.finish();
      ok = true;
      return result;
    } catch (err) {
      for (const [, r] of entries) { r.state = 'error'; r.progress = 0; r.error = 'Not uploaded'; }
      throw err;
    } finally {
      if (!ok) pour.reset();
      busy = false;
      redraw();
      changed();
    }
  }

  drawZone();
  drawFooter();
  return {
    el,
    add,
    clear,
    commit,
    destroy: () => { ac.abort(); pour.destroy(); },
    get size() { return valid().length; },
    get bytes() { return total(); },
    get busy() { return busy; },
    get tooLarge() { return total() > maxTotal; },
  };
}
