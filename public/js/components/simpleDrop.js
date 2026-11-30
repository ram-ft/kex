import { h } from '../core/dom.js';

// Minimal upload area: a soft, borderless surface with one line of text and
// a hint. Click (or Enter/Space) to choose files, drop them on it, or
// paste them. While files upload it shows the real overall progress as a thin
// line, then a check.
//
// const d = simpleDrop({ onFiles }); d.start({ name, size }); d.progress(0..1); await d.finish();
// Also: d.reset(), d.setNote(text), d.setArmed(bool), d.setPickable(bool, why).

export function simpleDrop({ onFiles, label = 'Drop files here or click to browse', multiple = true } = {}) {
  let phase = 'idle'; // idle | uploading | done
  let pickable = true;
  let note = '';
  let file = null;
  let target = 0;
  let finishResolve = null;

  const input = h('input', { type: 'file', multiple, hidden: true, tabindex: '-1' });
  const title = h('span', { class: 'sd-title' });
  const hint = h('span', { class: 'sd-hint' });
  const bar = h('span', { class: 'sd-bar', 'aria-hidden': 'true' }, h('span'));
  const live = h('span', { class: 'sr-only', 'aria-live': 'polite' });
  const el = h('div', { class: 'sd', role: 'button', tabindex: '0' }, h('span', { class: 'sd-text' }, title, hint), bar, live, input);

  function draw() {
    el.classList.toggle('is-uploading', phase === 'uploading');
    el.classList.toggle('is-done', phase === 'done');
    el.setAttribute('aria-disabled', String(phase !== 'idle' || !pickable));
    if (phase === 'idle') {
      title.textContent = pickable ? label : 'File limit reached';
      hint.textContent = pickable ? note : 'Remove a file to add another';
      el.setAttribute('aria-label', `${title.textContent}. ${hint.textContent}`);
    } else if (phase === 'uploading') {
      const pct = Math.round(target * 100);
      title.textContent = `Uploading ${file.name}`;
      hint.textContent = `${file.size} · ${pct}%`;
      bar.firstChild.style.transform = `scaleX(${target})`;
    } else {
      title.textContent = 'Uploaded';
      hint.textContent = `${file.name} · ${file.size}`;
      bar.firstChild.style.transform = 'scaleX(1)';
      live.textContent = `Uploaded ${file.name}`;
    }
  }

  const open = () => { if (phase === 'idle' && pickable) input.click(); };
  el.addEventListener('click', (e) => { if (e.target !== input) open(); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  input.addEventListener('change', () => { const files = Array.from(input.files); input.value = ''; if (files.length) onFiles?.(files); });

  const isFiles = (e) => Boolean(e.dataTransfer?.types?.includes('Files'));
  el.addEventListener('dragover', (e) => {
    if (!isFiles(e) || phase !== 'idle') return;
    e.preventDefault();
    e.dataTransfer.dropEffect = pickable ? 'copy' : 'none';
    if (!el.classList.contains('is-over')) {
      el.classList.add('is-over');
      const n = Array.from(e.dataTransfer.items || []).filter((i) => i.kind === 'file').length;
      title.textContent = pickable ? (n > 1 ? `Release to add ${n} files` : 'Release to add the file') : title.textContent;
    }
  });
  el.addEventListener('dragleave', (e) => {
    if (e.relatedTarget instanceof Node && el.contains(e.relatedTarget)) return;
    el.classList.remove('is-over');
    draw();
  });
  el.addEventListener('drop', (e) => {
    if (!isFiles(e)) return;
    e.preventDefault();
    el.classList.remove('is-over');
    draw();
    if (phase === 'idle' && pickable && e.dataTransfer.files.length) onFiles?.(Array.from(e.dataTransfer.files));
  });
  el.addEventListener('paste', (e) => {
    if (phase === 'idle' && pickable && e.clipboardData?.files?.length) { e.preventDefault(); onFiles?.(Array.from(e.clipboardData.files)); }
  });

  draw();
  return {
    el,
    start({ name, size }) { file = { name, size }; target = 0; phase = 'uploading'; draw(); },
    progress(p) { target = Math.max(target, Math.min(1, p)); if (phase === 'uploading') draw(); },
    // Completes the bar, shows the check, and resolves after a short beat.
    finish() {
      target = 1;
      phase = 'done';
      draw();
      return new Promise((resolve) => { finishResolve = resolve; setTimeout(() => { finishResolve?.(); finishResolve = null; }, 650); });
    },
    reset() { phase = 'idle'; target = 0; file = null; finishResolve?.(); finishResolve = null; bar.firstChild.style.transform = 'scaleX(0)'; draw(); },
    setNote(text) { note = text || ''; draw(); },
    setArmed(on) { el.classList.toggle('is-armed', Boolean(on) && phase === 'idle'); },
    setPickable(on) { pickable = Boolean(on); draw(); },
    get busy() { return phase !== 'idle'; },
    destroy() {},
  };
}
