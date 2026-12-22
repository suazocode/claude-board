import { all, get, run, addEvent, parseRow, sqlNow } from '../db.js';
import { getSetting } from '../settings.js';
import { issueToTicket, statusOf, jiraTime, teamOf, sprintOf, TEAM_FIELD, SPRINT_FIELD } from './map.js';
import { adfToText } from './adf.js';
import { makeJiraClient, makeJiraCreator, JiraError } from './client.js';
import { clearArchive } from '../archive.js';

const JIRA_COLS = ['jira_status', 'jira_status_category', 'jira_type', 'jira_assignee', 'jira_updated', 'jira_team', 'jira_sprint'];
const QUIET_COLS = new Set(['jira_updated', 'jira_team', 'jira_sprint']); // changes nobody needs an event for
const findTicket = (db, key) => parseRow(get(db, "SELECT * FROM tickets WHERE (source = 'jira' AND source_ref = ?) OR jira_key = ? ORDER BY CASE WHEN source = 'jira' THEN 0 ELSE 1 END LIMIT 1", key, key));
// Adds the tags whose lowercase form is absent; an existing spelling wins ('story' stays when Jira says 'Story').
const mergeTags = (have, add) => { const out = [...have]; const seen = new Set(have.map((t) => String(t).toLowerCase())); for (const t of add) { const k = String(t).toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(t); } } return out; };
const isDismissed = (db, key) => !!get(db, 'SELECT 1 FROM jira_dismissed WHERE key = ?', key);

