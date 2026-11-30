// Status messages are no longer shown on screen (no alert pop-ups). Pages keep
// calling toast() so screen-reader users still hear what happened: the text is
// written into a visually hidden live region.
export function toast(message, { type = 'success' } = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  root.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
  // Clear first so the same message twice is announced twice.
  root.textContent = '';
  setTimeout(() => { root.textContent = String(message); }, 50);
  if (type === 'error') console.warn(message);
}
