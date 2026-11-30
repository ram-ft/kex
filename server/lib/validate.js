import { unprocessable } from './errors.js';

// Names that would collide with application routes (/<name>).
export const RESERVED_NAMES = new Set([
  'about', 'admin', 'api', 'assets', 'css', 'dashboard', 'explore', 'favicon.ico', 'help', 'issues',
  'js', 'login', 'logout', 'new', 'notifications', 'organizations', 'orgs', 'packages', 'pulls', 'search',
  'session', 'settings', 'signup', 'site', 'stars', 'topics', 'trending', 'user', 'users', 'kex',
]);

const USERNAME_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/i;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

export function isHttpUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// Escape LIKE wildcards in user search input (use with ESCAPE '\').
export const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

// Collects field errors and throws one 422 listing all of them.
export class Validator {
  constructor() { this.errors = {}; }
  add(field, message) { if (!this.errors[field]) this.errors[field] = message; }
  get ok() { return Object.keys(this.errors).length === 0; }
  assert() { if (!this.ok) throw unprocessable('Validation failed', this.errors); }

  username(field, v) {
    if (typeof v !== 'string' || !USERNAME_RE.test(v)) {
      this.add(field, 'Use 1–39 letters, numbers or single hyphens, not starting or ending with a hyphen.');
    } else if (RESERVED_NAMES.has(v.toLowerCase())) {
      this.add(field, 'That name is reserved.');
    }
    return v;
  }

  email(field, v) {
    const s = typeof v === 'string' ? v.trim() : '';
    if (!s || s.length > 254 || !EMAIL_RE.test(s)) this.add(field, 'Enter a valid email address.');
    return s;
  }

  password(field, v, { username } = {}) {
    if (typeof v !== 'string' || v.length < 8) this.add(field, 'Use at least 8 characters.');
    else if (v.length > 256) this.add(field, 'Use at most 256 characters.');
    else if (username && v.toLowerCase() === String(username).toLowerCase()) this.add(field, 'Password cannot be your username.');
    return v;
  }

  text(field, v, max) {
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string') { this.add(field, 'Must be text.'); return ''; }
    const s = v.trim();
    if (s.length > max) this.add(field, `Use at most ${max} characters.`);
    return s;
  }

  url(field, v, max = 255) {
    const s = this.text(field, v, max);
    if (s && !isHttpUrl(s)) this.add(field, 'Enter a full http:// or https:// URL.');
    return s;
  }

  oneOf(field, v, values) {
    if (!values.includes(v)) this.add(field, `Must be one of: ${values.join(', ')}.`);
    return v;
  }
}
