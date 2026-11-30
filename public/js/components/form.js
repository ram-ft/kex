import { h } from '../core/dom.js';
import { icon } from './icons.js';
import { ApiError } from '../core/api.js';
import { flash } from './ui.js';

let uid = 0;

// Labelled input with hint and error slot. Returns { group, input, setError }.
export function field({ name, label, type = 'text', value = '', placeholder, hint, required, autocomplete, multiline, maxlength, rows, inputClass = '' }) {
  const id = `f-${name}-${++uid}`;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const tag = multiline ? 'textarea' : 'input';
  const input = h(tag, {
    id, name, class: `form-control ${inputClass}`.trim(), type: multiline ? undefined : type, value, placeholder,
    required, autocomplete, maxlength, rows, 'aria-describedby': hint ? hintId : undefined,
  });
  const error = h('div', { class: 'form-error', id: errorId, hidden: true });
  const group = h('div', { class: 'form-group' },
    label && h('label', { for: id }, label),
    input,
    hint && h('div', { class: 'form-note', id: hintId }, hint),
    error);
  function setError(message) {
    group.classList.toggle('has-error', Boolean(message));
    error.hidden = !message;
    error.replaceChildren(...(message ? [icon('alert', { size: 12 }), message] : []));
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (message) input.setAttribute('aria-describedby', errorId);
    else if (hint) input.setAttribute('aria-describedby', hintId);
    else input.removeAttribute('aria-describedby');
  }
  return { group, input, setError };
}

// Shows API validation errors on matching fields and a banner for the rest.
// fields: { name: fieldObject }. banner: element to fill with a general error.
export function showErrors(err, fields, banner) {
  for (const f of Object.values(fields)) f.setError('');
  if (banner) banner.replaceChildren();
  const fieldErrors = err instanceof ApiError ? err.fields : {};
  let shown = false;
  for (const [name, message] of Object.entries(fieldErrors)) {
    const key = name.split('.')[0];
    if (fields[name]) { fields[name].setError(message); shown = true; }
    else if (fields[key]) { fields[key].setError(message); shown = true; }
  }
  if (!shown && banner) banner.replaceChildren(flash(err.message || 'Something went wrong.', 'error'));
  const firstBad = Object.values(fields).find((f) => f.input.getAttribute('aria-invalid') === 'true');
  firstBad?.input.focus();
}
