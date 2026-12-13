import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { childEnv } from './claude-bin.js';

const execFileP = promisify(execFile);

// What the board can say about the claude login, from `claude auth status` (no API call, no cost):
//   ok          signed in in a way `claude -p` accepts
//   signed_out  no login at all, or a run just failed with "Not logged in"
//   wrong_kind  signed in with the key that /login stores for an Anthropic Console account; `claude -p` rejects it
//   unknown     the check itself could not run (no binary, timeout): nothing is shown, runs report their own errors
export function parseAuthStatus(text) {
  let j;
  try { j = JSON.parse(String(text)); } catch { return { state: 'unknown', method: '' }; }
  if (!j || typeof j !== 'object') return { state: 'unknown', method: '' };
  const method = String(j.authMethod || '');
  if (!j.loggedIn) return { state: 'signed_out', method };
  if (method === 'api_key' && /login managed key/i.test(String(j.apiKeySource || ''))) return { state: 'wrong_kind', method };
  return { state: 'ok', method };
}

export async function checkLogin({ bin, exec = execFileP, env = childEnv() }) {
  if (!bin) return { state: 'unknown', method: '' };
  try {
    const { stdout } = await exec(bin, ['auth', 'status'], { encoding: 'utf8', timeout: 15000, env });
    return parseAuthStatus(stdout);
  } catch (e) {
    // claude exits non-zero when nobody is signed in but still prints the status; use it when it parses.
    const parsed = parseAuthStatus(e?.stdout);
    return parsed.state === 'unknown' ? { state: 'unknown', method: '' } : parsed;
  }
}

const shellQuote = (s) => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;

// Keeps the latest login answer for the banner. It checks at start and every few minutes, on demand, and listens to
// runs: a run that failed with a login error flips it to signed_out at once, a run that finished proves it is fine.
export class LoginMonitor {
  constructor({ bin, check = checkLogin, intervalMs = 5 * 60000, now = () => new Date() }) {
    this.bin = bin; this.checkImpl = check; this.intervalMs = intervalMs; this.now = now;
    this.state = 'unknown'; this.method = ''; this.checkedAt = null; this.fromRun = false; this.timer = null; this.inflight = null;
  }

  status() {
    const bin = this.bin();
    return { state: this.state, method: this.method, checked_at: this.checkedAt, from_run: this.fromRun, command: bin ? `${shellQuote(bin)} auth login --claudeai` : 'claude auth login --claudeai' };
  }

  // Never rejects. Overlapping calls share one probe.
  check() {
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      try {
        const r = await this.checkImpl({ bin: this.bin() });
        this.state = r.state; this.method = r.method || ''; this.fromRun = false;
      } catch { this.state = 'unknown'; this.method = ''; this.fromRun = false; }
      this.checkedAt = this.now().toISOString();
      this.inflight = null;
      return this.status();
    })();
    return this.inflight;
  }

  // A run's end event: { kind: 'end', status, error }.
  noteRun(ev) {
    if (!ev || ev.kind !== 'end') return;
    if (ev.status === 'done') { if (this.state !== 'ok') { this.state = 'ok'; this.fromRun = false; this.checkedAt = this.now().toISOString(); } return; }
    if (ev.status === 'failed' && /^Claude is not logged in/i.test(String(ev.error || ''))) { this.state = 'signed_out'; this.fromRun = true; this.checkedAt = this.now().toISOString(); }
  }

  start() {
    this.check();
    this.timer = setInterval(() => this.check(), this.intervalMs);
    this.timer.unref?.();
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
