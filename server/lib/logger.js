// Structured logger. JSON lines in production (or KEX_LOG_FORMAT=json) for log
// shippers; compact human-readable lines in development. Levels: debug < info < warn < error.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger({ format = 'pretty', level = 'info', stream = process.stdout, errStream = process.stderr } = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  function write(lvl, msg, fields = {}) {
    if (LEVELS[lvl] < min) return;
    const out = LEVELS[lvl] >= LEVELS.warn ? errStream : stream;
    if (fields instanceof Error) fields = { err: fields };
    const { err, ...rest } = fields;
    const errInfo = err ? { error: err.message, stack: err.stack?.split('\n').slice(0, 8).join('\n') } : {};
    if (format === 'json') {
      out.write(`${JSON.stringify({ time: new Date().toISOString(), level: lvl, msg, ...rest, ...errInfo })}\n`);
    } else {
      const kv = Object.entries(rest).map(([k, v]) => `${k}=${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' ');
      out.write(`${new Date().toISOString().slice(11, 23)} ${lvl.toUpperCase().padEnd(5)} ${msg}${kv ? ` ${kv}` : ''}${errInfo.stack ? `\n${errInfo.stack}` : ''}\n`);
    }
  }
  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    // console-compatible: error(err) or error(msg, fields|err)
    error: (m, f) => (m instanceof Error ? write('error', m.message, { err: m }) : write('error', String(m), f)),
  };
}

export const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
