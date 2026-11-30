import { api } from './api.js';
import { applyTheme } from './theme.js';

// Holds the signed-in user (or null). The server is the source of truth;
// this only mirrors it for rendering.
const listeners = new Set();
let current = { user: null, loaded: false };

export const session = {
  get user() { return current.user; },
  get loaded() { return current.loaded; },
  async load() {
    try {
      const data = await api.get('/api/session');
      set(data.user);
    } catch {
      set(null);
    }
  },
  set,
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

function set(user) {
  current = { user: user || null, loaded: true };
  if (user?.theme) applyTheme(user.theme);
  for (const fn of listeners) fn(current.user);
}
