// Live repository updates: one Server-Sent Events connection per open repository.
//
// Pages don't need to know about it. loadRepoPage() calls attachRepoLive(), which
//   • shows a thin bar along the top while a push arrives, and a card only for errors
//     (push rejected or failed, CI run failed, live updates stopped),
//   • re-renders list pages quietly when something relevant changes, and
//   • animates rows that are new or changed (rows carry data-live-key / data-live-sig).
// Detail pages with unsent text (a comment being written) are never re-rendered
// under the user; they get a "New activity · Show" pill instead.
import { h } from './dom.js';
import { icon } from '../components/icons.js';
import { toast } from '../components/toast.js';

const EVENT_TYPES = ['hello', 'push.started', 'push.rejected', 'push.failed', 'repo.updated', 'issues', 'issue_comment',
  'release', 'workflow_run', 'access.revoked'];
const CLOSE_DELAY_MS = 4000;     // keep the connection across quick re-renders / tab switches
const PUSH_TIMEOUT_MS = 120_000; // stop showing "Receiving push" if the server never reports back

const connections = new Map();

function connect(repo) {
  const key = `${repo.owner}/${repo.name}`.toLowerCase();
  let c = connections.get(key);
  if (c) { clearTimeout(c.closeTimer); return c; }
  c = { key, listeners: new Set(), closeTimer: null, downSince: null, pushing: null };
  const es = new EventSource(`/api/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/events`);
  c.es = es;
  const emit = (ev) => { for (const fn of [...c.listeners]) { try { fn(ev); } catch (err) { console.error(err); } } };
  for (const type of EVENT_TYPES) {
    es.addEventListener(type, (m) => {
      let data;
      try { data = JSON.parse(m.data); } catch { return; }
      if (type === 'hello') {
        const wasDown = c.downSince !== null;
        c.downSince = null;
        emit({ type: 'connection', state: 'live', recovered: wasDown });
        return;
      }
      emit(data);
    });
  }
  es.onerror = () => {
    if (c.downSince === null) c.downSince = Date.now();
    emit({ type: 'connection', state: es.readyState === EventSource.CLOSED ? 'closed' : 'reconnecting' });
  };
  connections.set(key, c);
  return c;
}

function release(c, fn) {
  c.listeners.delete(fn);
  if (c.listeners.size) return;
  c.closeTimer = setTimeout(() => {
    if (c.listeners.size) return;
    c.es.close();
    clearTimeout(c.pushing);
    connections.delete(c.key);
    setBusy(false);
  }, CLOSE_DELAY_MS);
}

// ───────────── Status pill (outside the page, so it survives re-renders) ─────────────
let tray;
const notes = new Map(); // id → element

function trayEl() {
  if (tray?.isConnected) return tray;
  tray = h('div', { class: 'live-tray', role: 'status', 'aria-live': 'polite' });
  document.body.append(tray);
  return tray;
}

/** Shows (or updates) a note. kind: busy | ok | error | info. */
function note(id, { kind = 'info', title, detail = null, action = null, ttl = 0 }) {
  let el = notes.get(id);
  const content = [
    h('span', { class: 'live-note-icon' },
      kind === 'busy' ? icon('spinner', { className: 'spinner' }) : icon(kind === 'ok' ? 'checkCircle' : kind === 'error' ? 'alert' : 'dot')),
    h('span', { class: 'live-note-text' },
      h('strong', null, title),
      detail && h('span', { class: 'live-note-detail' }, detail)),
    action && h('button', { type: 'button', class: 'live-note-action', onClick: () => { action.run(); dismiss(id); } }, action.label),
    kind !== 'busy' && h('button', { type: 'button', class: 'live-note-close', 'aria-label': 'Dismiss', onClick: () => dismiss(id) }, icon('x', { size: 14 })),
  ];
  if (el) {
    el.className = `live-note live-note-${kind}`;
    el.replaceChildren(...content.filter(Boolean));
  } else {
    el = h('div', { class: `live-note live-note-${kind}` }, ...content);
    notes.set(id, el);
    trayEl().append(el);
    // Keep at most four notes on screen.
    while (notes.size > 4) dismiss(notes.keys().next().value);
  }
  clearTimeout(el._ttl);
  if (ttl) el._ttl = setTimeout(() => dismiss(id), ttl);
}

function dismiss(id) {
  const el = notes.get(id);
  if (!el) return;
  notes.delete(id);
  clearTimeout(el._ttl);
  el.classList.add('live-note-out');
  const done = () => el.remove();
  el.addEventListener('animationend', done, { once: true });
  setTimeout(done, 400); // reduced motion: no animationend
}

function setBusy(on) {
  document.documentElement.classList.toggle('live-busy', on);
}

// ───────────── Quiet re-render with row animations ─────────────
function snapshot(root) {
  const m = new Map();
  for (const el of root.querySelectorAll('[data-live-key]')) m.set(el.dataset.liveKey, el.dataset.liveSig || '');
  return m;
}

function animateChanges(root, before) {
  if (!before.size) return; // first paint of a list: nothing to compare with
  for (const el of root.querySelectorAll('[data-live-key]')) {
    const was = before.get(el.dataset.liveKey);
    let cls = null;
    if (was === undefined) cls = 'live-new';
    else if (was !== (el.dataset.liveSig || '')) cls = el.dataset.liveFail === '1' ? 'live-failed' : 'live-changed';
    if (!cls) continue;
    el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), 2600);
  }
}

