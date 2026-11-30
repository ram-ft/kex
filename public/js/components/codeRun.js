import { h } from '../core/dom.js';

// A CI job drawn like a script being run: one line per step with a marker that
// slides to the step currently running, the job output underneath, and a chart
// of step durations once the job is done. Everything shown comes from the job
// record and its log; nothing is simulated.
// Presentation adapted from kokonutui's AI Code Run (MIT, kokonut-labs).

const LINE = 28;
const TOKEN = /(#.*$)|("[^"]*"|'[^']*')|\b(npm|npx|node|git|test|echo|cd|make|go|cargo|python3?|pip|docker|bash|sh|exit|if|then|fi|for|do|done)\b|(\b\d[\d_.]*\b)|(--?[A-Za-z][\w-]*)/g;

// Splits a shell command into coloured spans (text nodes only, never markup).
function highlight(line) {
  const out = [];
  let last = 0;
  for (const m of line.matchAll(TOKEN)) {
    if (m.index > last) out.push(line.slice(last, m.index));
    const cls = m[1] ? 'syn-comment' : m[2] ? 'syn-string' : m[3] ? 'syn-keyword' : m[4] ? 'syn-number' : 'syn-call';
    out.push(h('span', { class: cls }, m[0]));
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

export function formatDuration(ms) {
  if (ms == null) return '';
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  return `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

// Reads the step markers the runner writes into the log.
export function parseJobLog(text) {
  const started = [];
  const ended = [];
  for (const line of (text || '').split('\n')) {
    if (line.startsWith('##[step]')) started.push(line.slice(8).trim());
    else if (line.startsWith('##[end]')) {
      const m = /exit code (-?\d+)(?: \(([\d.]+)s\))?/.exec(line);
      ended.push({ exit_code: m ? Number(m[1]) : null, duration_ms: m?.[2] ? Number(m[2]) * 1000 : null });
    }
  }
  return { started: started.length, ended };
}

// Turns the raw log into output lines: commands get a prompt, step markers are
// dropped (the step lines above already show them).
function outputLines(text) {
  const lines = [];
  for (const raw of (text || '').replace(/\r/g, '').split('\n')) {
    if (raw.startsWith('##[step]') || raw.startsWith('##[end]')) continue;
    if (raw.startsWith('[kex-runner]')) { lines.push(h('span', { class: 'cr-meta' }, raw, '\n')); continue; }
    if (raw.startsWith('$ ')) { lines.push(h('span', { class: 'cr-cmd' }, h('span', { class: 'cr-prompt', 'aria-hidden': 'true' }, '›'), highlight(raw.slice(2)), '\n')); continue; }
    // Keep at most one blank line in a row.
    if (!raw.trim() && (lines.length === 0 || lines[lines.length - 1] === '\n')) continue;
    lines.push(raw.trim() ? `${raw}\n` : '\n');
  }
  while (lines.length && lines[lines.length - 1] === '\n') lines.pop();
  return lines;
}

function stepStates(job, parsed) {
  return job.steps.map((s, i) => {
    const r = job.step_results?.[i] || parsed.ended[i];
    if (r) {
      const ok = r.conclusion ? r.conclusion === 'success' : r.exit_code === 0;
      return { ...s, state: ok ? 'done' : 'failed', duration_ms: r.duration_ms, exit_code: r.exit_code };
    }
    if (job.status === 'in_progress' && i === parsed.started - 1) return { ...s, state: 'running' };
    if (job.status === 'completed') return { ...s, state: 'skipped' };
    return { ...s, state: 'pending' };
  });
}

// opts: { job, log, workflowPath, previousIndex, actions }
export function codeRun({ job, log, workflowPath, previousIndex = null, actions = null }) {
  const parsed = parseJobLog(log);
  const steps = stepStates(job, parsed);
  const finished = job.status === 'completed';
  const runningIndex = steps.findIndex((s) => s.state === 'running');
  const failedIndex = steps.findIndex((s) => s.state === 'failed');
  const markerIndex = runningIndex >= 0 ? runningIndex : failedIndex;
  const elapsed = job.started_at ? (finished ? new Date(job.completed_at) : new Date()) - new Date(job.started_at) : null;

  let status;
  if (!finished) {
    status = job.status === 'in_progress'
      ? [h('span', { class: 'status-dot is-running' }), 'Running']
      : [h('span', { class: 'status-dot is-waiting' }), 'Waiting for a runner'];
  } else if (job.conclusion === 'success') {
    status = [h('span', { class: 'status-dot is-success' }), `Ran in ${formatDuration(elapsed)}`];
  } else {
    status = [h('span', { class: 'status-dot is-failure' }), job.conclusion === 'cancelled' ? 'Cancelled' : `Failed after ${formatDuration(elapsed)}`];
  }

  const marker = h('span', { class: ['cr-marker', failedIndex >= 0 && runningIndex < 0 && 'is-failed'], 'aria-hidden': 'true' });
  const place = (i) => { marker.style.transform = `translateY(${Math.max(i, 0) * LINE}px)`; marker.style.opacity = i < 0 ? '0' : '1'; };
  // Start from where the marker was on the previous refresh so it slides.
  if (previousIndex !== null && previousIndex !== markerIndex) {
    place(previousIndex);
    requestAnimationFrame(() => requestAnimationFrame(() => place(markerIndex)));
  } else {
    place(markerIndex);
  }

  const lines = h('ol', { class: 'cr-lines' }, steps.map((s, i) => h('li', {
    class: ['cr-line', `is-${s.state}`],
    style: { height: `${LINE}px` },
  },
  h('span', { class: 'cr-ln', 'aria-hidden': 'true' }, String(i + 1)),
  h('span', { class: 'cr-name' }, s.name),
  s.run && h('code', { class: 'cr-run' }, highlight(s.run.split('\n')[0])),
  h('span', { class: 'cr-dur' },
    s.state === 'running' ? 'running' : s.state === 'pending' ? '' : s.state === 'skipped' ? 'skipped'
      : s.state === 'failed' ? `exit ${s.exit_code ?? '?'}` : formatDuration(s.duration_ms)),
  h('span', { class: 'sr-only' }, ` (${s.state})`))));

  const out = outputLines(log);
  const output = out.length > 0 && h('div', { class: 'cr-output' },
    h('pre', { class: 'cr-log', tabindex: '0', 'aria-label': 'Job output' }, out));

  const timed = steps.filter((s) => s.duration_ms != null);
  let chart = null;
  if (finished && timed.length >= 2) {
    const max = Math.max(...timed.map((s) => s.duration_ms), 1);
    const slowest = timed.reduce((a, b) => (b.duration_ms > a.duration_ms ? b : a));
    chart = h('figure', { class: 'cr-chart', 'aria-label': 'Time per step' },
      h('div', { class: 'cr-chart-plot' }, timed.map((s) => h('div', { class: 'cr-chart-col' },
        s === slowest && h('span', { class: 'cr-chart-value' }, formatDuration(s.duration_ms)),
        h('div', {
          class: ['cr-chart-bar', s === slowest && 'is-max'],
          style: { height: `${Math.max(3, (s.duration_ms / max) * 82)}%` },
          title: `${s.name}: ${formatDuration(s.duration_ms)}`,
        })))),
      h('figcaption', { class: 'cr-chart-labels' }, timed.map((s) => h('span', { title: s.name }, s.name))));
  }

  const card = h('div', { class: 'code-run' },
    h('div', { class: 'cr-head' },
      h('span', { class: 'kind-badge' }, 'yml'),
      h('span', { class: 'cr-file truncate' }, `${workflowPath} · ${job.name}`),
      h('span', { class: 'cr-status' }, status),
      actions),
    h('div', { class: 'cr-surface' },
      h('div', { class: 'cr-code' }, marker, lines),
      output,
      chart));

  return { el: card, markerIndex, summary: summary(job, steps, elapsed) };
}

function summary(job, steps, elapsed) {
  if (job.status !== 'completed') return null;
  const done = steps.filter((s) => s.state === 'done').length;
  const failed = steps.find((s) => s.state === 'failed');
  const timed = steps.filter((s) => s.duration_ms != null);
  if (job.conclusion === 'cancelled') return `${job.name} was cancelled after ${done} of ${steps.length} steps.`;
  if (failed) return `${job.name} failed at “${failed.name}” (exit code ${failed.exit_code ?? 'unknown'}) after ${done} passing ${done === 1 ? 'step' : 'steps'}.`;
  if (job.conclusion !== 'success') return `${job.name} finished with “${job.conclusion}”.`;
  let text = `${job.name} passed: ${steps.length} ${steps.length === 1 ? 'step' : 'steps'} in ${formatDuration(elapsed)}.`;
  if (timed.length >= 2) {
    const slowest = timed.reduce((a, b) => (b.duration_ms > a.duration_ms ? b : a));
    const share = Math.round((slowest.duration_ms / timed.reduce((a, s) => a + s.duration_ms, 0)) * 100);
    text += ` “${slowest.name}” took ${share}% of the step time.`;
  }
  return text;
}

