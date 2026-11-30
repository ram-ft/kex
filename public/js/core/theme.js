// Theme is stored on the account (server) and mirrored to localStorage so
// signed-out pages and first paint use the last choice.
const KEY = 'kex.theme';
const THEMES = ['system', 'light', 'dark'];

export function storedTheme() {
  try {
    const t = localStorage.getItem(KEY);
    return THEMES.includes(t) ? t : 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(theme) {
  const t = THEMES.includes(theme) ? theme : 'system';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(KEY, t); } catch { /* storage unavailable */ }
}

export function currentTheme() {
  return document.documentElement.dataset.theme || 'system';
}
