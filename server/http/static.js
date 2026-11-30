import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// Resolves a URL path to a file strictly inside root, or null.
export function resolveStatic(root, urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const full = path.resolve(root, '.' + path.posix.normalize('/' + decoded));
  const rel = path.relative(root, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  try {
    const stat = fs.statSync(full);
    return stat.isFile() ? { full, stat } : null;
  } catch {
    return null;
  }
}

export function sendFile(req, res, file, { cache = 'no-cache' } = {}) {
  const type = MIME[path.extname(file.full).toLowerCase()] || 'application/octet-stream';
  const etag = `W/"${file.stat.size.toString(16)}-${file.stat.mtimeMs.toString(16)}"`;
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', cache);
  res.setHeader('ETag', etag);
  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304;
    return res.end();
  }
  res.setHeader('Content-Length', file.stat.size);
  res.statusCode = 200;
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file.full).pipe(res);
}

// Serves a self-contained HTML page (inline <style> and <script>) under a policy
// that allows exactly those inline blocks by hash and nothing else. Hashes are
// recomputed when the file changes.
const hashedPages = new Map();
export function sendSelfContainedPage(req, res, file) {
  let page = hashedPages.get(file.full);
  if (!page || page.mtime !== file.stat.mtimeMs) {
    const html = fs.readFileSync(file.full);
    const text = html.toString('utf8');
    const hashes = (re) => [...text.matchAll(re)].map((m) => `'sha256-${crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
    const styles = hashes(/<style>([\s\S]*?)<\/style>/g);
    const scripts = hashes(/<script>([\s\S]*?)<\/script>/g);
    page = {
      mtime: file.stat.mtimeMs,
      html,
      etag: `W/"${file.stat.size.toString(16)}-${file.stat.mtimeMs.toString(16)}"`,
      csp: [
        "default-src 'none'",
        `style-src ${styles.join(' ') || "'none'"}`,
        `script-src ${scripts.join(' ') || "'none'"}`,
        "font-src 'self'",
        "img-src 'self' data:",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
    };
    hashedPages.set(file.full, page);
  }
  res.setHeader('Content-Security-Policy', page.csp);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('ETag', page.etag);
  if (req.headers['if-none-match'] === page.etag) { res.statusCode = 304; return res.end(); }
  res.statusCode = 200;
  res.setHeader('Content-Length', page.html.length);
  return res.end(req.method === 'HEAD' ? undefined : page.html);
}
