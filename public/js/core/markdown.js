import { marked } from '/vendor/marked.esm.js';
import { h, isSafeHref } from './dom.js';

// Markdown → safe DOM. marked produces HTML, which is parsed inertly with
// DOMParser (scripts never run) and rebuilt node by node from an allow-list.
// Anything not on the list is dropped; dangerous elements lose their content too.
const ALLOWED = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'del', 's', 'code', 'pre',
  'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input', 'span',
  'div', 'details', 'summary', 'sup', 'sub', 'kbd', 'picture', 'source', 'dl', 'dt', 'dd',
]);
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'svg', 'math', 'form', 'textarea', 'select', 'button']);
const ATTRS = {
  a: ['href', 'title'],
  img: ['src', 'alt', 'title', 'width', 'height'],
  th: ['align'], td: ['align'],
  ol: ['start'],
  code: ['class'],
  details: ['open'],
  input: ['type', 'checked', 'disabled'],
  source: ['srcset', 'media'],
};

marked.setOptions({ gfm: true, breaks: false });

function slugify(text) {
  return text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');
}

// options.resolveLink(href) / options.resolveImage(src) rewrite relative URLs.
export function renderMarkdown(source, options = {}) {
  const html = marked.parse(String(source || ''));
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const slugs = new Map();
  const root = h('div', { class: 'markdown-body' });

  function convert(node) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent);
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const tag = node.tagName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) return null;
    const children = [...node.childNodes].map(convert).filter(Boolean);
    if (!ALLOWED.has(tag)) return children.length ? h('span', null, children) : null;
    if (tag === 'input' && node.getAttribute('type') !== 'checkbox') return null;

    const props = {};
    for (const name of ATTRS[tag] || []) {
      if (!node.hasAttribute(name)) continue;
      const value = node.getAttribute(name);
      if (name === 'href') props.href = safeLink(value, options);
      else if (name === 'src') props.src = safeImage(value, options);
      else if (name === 'srcset') continue;
      else if (name === 'class') { if (/^language-[\w+#-]+$/.test(value)) props.class = value; }
      else if (name === 'align') { if (['left', 'right', 'center'].includes(value)) props.style = { textAlign: value }; }
      else if (name === 'width' || name === 'height' || name === 'start') { if (/^\d{1,5}%?$/.test(value)) props[name] = value; }
      else if (name === 'checked' || name === 'disabled' || name === 'open') props[name] = true; // boolean attributes
      else props[name] = value;
    }
    if (tag === 'input') props.disabled = true;
    if (tag === 'a' && props.href && /^https?:/i.test(props.href)) { props.rel = 'nofollow noopener'; props.target = '_blank'; }
    if (tag === 'img' && !props.src) return null;
    if (/^h[1-6]$/.test(tag)) {
      let slug = slugify(node.textContent) || 'section';
      const n = slugs.get(slug) || 0;
      slugs.set(slug, n + 1);
      if (n) slug = `${slug}-${n}`;
      props.id = `user-content-${slug}`;
      return h(tag, props, h('a', { class: 'anchor', href: `#user-content-${slug}`, 'aria-hidden': 'true' }, '#'), children);
    }
    return h(tag, props, children);
  }

  for (const child of doc.body.childNodes) {
    const c = convert(child);
    if (c) root.appendChild(c);
  }
  return root;
}

function safeLink(href, options) {
  if (!href) return undefined;
  if (href.startsWith('#')) return `#user-content-${href.slice(1)}`;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return isSafeHref(href) && !href.startsWith('//') ? href : undefined;
  return options.resolveLink ? options.resolveLink(href) : href;
}

function safeImage(src, options) {
  if (!src) return undefined;
  if (/^https:\/\//i.test(src)) return src;
  if (/^data:image\/(png|gif|jpe?g|webp);base64,/i.test(src)) return src;
  if (/^[a-z][a-z0-9+.-]*:/i.test(src) || src.startsWith('//')) return undefined;
  return options.resolveImage ? options.resolveImage(src) : undefined;
}

// Resolves a relative path against a directory inside a repository.
export function joinRepoPath(dir, rel) {
  const clean = rel.split(/[?#]/)[0];
  const parts = clean.startsWith('/') ? [] : (dir ? dir.split('/') : []);
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}