function hasUnsavedText(root) {
  return [...root.querySelectorAll('textarea, input[type="text"]:not([readonly])')].some((el) => el.value.trim() && !el.closest('.issue-filters, .search'));
}

function scheduler(ctx) {
  let timer = null;
  let pendingHidden = false;
  const run = async () => {
    timer = null;
    if (!ctx.isCurrent()) return;
    if (document.hidden) {
      if (!pendingHidden) {
        pendingHidden = true;
        document.addEventListener('visibilitychange', () => { pendingHidden = false; run(); }, { once: true });
      }
      return;
    }
    const before = snapshot(document.body);
    await ctx.refresh({ quiet: true });
    requestAnimationFrame(() => animateChanges(document.body, before));
  };
  return () => { clearTimeout(timer); timer = setTimeout(run, 250); };
}

// ───────────── Wiring a page ─────────────
/**
 * @param ctx  router context of the page being rendered
 * @param repo repository JSON
 * @param tab  'code' | 'issues' | 'commits' | 'actions' | other repository tabs
 */
export function attachRepoLive(ctx, repo, tab) {
  if (typeof EventSource === 'undefined') return;
  const c = connect(repo);
  const refresh = scheduler(ctx);
  const number = Number(ctx.params.number) || null;
  const runNumber = Number(ctx.params.run) || null;
  const isList = tab === 'issues' && !number;
  const base = `/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`;

  const refreshDetail = (what) => {
    const root = document.getElementById('main') || document.body;
    if (hasUnsavedText(root)) {
      note(`activity-${number}`, { kind: 'info', title: `New activity on this ${what}`, detail: 'Your draft is kept until you choose to reload.', action: { label: 'Show', run: () => ctx.refresh({ quiet: true }) } });
    } else refresh();
  };

  const onEvent = (ev) => {
    switch (ev.type) {
      case 'connection':
        if (ev.state === 'live') {
          dismiss('connection');
          if (ev.recovered) refresh(); // we may have missed events while offline
        } else if (ev.state === 'reconnecting') {
          // Only mention it if it lasts; brief drops (server restart, sleep) heal silently.
          setTimeout(() => { if (c.downSince && Date.now() - c.downSince >= 4000) note('connection', { kind: 'info', title: 'Live updates paused', detail: 'Reconnecting…' }); }, 4500);
        } else {
          note('connection', { kind: 'error', title: 'Live updates stopped', detail: 'Reload the page to see new changes.' });
        }
        return;
      case 'push.started':
        // Kept simple: only the thin bar along the top while the push arrives.
        dismiss('push'); // an older rejection is out of date once a new push starts
        setBusy(true);
        toast(`Receiving a push${ev.by ? ` from ${ev.by}` : ''}`);
        clearTimeout(c.pushing);
        c.pushing = setTimeout(() => setBusy(false), PUSH_TIMEOUT_MS);
        return;
      case 'push.rejected': {
        setBusy(false);
        clearTimeout(c.pushing);
        const refs = (ev.refs || []).map((r) => r.ref).join(', ') || 'a branch';
        const why = ev.messages?.[0] || ev.refs?.[0]?.reason || 'The server refused it.';
        note('push', { kind: 'error', title: `Push to ${refs} was rejected`, detail: why });
        toast(`Push to ${refs} was rejected: ${why}`, { type: 'error' });
        return;
      }
      case 'push.failed':
        setBusy(false);
        clearTimeout(c.pushing);
        note('push', { kind: 'error', title: 'A push failed on the server', detail: 'Nothing was changed. Try pushing again.' });
        return;
      case 'repo.updated': {
        setBusy(false);
        clearTimeout(c.pushing);
        const refs = (ev.refs || []).map((r) => r.ref);
        if (refs.length) {
          // No card on success: the bar disappears and the new or changed rows glow.
          toast(`${refs.join(', ')} updated`); // screen readers only
          if (tab === 'code' || tab === 'commits' || tab === 'actions') refresh();
        }
        return;
      }
      case 'issues':
      case 'issue_comment': {
        if (isList) refresh();
        else if (number && ev.number === number) refreshDetail('issue');
        else if (tab === 'code' && ev.action === 'opened') refresh(); // tab counters
        return;
      }
      case 'workflow_run': {
        const failed = ev.action === 'completed' && ev.conclusion && !['success', 'skipped', 'cancelled'].includes(ev.conclusion);
        if (failed) {
          note(`run-${ev.number}`, {
            kind: 'error', title: `Run #${ev.number}${ev.name ? ` · ${ev.name}` : ''} failed`, detail: ev.conclusion === 'error' ? 'The workflow could not run.' : 'One or more jobs failed.',
            action: tab === 'actions' && runNumber === ev.number ? null : { label: 'View', run: () => ctx.navigate(`${base}/actions/runs/${ev.number}`) },
          });
          toast(`Run #${ev.number} failed`, { type: 'error' });
        }
        if (tab === 'actions' && !runNumber) refresh();
        else if (tab === 'code') refresh(); // commit status checks
        return;
      }
      case 'release':
        if (tab === 'releases' || tab === 'code') refresh();
        return;
      case 'access.revoked':
        note('connection', { kind: 'error', title: 'You no longer have access to this repository' });
        c.es.close();
        return;
      default:
    }
  };
  c.listeners.add(onEvent);
  ctx.onCleanup(() => release(c, onEvent));
}
