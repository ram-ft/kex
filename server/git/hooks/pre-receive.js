// Git pre-receive hook (run by git receive-pack during an HTTP push).
// KEX passes the branch protection rules for this push in KEX_PROTECTION, so
// the hook needs no database access. Any rejection aborts the whole push.
import { execFileSync } from 'node:child_process';

const ZERO = '0000000000000000000000000000000000000000';

function globToRegex(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') { re += '.*'; i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

let rules = [];
try { rules = JSON.parse(process.env.KEX_PROTECTION || '[]'); } catch { rules = []; }

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const errors = [];
  for (const line of input.split('\n')) {
    const [oldSha, newSha, ref] = line.trim().split(' ');
    if (!ref || !ref.startsWith('refs/heads/')) continue;
    const branch = ref.slice(11);
    const rule = rules.find((r) => globToRegex(r.pattern).test(branch));
    if (!rule) continue;
    if (newSha === ZERO) {
      if (rule.block_deletion) errors.push(`Cannot delete protected branch ${branch}.`);
      continue;
    }
    if (oldSha !== ZERO && rule.block_force_push) {
      try {
        execFileSync('git', ['merge-base', '--is-ancestor', oldSha, newSha], { stdio: 'ignore' });
      } catch {
        errors.push(`Cannot force-push to protected branch ${branch}.`);
      }
    }
  }
  if (errors.length) {
    for (const e of errors) process.stderr.write(`error: ${e}\n`);
    process.exit(1);
  }
  process.exit(0);
});
