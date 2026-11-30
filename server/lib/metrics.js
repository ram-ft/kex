// Minimal Prometheus metrics (text exposition format 0.0.4), no dependencies.
// Label values are bounded (route patterns, not raw paths) to keep cardinality low.
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export class Metrics {
  constructor() {
    this.counters = new Map();   // name -> Map(labelKey -> value)
    this.histograms = new Map(); // name -> Map(labelKey -> { buckets, sum, count })
    this.help = new Map();
  }

  #key(labels) {
    return Object.entries(labels).sort().map(([k, v]) => `${k}="${String(v).replace(/["\\\n]/g, '_')}"`).join(',');
  }

  inc(name, labels = {}, by = 1, help = '') {
    if (help) this.help.set(name, help);
    const m = this.counters.get(name) || new Map();
    const k = this.#key(labels);
    m.set(k, (m.get(k) || 0) + by);
    this.counters.set(name, m);
  }

  observe(name, labels, seconds, help = '') {
    if (help) this.help.set(name, help);
    const m = this.histograms.get(name) || new Map();
    const k = this.#key(labels);
    const h = m.get(k) || { buckets: new Array(BUCKETS.length).fill(0), sum: 0, count: 0 };
    BUCKETS.forEach((b, i) => { if (seconds <= b) h.buckets[i]++; });
    h.sum += seconds;
    h.count++;
    m.set(k, h);
    this.histograms.set(name, m);
  }

  // gauges: [{ name, help, value, labels? }] computed at scrape time
  render(gauges = []) {
    const lines = [];
    for (const [name, m] of this.counters) {
      lines.push(`# HELP ${name} ${this.help.get(name) || name}`, `# TYPE ${name} counter`);
      for (const [k, v] of m) lines.push(`${name}${k ? `{${k}}` : ''} ${v}`);
    }
    for (const [name, m] of this.histograms) {
      lines.push(`# HELP ${name} ${this.help.get(name) || name}`, `# TYPE ${name} histogram`);
      for (const [k, h] of m) {
        const sep = k ? `${k},` : '';
        BUCKETS.forEach((b, i) => lines.push(`${name}_bucket{${sep}le="${b}"} ${h.buckets[i]}`));
        lines.push(`${name}_bucket{${sep}le="+Inf"} ${h.count}`, `${name}_sum${k ? `{${k}}` : ''} ${h.sum.toFixed(6)}`, `${name}_count${k ? `{${k}}` : ''} ${h.count}`);
      }
    }
    for (const g of gauges) {
      lines.push(`# HELP ${g.name} ${g.help}`, `# TYPE ${g.name} gauge`);
      for (const row of [].concat(g.values || [{ labels: g.labels || {}, value: g.value }])) {
        const k = this.#key(row.labels || {});
        lines.push(`${g.name}${k ? `{${k}}` : ''} ${Number(row.value) || 0}`);
      }
    }
    return `${lines.join('\n')}\n`;
  }
}
