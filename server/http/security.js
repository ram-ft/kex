import crypto from 'node:crypto';
import { forbidden, tooMany } from '../lib/errors.js';

export const CSRF_COOKIE = 'kex_csrf';
export const CSRF_HEADER = 'x-csrf-token';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  // README badges and screenshots commonly come from other HTTPS hosts;
  // blob: previews files the user picked locally before they upload them.
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function setSecurityHeaders(res, { secure }) {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Double-submit CSRF check plus Origin / Fetch-Metadata validation for
// state-changing requests. The token cookie is SameSite=Strict.
export function checkCsrf(req, cookies, { publicOrigin }) {
  if (SAFE_METHODS.has(req.method)) return;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') throw forbidden('Cross-site request blocked');
  const origin = req.headers.origin;
  if (origin) {
    const expected = publicOrigin || `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`;
    if (origin !== expected) throw forbidden('Cross-origin request blocked');
  }
  if (!safeEqual(req.headers[CSRF_HEADER], cookies[CSRF_COOKIE])) {
    throw forbidden('Invalid or missing CSRF token. Reload the page and try again.');
  }
}

// Fixed-window in-memory rate limiter. Replace with a shared store when
// running more than one app process.
export class RateLimiter {
  constructor() {
    this.hits = new Map();
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref();
  }
  sweep() {
    const now = Date.now();
    for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
  }
  hit(key, limit, windowMs) {
    if (this.disabled) return;
    const now = Date.now();
    let entry = this.hits.get(key);
    if (!entry || entry.reset <= now) {
      entry = { count: 0, reset: now + windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > limit) throw tooMany();
  }
  reset() { this.hits.clear(); }
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
