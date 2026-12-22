import { run } from '../db.js';
import { getSetting } from '../settings.js';
import { sqlNow } from '../db.js';

export const SOURCES = ['auto', 'claude', 'token'];

// Chooses where Slack data comes from. 'token' is the original path (a Slack user token in the Keychain, which needs a Slack
// app); 'claude' asks the Claude connection to read Slack, which needs no token; 'auto' means the token when one is set and
// Claude otherwise. The use_slack setting switches it off: neither source polls and
// the summary is empty, with source 'off'.
// Both sources write the same slack_inbox table, so the Home page does not care.
export class SlackHub {
  constructor({ db, token, claude, now = () => Date.now() }) {
    this.db = db; this.token = token; this.claude = claude; this.now = now;
  }

  mode() {
    if (getSetting(this.db, 'use_slack') === '0') return 'off';
    const s = getSetting(this.db, 'slack_source');
    const m = SOURCES.includes(s) ? s : 'auto';
    return m === 'auto' ? (this.token.hasToken ? 'token' : 'claude') : m;
  }

  summary() {
    const m = this.mode();
    if (m === 'off') return { configured: false, user: null, items: [], fetched_at: null, last_error: '', source: m };
    return { ...(m === 'token' ? this.token.summary() : this.claude.summary()), source: m };
  }

  // force: the Refresh button, which also works outside working hours.
  async poll() {
    const m = this.mode();
    if (m === 'token') return { ...(await this.token.poll()), source: m };
    if (m === 'claude') return { ...(await this.claude.poll()), source: m };
    return this.summary();
  }

  dismiss(channel, ts) { return run(this.db, 'UPDATE slack_inbox SET dismissed_at = ? WHERE channel = ? AND ts = ? AND dismissed_at IS NULL', sqlNow(this.now()), channel, ts).changes > 0; }
  secretsInfo() { return this.token.secretsInfo(); }
  setToken(t) { return this.token.setToken(t); }
  clearToken() { return this.token.clearToken(); }
  start() { this.token.start(); this.claude.start(); }
  stop() { this.token.stop(); this.claude.stop(); }
}
