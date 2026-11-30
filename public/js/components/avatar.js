import { h } from '../core/dom.js';
import { PRESETS, renderPreset, presetBlob } from './avatarPresets.js';

// Avatars are served by /api/avatars/<name>: the uploaded picture, or a generated
// pattern when none exists. Browsers cache them for a few minutes; after an upload
// bumpAvatar() adds a version so the change shows immediately.
const versions = new Map();

export function bumpAvatar(name) {
  versions.set(String(name).toLowerCase(), Date.now());
  // Every copy already on the page (header, sidebar, lists) switches at once.
  const base = `/api/avatars/${encodeURIComponent(name)}`;
  for (const img of document.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    if (src === base || src.startsWith(`${base}?`)) img.setAttribute('src', avatarUrl(name));
  }
}

export function avatarUrl(name) {
  const v = versions.get(String(name).toLowerCase());
  return `/api/avatars/${encodeURIComponent(name)}${v ? `?v=${v}` : ''}`;
}

export function avatar(name, { size = 32, className = '' } = {}) {
  return h('span', {
    class: `avatar ${className}`.trim(),
    style: { width: `${size}px`, height: `${size}px` },
  }, h('img', { src: avatarUrl(name), alt: `@${name}`, width: size, height: size, loading: 'lazy', decoding: 'async' }));
}

// Upload control used by profile and organization settings.
export function avatarUploader({ name, uploadUrl, removeUrl, onChange }) {
  const preview = h('span', null, avatar(name, { size: 160, className: 'avatar-large' }));
  const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', hidden: true });
  const status = h('p', { class: 'form-note' }, 'PNG, JPEG, GIF or WebP, up to 1 MB.');
  const csrf = () => decodeURIComponent((document.cookie.match(/(?:^|;\s*)kex_csrf=([^;]+)/) || [])[1] || '');
  const refresh = () => { bumpAvatar(name); preview.replaceChildren(avatar(name, { size: 160, className: 'avatar-large' })); onChange?.(); };
  async function upload(blob, type, done = 'Profile picture updated.') {
    status.textContent = 'Saving…';
    const res = await fetch(uploadUrl, { method: 'PUT', credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf(), 'Content-Type': type || 'application/octet-stream' }, body: blob });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { status.textContent = data.error || `Upload failed (${res.status})`; return false; }
    status.textContent = done;
    refresh();
    return true;
  }
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    if (file.size > 1024 * 1024) { status.textContent = 'That image is larger than 1 MB.'; return; }
    if (await upload(file, file.type)) markChosen(null);
  });

  // Ready-made pictures: clicking one draws it as a PNG and saves it.
  const presetButtons = [];
  function markChosen(id) { for (const b of presetButtons) b.setAttribute('aria-pressed', String(b.dataset.preset === id)); }
  const presetGrid = h('div', { class: 'avatar-presets', role: 'group', 'aria-label': 'Ready-made pictures' });
  for (const preset of PRESETS) {
    const btn = h('button', {
      class: 'avatar-preset', type: 'button', title: preset.label, 'aria-label': `Use ${preset.label}`, 'aria-pressed': 'false', dataset: { preset: preset.id },
      onClick: async () => {
        if (presetGrid.getAttribute('aria-busy') === 'true') return;
        presetGrid.setAttribute('aria-busy', 'true');
        btn.classList.add('is-saving');
        try {
          const blob = await presetBlob(preset, name);
          if (await upload(blob, 'image/png', `Now using “${preset.label}”.`)) markChosen(preset.id);
        } catch (err) { status.textContent = err.message; }
        btn.classList.remove('is-saving');
        presetGrid.removeAttribute('aria-busy');
      },
    });
    presetButtons.push(btn);
    presetGrid.appendChild(btn);
    renderPreset(preset, name, 96).then((c) => btn.appendChild(h('img', { src: c.toDataURL('image/png'), alt: '', width: 40, height: 40 })));
  }

  const remove = removeUrl && h('button', {
    class: 'btn btn-sm', type: 'button',
    onClick: async () => {
      const res = await fetch(removeUrl, { method: 'DELETE', credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf() } });
      status.textContent = res.ok ? 'Picture removed.' : 'Could not remove the picture.';
      if (res.ok) refresh();
    },
  }, 'Remove');
  return h('div', { class: 'avatar-uploader' }, preview,
    h('div', { class: 'flex gap-2 mt-2' }, h('button', { class: 'btn btn-sm', type: 'button', onClick: () => input.click() }, 'Upload new picture'), remove),
    input, status,
    h('p', { class: 'avatar-presets-title' }, 'Or pick one'),
    presetGrid);
}
