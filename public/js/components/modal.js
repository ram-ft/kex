import { h } from '../core/dom.js';
import { icon } from './icons.js';

// Opens a native <dialog> as a modal. Returns { dialog, close }.
export function openModal({ title, body, footer, className = 'dialog', onClose }) {
  const dialog = h('dialog', { class: className, 'aria-label': title },
    title && h('div', { class: 'dialog-header' },
      h('h2', { class: 'dialog-title' }, title),
      h('button', { class: 'btn btn-invisible btn-icon', type: 'button', 'aria-label': 'Close', onClick: () => close() }, icon('x'))),
    body && h('div', { class: 'dialog-body' }, body),
    footer && h('div', { class: 'dialog-footer' }, footer));

  function close(result) {
    if (!dialog.open) return;
    dialog.close();
    dialog.remove();
    onClose?.(result);
  }
  dialog.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
  document.body.appendChild(dialog);
  dialog.showModal();
  return { dialog, close };
}

// Confirmation for destructive actions. Optionally requires typing a phrase.
// Resolves true when confirmed.
export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = true, requireText }) {
  return new Promise((resolve) => {
    let input;
    const confirmBtn = h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'button', disabled: Boolean(requireText) }, confirmLabel);
    const body = h('div', null,
      h('p', null, message),
      requireText && h('div', { class: 'form-group mt-3' },
        h('label', { for: 'confirm-text' }, 'To confirm, type ', h('strong', null, requireText), ' below:'),
        input = h('input', {
          id: 'confirm-text', class: 'form-control', autocomplete: 'off', spellcheck: 'false',
          onInput: () => { confirmBtn.disabled = input.value !== requireText; },
        })));
    const m = openModal({
      title,
      body,
      footer: [h('button', { class: 'btn', type: 'button', onClick: () => m.close(false) }, 'Cancel'), confirmBtn],
      onClose: (r) => resolve(r === true),
    });
    confirmBtn.addEventListener('click', () => m.close(true));
    (input || confirmBtn).focus();
  });
}
