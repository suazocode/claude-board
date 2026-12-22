import { all, get, run, sqlNow } from '../db.js';
import { getSetting, setSetting } from '../settings.js';
import { CHANNELS_ONLY, removeDmRows } from './dm-rows.js';
import { makeSlackClient, SlackError } from './client.js';

const ACCOUNT = 'slack_token';
const sqlTime = sqlNow;
const tsToSql = (ts) => sqlTime(Number(String(ts).split('.')[0]) * 1000);
const dayBefore = (ms, days) => new Date(ms - days * 86400000).toISOString().slice(0, 10);
// Direct messages and group DMs are personal: left out, whatever the search returns.
const inChannel = (c) => !c.is_im && !c.is_mpim && !String(c.id).startsWith('D');
const later = (a, b) => Number(a) > Number(b);
const slackLink = (u) => { try { const h = new URL(u); return h.protocol === 'https:' && (h.hostname === 'slack.com' || h.hostname.endsWith('.slack.com')) ? h.href : ''; } catch { return ''; } };
// Apps and bots (bot_id, bot_message, or no user at all) never need an answer.
const isPerson = (m) => !!m.user && !m.bot_id && m.subtype !== 'bot_message';
const keyOf = (m) => `${m.channel.id} ${m.ts}`;
const AUTH_GONE = new Set(['invalid_auth', 'token_revoked', 'account_inactive', 'not_authed']);
const threadOf = (m) => { if (m.thread_ts) return String(m.thread_ts); try { return new URL(m.permalink).searchParams.get('thread_ts') || ''; } catch { return ''; } };

// Polls Slack for mentions in channels that Chris has not answered and keeps them in slack_inbox. One instance per server.
export class SlackInbox {
  constructor({ db, secrets, fetchImpl = fetch, now = () => Date.now(), minuteMs = 60000, log = (...a) => console.error(...a), enabled = () => true }) {
    this.enabled = enabled;
    this.db = db; this.secrets = secrets; this.fetchImpl = fetchImpl; this.now = now; this.minuteMs = minuteMs; this.log = log;
    this.hasToken = false; this.user = null; this.checkedAt = null; this.fetchedAt = null; this.lastError = '';
    this.names = new Map(); this.timer = null; this.polling = null; this.started = false; this.gen = 0; this.switching = null;
  }

  summary() {
    return { configured: this.hasToken, user: this.user, fetched_at: this.fetchedAt, last_error: this.lastError,
      items: this.hasToken ? all(this.db, `SELECT * FROM slack_inbox WHERE replied_at IS NULL AND dismissed_at IS NULL AND ${CHANNELS_ONLY} ORDER BY ts DESC`) : [] };
  }
  secretsInfo() { return { slack_token: { set: this.hasToken, user: this.user, checked_at: this.checkedAt } }; }

  dismiss(channel, ts) { return run(this.db, 'UPDATE slack_inbox SET dismissed_at = ? WHERE channel = ? AND ts = ? AND dismissed_at IS NULL', sqlTime(this.now()), channel, ts).changes > 0; }

  // Checks the token with auth.test before storing it. A token for a different person than the inbox's owner
  // (slack_owner_id) starts a fresh inbox; the same person re-entering a token (rotation, even after the old one was
  // revoked) keeps their rows and dismissals. Polls asked for during the switch wait for it.
  async setToken(token) {
    const t = String(token ?? '').trim();
    if (!t) throw new SlackError('token is required');
    if (this.secrets.available === false) throw new SlackError('the Keychain is not available on this platform, so a Slack token cannot be stored');
    let client;
    try { client = makeSlackClient({ token: t, fetchImpl: this.fetchImpl }); } catch (e) { throw new SlackError(e.message); }
    const me = await this.#whoami(client);
    // Captured synchronously: a poll started after this point waits for the switch, so the switch must not wait for it.
    const inflight = this.polling, previous = this.switching;
    const switching = (async () => {
      if (previous) await previous.catch(() => {});
      if (inflight) await inflight; // a poll still running on the old token must not write rows after the wipe
      try { await this.secrets.set(ACCOUNT, t); } catch (e) { throw new Error(`could not store the token in ${this.secrets.place || 'the Keychain'}: ` + String(e.message).split(t).join('[redacted]')); }
      this.#adopt(me);
      this.user = me; this.hasToken = true; this.checkedAt = sqlTime(this.now()); this.lastError = '';
    })();
    this.switching = switching;
    try { await switching; } finally { if (this.switching === switching) this.switching = null; }
    return { ok: true, user: me };
  }
  // Waits like setToken: a switch or a poll still running must not write rows after the wipe.
  async clearToken() {
    if (this.switching) await this.switching.catch(() => {});
    if (this.polling) await this.polling;
    await this.secrets.del(ACCOUNT);
    run(this.db, 'DELETE FROM slack_inbox');
    setSetting(this.db, 'slack_owner_id', '');
    this.names.clear();
    this.hasToken = false; this.user = null; this.checkedAt = null; this.fetchedAt = null; this.lastError = '';
  }