// Upserts the issues the assigned-to-me query returned. Returns counts plus the keys whose Jira `updated` moved
// (the caller refreshes their latest comment). Only `source = 'jira'` tickets are moved; a ticket from another source
// that carries the key gets its jira_* columns only. A ticket on Done stays there: Jira closing it is a no-op and Jira
// reopening it leaves the board's Done alone (status and priority hold; jira_* still refresh). Keys Chris deleted from
// the board (jira_dismissed) are skipped and counted.
export function applyIssues(db, issues, { meId, now, tracked = false }) {
  let created = 0, updated = 0, moved = 0, dismissed = 0;
  const changedKeys = [];
  for (const issue of issues) {
    if (isDismissed(db, issue.key)) { dismissed++; continue; }
    const t = issueToTicket(issue, meId);
    const existing = findTicket(db, issue.key);
    if (!existing) {
      const r = run(db, `INSERT INTO tickets (title, body, area, status, priority, source, source_ref, jira_key, tags, jira_inbox, jira_status, jira_status_category, jira_type, jira_assignee, jira_updated, jira_synced_at, jira_team, jira_sprint, jira_tracked)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, t.title, t.body, t.area, t.status, t.priority, t.source, t.source_ref, t.jira_key, JSON.stringify(t.tags), tracked ? 0 : 1, t.jira_status, t.jira_status_category, t.jira_type, t.jira_assignee, t.jira_updated, now, t.jira_team, t.jira_sprint, tracked ? 1 : 0);
      addEvent(db, r.lastInsertRowid, 'sync', tracked ? `tracking ${issue.key} (${t.jira_status}${t.jira_assignee ? `, assigned to ${t.jira_assignee}` : ''})` : `imported from Jira ${issue.key} (${t.jira_status})`);
      created++; changedKeys.push(issue.key);
      continue;
    }
    const own = existing.source === 'jira';
    const jiraChanged = JIRA_COLS.some((c) => (existing[c] ?? '') !== t[c]);
    const shownChanged = JIRA_COLS.filter((c) => !QUIET_COLS.has(c)).some((c) => (existing[c] ?? '') !== t[c]); // drives the event only: an edit nobody sees is not news
    const tags = own ? mergeTags(existing.tags, t.tags) : existing.tags; // another source's tags are Chris's
    const tagsChanged = own && JSON.stringify(tags) !== JSON.stringify(existing.tags);
    const fillBody = own && !existing.body && t.body;
    const canMove = own && !existing.status_locked && existing.status !== 'done';
    const statusMoves = canMove && existing.status !== t.status;
    const prioMoves = canMove && existing.priority !== t.priority;
    const startsTracking = tracked && !existing.jira_tracked;
    const touched = jiraChanged || tagsChanged || fillBody || statusMoves || prioMoves || startsTracking;
    run(db, `UPDATE tickets SET jira_status = ?, jira_status_category = ?, jira_type = ?, jira_assignee = ?, jira_updated = ?, jira_synced_at = ?, jira_key = CASE WHEN jira_key = '' THEN ? ELSE jira_key END,
      jira_team = ?, jira_sprint = ?, jira_tracked = CASE WHEN ? THEN 1 ELSE jira_tracked END, jira_inbox = CASE WHEN ? THEN 0 ELSE jira_inbox END,
      tags = ?, body = CASE WHEN ? THEN ? ELSE body END, status = CASE WHEN ? THEN ? ELSE status END, priority = CASE WHEN ? THEN ? ELSE priority END
      ${touched ? ", updated_at = datetime('now')" : ''} WHERE id = ?`,
      t.jira_status, t.jira_status_category, t.jira_type, t.jira_assignee, t.jira_updated, now, issue.key, t.jira_team, t.jira_sprint, tracked ? 1 : 0, tracked ? 1 : 0, JSON.stringify(tags), fillBody ? 1 : 0, t.body, statusMoves ? 1 : 0, t.status, prioMoves ? 1 : 0, t.priority, existing.id);
    if (statusMoves) { addEvent(db, existing.id, 'status', `${existing.status} -> ${t.status} (Jira: ${t.jira_status})`); moved++; }
    if (statusMoves && t.status !== 'done') clearArchive(db, existing.id); // an open ticket is never hidden (a Done ticket cannot move here, so this guards a stale flag)
    if (startsTracking) addEvent(db, existing.id, 'sync', `tracking ${issue.key}`);
    if (shownChanged && !statusMoves) addEvent(db, existing.id, 'sync', `Jira: ${t.jira_status}${t.jira_assignee ? `, assigned to ${t.jira_assignee}` : ''}`);
    if (touched) updated++;
    if ((existing.jira_updated ?? '') !== t.jira_updated) changedKeys.push(issue.key);
  }
  return { created, updated, moved, dismissed, changedKeys };
}

// Keys that were on the board as source='jira' but did not come back from the assigned query. `lookups` maps key ->
// { status, assignee } (or absent when Jira did not return the key).
export function settleMissing(db, keys, lookups, { meId, now }) {
  let closed = 0, reassigned = 0, stillMine = 0, missing = 0;
  for (const key of keys) {
    const existing = parseRow(get(db, "SELECT * FROM tickets WHERE source = 'jira' AND source_ref = ?", key));
    if (!existing) continue;
    const f = lookups[key];
    if (!f) { run(db, "UPDATE tickets SET jira_status = 'not found', jira_status_category = '', jira_synced_at = ? WHERE id = ?", now, existing.id); if (existing.jira_status !== 'not found') addEvent(db, existing.id, 'sync', 'Jira: key not found'); missing++; continue; }
    const name = f.status?.name || '', cat = f.status?.statusCategory?.key || '';
    const mine = f.assignee && f.assignee.accountId === meId;
    const assignee = f.assignee ? (mine ? '' : f.assignee.displayName || f.assignee.accountId || 'someone') : 'unassigned';
    if (cat === 'done') {
      const target = statusOf(name, cat);
      const moves = !existing.status_locked && existing.status !== target;
      run(db, `UPDATE tickets SET jira_team = ?, jira_sprint = ?, jira_status = ?, jira_status_category = ?, jira_assignee = ?, jira_synced_at = ?, status = CASE WHEN ? THEN ? ELSE status END${moves ? ", jira_inbox = 0, updated_at = datetime('now')" : ''} WHERE id = ?`, teamOf(f), sprintOf(f), name, cat, assignee, now, moves ? 1 : 0, target, existing.id);
      if (moves) { addEvent(db, existing.id, 'status', `${existing.status} -> ${target} (Jira: ${name})`); closed++; } // a locked ticket is not counted, or it would count on every poll
      if (moves && target !== 'done') clearArchive(db, existing.id); // a Jira status such as Review Complete is done in Jira but In Review here: the ticket is open again
    } else {
      run(db, 'UPDATE tickets SET jira_team = ?, jira_sprint = ?, jira_status = ?, jira_status_category = ?, jira_assignee = ?, jira_synced_at = ? WHERE id = ?', teamOf(f), sprintOf(f), name, cat, assignee, now, existing.id);
      if (existing.jira_assignee !== assignee) addEvent(db, existing.id, 'sync', `Jira: assigned to ${assignee}`);
      if (assignee === '') stillMine++; else reassigned++; // still mine: dropped out of the query for another reason
    }
  }
  return { closed, reassigned, stillMine, missing };
}

// Latest comment for a key (null clears it).
export function setComment(db, key, comment) {
  run(db, "UPDATE tickets SET jira_comment = ?, jira_comment_by = ?, jira_comment_at = ? WHERE (source = 'jira' AND source_ref = ?) OR jira_key = ?",
    comment ? adfToText(comment.body).slice(0, 2000) : '', comment?.author?.displayName || '', comment ? jiraTime(comment.created) : '', key, key);
}

export const jiraKeysOnBoard = (db) => all(db, "SELECT source_ref k FROM tickets WHERE source = 'jira' AND jira_status <> 'not found' AND jira_status_category <> 'done' AND status <> 'done'").map((r) => r.k);

const ACCOUNT = 'jira_token';
const FIELDS = `summary,description,status,priority,issuetype,parent,labels,assignee,updated,${TEAM_FIELD},${SPRINT_FIELD}`;
const SEARCH = '/rest/api/3/search/jql';
const JQL = 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC';
const KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const MAX_PAGES = 50;
const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
const isAuth = (e) => e instanceof JiraError && e.code === 'auth';
const isRate = (e) => e instanceof JiraError && e.status === 429;
const describe = (e) => (isRate(e) ? 'jira rate limit; next try at the usual interval'
  : isAuth(e) ? `jira said ${e.status === 403 ? 'Forbidden' : 'Unauthorized'}: check the email and token (${e.message})` : e.message);

// Mirrors the Jira issues assigned to Chris onto the board (read-only). One instance per server.
export class JiraSync {
  constructor({ db, secrets, fetchImpl = fetch, now = () => Date.now(), minuteMs = 60000, notify = () => {}, log = (...a) => console.error(...a) }) {
    this.db = db; this.secrets = secrets; this.fetchImpl = fetchImpl; this.now = now; this.minuteMs = minuteMs; this.notify = notify; this.log = log;
    this.hasToken = false; this.user = null; this.checkedAt = null; this.lastError = ''; this.lastResult = null;
    this.timer = null; this.polling = null; this.started = false; this.gen = 0; this.switching = null;
    this.creating = 0; this.createChain = Promise.resolve(); this.createWakers = []; // creates running or waiting (see withCreateLock)
  }

  #site() { return { site: getSetting(this.db, 'jira_base_url'), email: getSetting(this.db, 'jira_email') }; }
  enabled() { return getSetting(this.db, 'use_jira') !== '0'; }
  configured() { const { site, email } = this.#site(); return !!(this.enabled() && site && email && this.hasToken); }
  summary() {
    const { site, email } = this.#site();
    return { enabled: this.enabled(), configured: this.configured(), site, email, user: this.user,
      last_sync: get(this.db, "SELECT value FROM settings WHERE key = 'jira_last_sync'")?.value || null,
      last_error: this.lastError, last_result: this.lastResult, lane: get(this.db, "SELECT COUNT(*) n FROM tickets WHERE jira_inbox = 1 AND source = 'jira'").n };
  }
  secretsInfo() { return { jira_token: { set: this.hasToken, user: this.user, checked_at: this.checkedAt } }; }

  // Can the board create Jira issues now? The reason is shown next to the disabled tick on the subtask card.
  writeStatus() {
    const { site, email } = this.#site();
    if (!this.enabled()) return { ok: false, reason: 'Jira is switched off in Settings.' };
    if (!site) return { ok: false, reason: 'Set the Jira site in Settings.' };
    if (!email) return { ok: false, reason: 'Set your Jira email in Settings.' };
    if (!this.hasToken) return { ok: false, reason: 'Add a Jira API token in Settings.' };
    return { ok: true, reason: '' };
  }

  // Creates one issue under a parent (the only write this app makes to Jira; see makeJiraCreator) and assigns it to the token owner,
  // so the sync keeps it. Call it inside withCreateLock and store the key on the board ticket before the callback ends.
  async createIssue({ parentKey, summary, description }) {
    const token = await this.secrets.get(ACCOUNT).catch(() => '');
    this.hasToken = !!token;
    if (!token || !this.configured()) throw new JiraError(this.enabled() ? 'set up Jira in Settings first: the site, your email and an API token' : 'Jira is switched off in Settings');
    const { site, email } = this.#site();
    let create;
    try { create = makeJiraCreator({ baseUrl: site, email, token, fetchImpl: this.fetchImpl }); } catch (e) { throw new JiraError(e.message); }
    if (!this.user) { this.user = await this.#whoami(this.#client(token)); this.checkedAt = sqlNow(this.now()); }
    return create({ parentKey, summary, description, assigneeAccountId: this.user.accountId });
  }

  // Runs fn when no other create is running (creates go one at a time). While any create is running or waiting, a poll holds back the
  // step that applies issues to the board (see #poll), so it cannot import an issue the board has made but not yet linked to its ticket.
  async withCreateLock(fn) {
    const before = this.createChain;
    let release;
    this.createChain = new Promise((r) => { release = r; });
    this.creating++;
    try { await before; return await fn(); }
    finally {
      this.creating--;
      release();
      if (this.creating === 0) for (const wake of this.createWakers.splice(0)) wake();
    }
  }
  async #createsIdle() { while (this.creating > 0) await new Promise((r) => this.createWakers.push(r)); }

  #client(token) {
    const { site, email } = this.#site();
    try { return makeJiraClient({ baseUrl: site, email, token, fetchImpl: this.fetchImpl }); } catch (e) { throw new JiraError(e.message); }
  }
  async #whoami(client) { const r = await client('/rest/api/3/myself'); return { accountId: r.accountId, displayName: r.displayName || '' }; }

  // Checks the token with /myself before storing it. Polls asked for during the switch wait for it.
  async setToken(token) {
    const t = String(token ?? '').trim();
    if (!t) throw new JiraError('token is required');
    if (this.secrets.available === false) throw new JiraError('the Keychain is not available on this platform, so a Jira token cannot be stored');
    const { site, email } = this.#site();
    if (!site || !email) throw new JiraError('set the Jira site and email first');
    const me = await this.#whoami(this.#client(t));
    const inflight = this.polling, previous = this.switching; // captured synchronously, as in SlackInbox
    const switching = (async () => {
      if (previous) await previous.catch(() => {});
      if (inflight) await inflight; // a poll on the old token must not overwrite the new user afterwards
      try { await this.secrets.set(ACCOUNT, t); } catch (e) { throw new Error(`could not store the token in ${this.secrets.place || 'the Keychain'}: ` + String(e.message).split(t).join('[redacted]')); }
      this.user = me; this.hasToken = true; this.checkedAt = sqlNow(this.now()); this.lastError = '';
    })();
    this.switching = switching;
    try { await switching; } finally { if (this.switching === switching) this.switching = null; }
    return { ok: true, user: me };
  }
  // The site or email changed: the next poll asks /myself again.
  forget() { this.user = null; }

  // The tickets stay: they are Chris's board now.
  async clearToken() {
    if (this.switching) await this.switching.catch(() => {});
    if (this.polling) await this.polling;
    await this.secrets.del(ACCOUNT);
    this.hasToken = false; this.user = null; this.checkedAt = null; this.lastError = ''; this.lastResult = null;
  }

  // Polls now, then every jira_poll_min minutes (re-read each time). Same generation guard as SlackInbox.
  start() {
    this.stop();
    this.started = true;
    const gen = ++this.gen;
    const tick = async () => {
      try { await this.poll(); } catch (e) { this.log('jira poll failed', e); }
      if (!this.started || gen !== this.gen) return;
      const n = Number.parseInt(getSetting(this.db, 'jira_poll_min'), 10);
      const min = Math.min(Math.max(Number.isNaN(n) ? 5 : n, 1), 60); // '0' clamps to 1; only a non-number falls back to 5
      this.timer = setTimeout(tick, min * this.minuteMs);
      this.timer.unref?.();
    };
    tick();
  }
  stop() { this.started = false; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  // One pass. Never throws: errors land in last_error. A failure before applyIssues writes nothing; one after it keeps
  // what was written, and the comment fetches it did not finish are retried next poll.
  poll() {
    if (!this.polling) this.polling = (async () => { if (this.switching) await this.switching.catch(() => {}); return this.#poll(); })().finally(() => { this.polling = null; });
    return this.polling;
  }

  // Status and assignee for keys that left the assigned query. An issue moved to another project answers under its new
  // key, so `out` has no entry for the old key and it settles as not found; the new key arrives through the assigned query. Jira refuses the whole `key in (...)` with a 400 when one
  // key no longer exists, so a refused chunk is asked one key at a time (a 404 there means gone).
  async #lookup(client, keys) {
    const out = {};
    for (const part of chunk(keys, 50)) {
      try {
        const page = await client('/rest/api/3/search/jql', { jql: `key in (${part.join(',')})`, fields: `status,assignee,${TEAM_FIELD},${SPRINT_FIELD}`, maxResults: 100 });
        for (const i of page.issues || []) out[i.key] = i.fields;
      } catch (e) {
        if (!(e instanceof JiraError && e.status === 400)) throw e;
        for (const key of part) {
          try { const i = await client(`/rest/api/3/issue/${encodeURIComponent(key)}`, { fields: `status,assignee,${TEAM_FIELD},${SPRINT_FIELD}` }); out[key] = i.fields; }
          catch (e2) { if (!(e2 instanceof JiraError && e2.status === 404)) throw e2; }
        }
      }
    }
    return out;
  }

  // A client for the configured site, with the token owner known. Throws a JiraError the UI can show as it is.
  async #ready() {
    const token = await this.secrets.get(ACCOUNT).catch(() => '');
    this.hasToken = !!token;
    if (!token || !this.configured()) throw new JiraError(this.enabled() ? 'set up Jira in Settings first: the site, your email and an API token' : 'Jira is switched off in Settings');
    const client = this.#client(token);
    if (!this.user) { this.user = await this.#whoami(client); this.checkedAt = sqlNow(this.now()); }
    return client;
  }

  // Follows one issue by key whoever it is assigned to (an epic someone else owns, say). It is placed on the board at
  // once, flagged jira_tracked, and the normal sync keeps its status, assignee, team and sprint fresh. A key that was
  // deleted from the board is brought back on purpose.
  async track(rawKey) {
    const key = String(rawKey ?? '').trim().toUpperCase();
    if (!KEY.test(key)) throw new JiraError('that is not a Jira key; use the form AC-12345');
    const client = await this.#ready();
    let issue;
    try { issue = await client(`/rest/api/3/issue/${encodeURIComponent(key)}`, { fields: FIELDS }); }
    catch (e) { if (e instanceof JiraError && (e.status === 404 || e.status === 400)) throw new JiraError(`${key} was not found, or your Jira login cannot see it`); throw e; }
    run(this.db, 'DELETE FROM jira_dismissed WHERE key = ?', key);
    applyIssues(this.db, [issue], { meId: this.user.accountId, now: sqlNow(this.now()), tracked: true });
    try { const c = await client(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { orderBy: '-created', maxResults: 1 }); setComment(this.db, key, (c.comments || [])[0] || null); } catch { /* the comment is a nicety */ }
    return parseRow(get(this.db, "SELECT id, title, jira_key, jira_assignee, jira_status, jira_type, jira_team, jira_sprint, jira_tracked FROM tickets WHERE (source = 'jira' AND source_ref = ?) OR jira_key = ? ORDER BY CASE WHEN source = 'jira' THEN 0 ELSE 1 END LIMIT 1", key, key));
  }

  // Teams found on the issues assigned to me, most used first: the choices for "my team" in Settings.
  async teams() {
    const client = await this.#ready();
    const page = await client(SEARCH, { jql: 'assignee = currentUser() ORDER BY updated DESC', fields: TEAM_FIELD, maxResults: 100 });
    const by = new Map();
    for (const i of page.issues || []) { const t = i.fields?.[TEAM_FIELD]; if (t?.id && t?.name) { const e = by.get(t.id) || { id: t.id, name: t.name, count: 0 }; e.count++; by.set(t.id, e); } }
    return { teams: [...by.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) };
  }

  // The open (active or future) sprints of a team, found on its issues: the choices for "sprints to follow".
  // A team can span several boards, so there can be more than one active sprint.
  async sprints(teamId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(teamId || ''))) throw new JiraError('choose a team first');
    const client = await this.#ready();
    const found = new Map();
    let pageToken = null;
    for (let pages = 0; pages < 3; pages++) {
      const page = await client(SEARCH, { jql: `cf[10001] = "${teamId}" AND sprint in (openSprints(), futureSprints()) ORDER BY updated DESC`, fields: SPRINT_FIELD, maxResults: 100, nextPageToken: pageToken });
      for (const i of page.issues || []) for (const sp of i.fields?.[SPRINT_FIELD] || []) if ((sp.state === 'active' || sp.state === 'future') && !found.has(sp.id)) found.set(sp.id, { id: sp.id, name: sp.name, state: sp.state, start: sp.startDate || '', end: sp.endDate || '' });
      pageToken = page.nextPageToken || null;
      if (!pageToken) break;
    }
    const order = { active: 0, future: 1 };
    return { sprints: [...found.values()].sort((a, b) => order[a.state] - order[b.state] || a.start.localeCompare(b.start) || a.name.localeCompare(b.name)) };
  }

  async #poll() {
    let readError = '';
    const token = await this.secrets.get(ACCOUNT).catch((e) => { readError = e.message; return ''; });
    this.hasToken = !!token;
    if (!token) { this.user = null; this.lastError = readError; return this.summary(); }
    if (!this.configured()) { this.lastError = ''; return this.summary(); }
    try {
      const client = this.#client(token);
      if (!this.user) { this.user = await this.#whoami(client); this.checkedAt = sqlNow(this.now()); }
      const me = this.user;
      const issues = [];
      let pageToken = null, pages = 0;
      const tokens = new Set();
      do {
        // A token that repeats, or more than 50 pages (5,000 issues), means the paging is broken; nothing is written.
        if (++pages > MAX_PAGES || (pageToken && tokens.has(pageToken))) throw new JiraError('jira paging did not end');
        if (pageToken) tokens.add(pageToken);
        const page = await client('/rest/api/3/search/jql', { jql: JQL, fields: FIELDS, maxResults: 100, nextPageToken: pageToken });
        issues.push(...(page.issues || []));
        pageToken = page.nextPageToken || null;
      } while (pageToken);
      await this.#createsIdle(); // a create in flight finishes, and links its ticket to the new key, before any issue is applied
      const now = sqlNow(this.now());
      const known = new Set(issues.filter((i) => isDismissed(this.db, i.key) || get(this.db, "SELECT 1 FROM tickets WHERE (source = 'jira' AND source_ref = ?) OR jira_key = ?", i.key, i.key)).map((i) => i.key)); // a dismissed key is never the notified one
      const r = applyIssues(this.db, issues, { meId: me.accountId, now });
      const seen = new Set(issues.map((i) => i.key));
      const missing = jiraKeysOnBoard(this.db).filter((k) => !seen.has(k));
      const lookups = await this.#lookup(client, missing.filter((k) => KEY.test(k))); // anything else cannot be asked about, so it settles as not found
      const m = settleMissing(this.db, missing, lookups, { meId: me.accountId, now });
      // applyIssues already stored the new jira_updated, so a fetch that fails for a reason that may pass (rate limit,
      // auth, unreachable or timeout, 5xx) blanks it: the key counts as changed next poll and is fetched again. Any
      // other 4xx is permanent and counts as checked.
      let commentError = '';
      const pending = new Set(r.changedKeys);
      try {
        for (const key of r.changedKeys) {
          try { const c = await client(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { orderBy: '-created', maxResults: 1 }); setComment(this.db, key, (c.comments || [])[0] || null); pending.delete(key); }
          catch (e) { if (isRate(e) || isAuth(e)) throw e; if (e.status >= 400 && e.status < 500) pending.delete(key); commentError ||= `${key}: ${e.message}`; }
        }
      } finally {
        for (const k of pending) run(this.db, "UPDATE tickets SET jira_updated = '' WHERE (source = 'jira' AND source_ref = ?) OR jira_key = ?", k, k);
      }
      run(this.db, "INSERT INTO settings (key, value) VALUES ('jira_last_sync', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", now);
      this.lastResult = { created: r.created, updated: r.updated, moved: r.moved, dismissed: r.dismissed, closed: m.closed, reassigned: m.reassigned, stillMine: m.stillMine, missing: m.missing };
      this.lastError = commentError;
      if (r.created > 0) {
        const first = issues.find((i) => !known.has(i.key));
        const summary = String(first.fields?.summary || first.key).trim();
        const id = get(this.db, "SELECT id FROM tickets WHERE source = 'jira' AND source_ref = ?", first.key)?.id ?? null;
        try { this.notify({ title: 'New from Jira', body: r.created === 1 ? summary : `${r.created} tickets, e.g. ${summary}`, ticket_id: id }); } catch (e) { this.log('jira notify failed', e); }
      }
    } catch (e) {
      this.lastError = describe(e);
      if (isAuth(e)) this.user = null;
    }
    return this.summary();
  }
}