  // Polls now, then every slack_poll_min minutes (re-read each time). A poll in flight when stop() is called must not
  // re-arm, and neither may one left over from an earlier start() (the generation check).
  start() {
    this.stop();
    this.started = true;
    const gen = ++this.gen;
    const tick = async () => {
      try { await this.poll(); } catch (e) { this.log('slack poll failed', e); }
      if (!this.started || gen !== this.gen) return;
      this.timer = setTimeout(tick, (Number(getSetting(this.db, 'slack_poll_min')) || 2) * this.minuteMs);
      this.timer.unref?.();
    };
    tick();
  }
  stop() { this.started = false; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  // One pass. Never throws: errors land in last_error and the cached rows stay.
  poll() {
    if (!this.polling) this.polling = (async () => { if (this.switching) await this.switching.catch(() => {}); return this.#poll(); })().finally(() => { this.polling = null; });
    return this.polling;
  }

  async #whoami(call) { const r = await call('auth.test'); return { id: r.user_id, name: r.user }; }

  // Makes `me` the inbox owner. Rows cached for a different owner are dropped; an empty owner is first use. Auth errors
  // never clear the owner, so a revoked token followed by a new one for the same person keeps the inbox.
  #adopt(me) {
    const owner = getSetting(this.db, 'slack_owner_id');
    if (owner && owner !== me.id) { run(this.db, 'DELETE FROM slack_inbox'); this.names.clear(); this.fetchedAt = null; }
    if (owner !== me.id) setSetting(this.db, 'slack_owner_id', me.id);
  }

  async #name(call, m) {
    if (m.username) return m.username;
    if (!m.user) return '';
    if (!this.names.has(m.user)) {
      try { const r = await call('users.info', { user: m.user }); const u = r.user || {}; this.names.set(m.user, u.profile?.display_name || u.real_name || u.name || m.user); }
      catch (e) { if (e instanceof SlackError && e.status === 429) throw e; return m.user; }
    }
    return this.names.get(m.user);
  }

  async #poll() {
    const token = await this.secrets.get(ACCOUNT).catch((e) => { this.lastError = e.message; return ''; });
    this.hasToken = !!token;
    if (!token) { this.user = null; return this.summary(); }
    if (!this.enabled()) return this.summary(); // another source (or off) is selected: do not write rows
    try {
      removeDmRows(this.db);
      const call = makeSlackClient({ token, fetchImpl: this.fetchImpl });
      if (!this.user) { const who = await this.#whoami(call); this.#adopt(who); this.user = who; this.checkedAt = sqlTime(this.now()); }
      const me = this.user;
      const days = Number(getSetting(this.db, 'slack_mention_days')) || 7;
      const since = dayBefore(this.now(), days);
      // Only mentions in channels. A match in a 1:1 DM or a group DM is personal and is never stored.
      const mentions = ((await call('search.messages', { query: `<@${me.id}> after:${since}`, sort: 'timestamp', sort_dir: 'desc', count: 100 })).messages?.matches || [])
        .filter((m) => m.channel?.id && m.ts && isPerson(m) && inChannel(m.channel));
      const fetched = sqlTime(this.now());
      const seen = new Set();
      const candidates = [];
      for (const m of mentions) { const k = keyOf(m); if (seen.has(k)) continue; seen.add(k); candidates.push(m); }
      let softError = '';
      for (const m of candidates) {
        const channel = m.channel.id; if (m.user === me.id) continue;
        const thread = threadOf(m) || m.ts;
        const known = get(this.db, 'SELECT replied_at, dismissed_at FROM slack_inbox WHERE channel = ? AND ts = ?', channel, m.ts);
        let repliedAt = known?.replied_at ?? null;
        if (!known || (!known.replied_at && !known.dismissed_at)) {
          // One failing lookup (a channel Chris left, say) stores the row unchecked; a rate limit ends the poll.
          try {
            const r = await call('conversations.replies', { channel, ts: thread, oldest: m.ts, limit: 50 });
            const mine = (r.messages || []).find((x) => x.user === me.id && later(x.ts, m.ts));
            if (mine) repliedAt = tsToSql(mine.ts);
          } catch (e) {
            if (e instanceof SlackError && e.status === 429) throw e;
            softError ||= e.message;
          }
        }
        run(this.db, `INSERT INTO slack_inbox (channel, ts, thread_ts, kind, author_id, author_name, channel_name, text, permalink, posted_at, fetched_at, replied_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(channel, ts) DO UPDATE SET text = excluded.text, permalink = excluded.permalink, author_name = excluded.author_name, fetched_at = excluded.fetched_at, replied_at = COALESCE(excluded.replied_at, slack_inbox.replied_at)`,
          channel, m.ts, thread, 'mention', m.user, await this.#name(call, m), m.channel.name || '', String(m.text || ''), slackLink(m.permalink), tsToSql(m.ts), fetched, repliedAt);
      }
      run(this.db, 'DELETE FROM slack_inbox WHERE posted_at < ?', `${since} 00:00:00`);
      this.fetchedAt = fetched; this.lastError = softError;
    } catch (e) {
      this.lastError = e instanceof SlackError && e.status === 429 ? `slack rate limit, retrying after ${e.retryAfter}s` : e.message;
      if (e instanceof SlackError && AUTH_GONE.has(e.code)) this.user = null;
    }
    return this.summary();
  }
}
