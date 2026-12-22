import { all, get, run, addEvent, parseRow, sqlNow } from '../db.js';
import { getSetting } from '../settings.js';
import { clearArchive } from '../archive.js';
import { makeMondayClient, MondayError } from './client.js';
import { itemToTicket, mondayTime } from './map.js';

const ACCOUNT = 'monday_token';
const PAGE = 200, MAX_PAGES = 5; // per board, most recently updated first; anything past that is looked up by id, so nothing is lost
const COLUMNS_MS = 3600000; // how long a board's people columns are remembered: monday.com limits calls per day (200 on a free plan)
const GONE = ['not found', 'archived', 'deleted'];
const ITEM = `fragment F on Item { id name url state updated_at board { id name } group { title }
  column_values(types: [status, people, long_text]) { id type text column { title } ... on StatusValue { label is_done } ... on PeopleValue { persons_and_teams { id kind } } } }`;
const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
const isAuth = (e) => e instanceof MondayError && e.code === 'auth';

const COLS = ['monday_url', 'monday_board', 'monday_status', 'monday_done', 'monday_assignee', 'monday_updated'];
const isDismissed = (db, id) => !!get(db, 'SELECT 1 FROM monday_dismissed WHERE item_id = ?', id);
const findTicket = (db, id) => parseRow(get(db, "SELECT * FROM tickets WHERE source = 'monday' AND source_ref = ?", id));

// The boards picked in Settings (JSON [{id, name}]); anything unreadable counts as none.
export function followedBoards(db) {
  try { const v = JSON.parse(getSetting(db, 'monday_boards') || '[]'); return Array.isArray(v) ? v.filter((b) => b && /^\d+$/.test(b.id)) : []; } catch { return []; }
}

// Upserts items, with the same rules as the Jira sync: a new one lands in the From monday.com lane; status and priority follow monday.com
// unless the ticket is locked or already Done here; the title is never touched and the body only when it is empty. `mine`: the items came
// from the assigned-to-me query. An item that is already done is not imported, and one deleted from the board stays away.
export function applyItems(db, items, { meId, now, mine = false }) {
  const r = { created: 0, updated: 0, moved: 0, dismissed: 0, changedIds: [], createdIds: [] };
  for (const item of items) {
    const t = itemToTicket(item, meId, { mine });
    const id = t.source_ref;
    if (isDismissed(db, id)) { r.dismissed++; continue; }
    const have = findTicket(db, id);
    if (!have) {
      if (!mine || t.monday_done || GONE.includes(t.monday_status)) continue;
      const made = run(db, `INSERT INTO tickets (title, body, area, status, priority, source, source_ref, jira_inbox, monday_url, monday_board, monday_status, monday_done, monday_assignee, monday_updated, monday_synced_at)
        VALUES (?, ?, 'work', ?, ?, 'monday', ?, 1, ?, ?, ?, ?, ?, ?, ?)`, t.title, t.body, t.status, t.priority, id, ...COLS.map((c) => t[c]), now);
      addEvent(db, made.lastInsertRowid, 'sync', `imported from monday.com board ${t.monday_board}${t.monday_status ? ` (${t.monday_status})` : ''}`);
      r.created++; r.changedIds.push(id); r.createdIds.push(id);
      continue;
    }
    const gone = GONE.includes(t.monday_status);
    const canMove = !gone && !have.status_locked && have.status !== 'done';
    const statusMoves = canMove && have.status !== t.status, prioMoves = canMove && have.priority !== t.priority;
    const fillBody = !have.body && !!t.body;
    const changed = COLS.some((c) => have[c] !== t[c]);
    const touched = changed || statusMoves || prioMoves || fillBody;
    run(db, `UPDATE tickets SET ${COLS.map((c) => `${c} = ?`).join(', ')}, monday_synced_at = ?, status = ?, priority = ?, body = ?${t.monday_done && statusMoves ? ', jira_inbox = 0' : ''}${touched ? ", updated_at = datetime('now')" : ''} WHERE id = ?`,
      ...COLS.map((c) => t[c]), now, statusMoves ? t.status : have.status, prioMoves ? t.priority : have.priority, fillBody ? t.body : have.body, have.id);
    if (statusMoves) {
      addEvent(db, have.id, 'status', `${have.status} -> ${t.status} (monday.com: ${t.monday_status || 'no status'})`); r.moved++;
      if (t.status !== 'done') clearArchive(db, have.id);
    } else if (have.monday_status !== t.monday_status || have.monday_assignee !== t.monday_assignee) {
      addEvent(db, have.id, 'sync', `monday.com: ${t.monday_status || 'no status'}${t.monday_assignee ? `, ${t.monday_assignee === 'unassigned' ? 'unassigned' : `assigned to ${t.monday_assignee}`}` : ''}`);
    }
    if (touched) r.updated++;
    if (have.monday_updated !== t.monday_updated && !gone) r.changedIds.push(id);
  }
  return r;
}

const openIdsOnBoard = (db) => all(db, `SELECT source_ref k FROM tickets WHERE source = 'monday' AND monday_status NOT IN (${GONE.map(() => '?').join(', ')}) AND monday_done = 0 AND status <> 'done'`, ...GONE).map((r) => r.k);

// Mirrors the monday.com items assigned to Chris, on the boards picked in Settings, onto the board (read-only). One instance per server;
// the token switch, the timer and the generation guard work as in JiraSync.
export class MondaySync {
  constructor({ db, secrets, fetchImpl = fetch, now = () => Date.now(), minuteMs = 60000, notify = () => {}, log = (...a) => console.error(...a) }) {
    this.db = db; this.secrets = secrets; this.fetchImpl = fetchImpl; this.now = now; this.minuteMs = minuteMs; this.notify = notify; this.log = log;
    this.hasToken = false; this.user = null; this.checkedAt = null; this.lastError = ''; this.lastResult = null; this.lastSync = null;
    this.columns = null; // { key, at, boards: [{ id, people: [column id] }] }
    this.timer = null; this.polling = null; this.started = false; this.gen = 0; this.switching = null;
  }

  enabled() { return getSetting(this.db, 'use_monday') === '1'; }
  configured() { return this.enabled() && this.hasToken && followedBoards(this.db).length > 0; }
  summary() {
    return { enabled: this.enabled(), configured: this.configured(), user: this.user, last_sync: this.lastSync, last_error: this.lastError, last_result: this.lastResult,
      lane: get(this.db, "SELECT COUNT(*) n FROM tickets WHERE jira_inbox = 1 AND source = 'monday'").n };
  }
  secretsInfo() { return { monday_token: { set: this.hasToken, user: this.user, checked_at: this.checkedAt } }; }

  async #whoami(query) {
    const { me } = await query('query { me { id name } }');
    if (!me?.id) throw new MondayError('monday.com did not say who the token belongs to');
    return { id: String(me.id), name: me.name || '' };
  }

  // Checks the token with `me` before storing it. Polls asked for during the switch wait for it.
  async setToken(token) {
    const t = String(token ?? '').trim();
    if (!t) throw new MondayError('token is required');
    if (this.secrets.available === false) throw new MondayError('the Keychain is not available on this platform, so a monday.com token cannot be stored');
    const me = await this.#whoami(makeMondayClient({ token: t, fetchImpl: this.fetchImpl }));
    const inflight = this.polling, previous = this.switching; // captured synchronously, as in JiraSync
    const switching = (async () => {
      if (previous) await previous.catch(() => {});
      if (inflight) await inflight;
      try { await this.secrets.set(ACCOUNT, t); } catch (e) { throw new Error(`could not store the token in ${this.secrets.place || 'the Keychain'}: ` + String(e.message).split(t).join('[redacted]')); }
      this.user = me; this.hasToken = true; this.checkedAt = sqlNow(this.now()); this.lastError = ''; this.columns = null;
    })();
    this.switching = switching;
    try { await switching; } finally { if (this.switching === switching) this.switching = null; }
    return { ok: true, user: me };
  }

  // The tickets stay: they are Chris's board now.
  async clearToken() {
    if (this.switching) await this.switching.catch(() => {});
    if (this.polling) await this.polling;
    await this.secrets.del(ACCOUNT);
    this.hasToken = false; this.user = null; this.checkedAt = null; this.lastError = ''; this.lastResult = null; this.columns = null;
  }

  start() {
    this.stop();
    this.started = true;
    const gen = ++this.gen;
    const tick = async () => {
      try { await this.poll(); } catch (e) { this.log('monday.com poll failed', e); }
      if (!this.started || gen !== this.gen) return;
      const n = Number.parseInt(getSetting(this.db, 'monday_poll_min'), 10);
      this.timer = setTimeout(tick, Math.min(Math.max(Number.isNaN(n) ? 15 : n, 1), 60) * this.minuteMs);
      this.timer.unref?.();
    };
    tick();
  }
  stop() { this.started = false; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  // One pass; never throws: errors land in last_error. Everything is read before anything is written.
  poll() {
    if (!this.polling) this.polling = (async () => { if (this.switching) await this.switching.catch(() => {}); return this.#poll(); })().finally(() => { this.polling = null; });
    return this.polling;
  }

  // The boards the token can see, most recently used first: the choices in Settings. Sub-item boards and documents are left out.
  async boards() {
    const token = await this.secrets.get(ACCOUNT);
    this.hasToken = !!token;
    if (!token) throw new MondayError('add a monday.com API token first');
    const query = makeMondayClient({ token, fetchImpl: this.fetchImpl });
    const out = [];
    for (let page = 1; page <= 5; page++) {
      const { boards = [] } = await query('query ($page: Int) { boards(limit: 100, page: $page, order_by: used_at) { id name type workspace { name } } }', { page });
      for (const b of boards) if (b && b.type === 'board') out.push({ id: String(b.id), name: b.name, workspace: b.workspace?.name || '' });
      if (boards.length < 100) break;
    }
    return { boards: out };
  }

  // Which columns hold people, per board: the assigned-to-me filter needs their ids.
  async #peopleColumns(query, ids) {
    const key = ids.join(',');
    if (this.columns?.key === key && this.now() - this.columns.at < COLUMNS_MS) return this.columns.boards;
    const { boards = [] } = await query('query ($ids: [ID!]) { boards(ids: $ids, limit: 100) { id columns(types: [people]) { id } } }', { ids });
    this.columns = { key, at: this.now(), boards: boards.filter(Boolean).map((b) => ({ id: String(b.id), people: (b.columns || []).map((c) => c.id) })) };
    return this.columns.boards;
  }

  // Items assigned to me on the followed boards. The first page of every board comes in one request.
  async #assigned(query, boards) {
    const asked = boards.filter((b) => b.people.length);
    if (!asked.length) return [];
    const variables = {};
    asked.forEach((b, i) => {
      variables[`b${i}`] = [b.id];
      variables[`q${i}`] = { operator: 'or', rules: b.people.map((column_id) => ({ column_id, operator: 'any_of', compare_value: ['assigned_to_me'] })), order_by: [{ column_id: '__last_updated__', direction: 'desc' }] };
    });
    const first = await query(`query (${asked.map((_, i) => `$b${i}: [ID!], $q${i}: ItemsQuery`).join(', ')}) {
      ${asked.map((_, i) => `p${i}: boards(ids: $b${i}) { items_page(limit: ${PAGE}, query_params: $q${i}) { cursor items { ...F } } }`).join('\n      ')} }\n${ITEM}`, variables);
    const items = [];
    for (let i = 0; i < asked.length; i++) {
      let page = first[`p${i}`]?.[0]?.items_page;
      for (let n = 1; page; n++) {
        items.push(...(page.items || []));
        if (!page.cursor || n >= MAX_PAGES) break;
        page = (await query(`query ($cursor: String!) { next_items_page(limit: ${PAGE}, cursor: $cursor) { cursor items { ...F } } }\n${ITEM}`, { cursor: page.cursor })).next_items_page;
      }
    }
    return [...new Map(items.map((i) => [String(i.id), i])).values()];
  }

  async #lookup(query, ids) {
    const out = [];
    for (const part of chunk(ids, 100)) out.push(...((await query(`query ($ids: [ID!]) { items(ids: $ids, limit: 100) { ...F } }\n${ITEM}`, { ids: part })).items || []).filter(Boolean));
    return out;
  }

  // The latest update (monday.com's comment) of items that changed. An id not reached is marked unread, so the next poll asks again.
  async #comments(query, ids) {
    const pending = new Set(ids);
    try {
      for (const part of chunk(ids, 100)) {
        const { items = [] } = await query('query ($ids: [ID!]) { items(ids: $ids, limit: 100) { id updates(limit: 1) { text_body created_at creator { name } } } }', { ids: part });
        for (const i of items) {
          const u = i?.updates?.[0];
          run(this.db, "UPDATE tickets SET monday_comment = ?, monday_comment_by = ?, monday_comment_at = ? WHERE source = 'monday' AND source_ref = ?", String(u?.text_body || '').trim().slice(0, 2000), u?.creator?.name || '', mondayTime(u?.created_at), String(i.id));
        }
        for (const id of part) pending.delete(id);
      }
    } finally { for (const id of pending) run(this.db, "UPDATE tickets SET monday_updated = '' WHERE source = 'monday' AND source_ref = ?", id); }
  }

  async #poll() {
    let readError = '';
    const token = await this.secrets.get(ACCOUNT).catch((e) => { readError = e.message; return ''; });
    this.hasToken = !!token;
    if (!token) this.user = null;
    if (!this.configured()) { this.lastError = this.enabled() ? readError : ''; return this.summary(); }
    try {
      const query = makeMondayClient({ token, fetchImpl: this.fetchImpl });
      if (!this.user) { this.user = await this.#whoami(query); this.checkedAt = sqlNow(this.now()); }
      const meId = this.user.id;
      const boards = await this.#peopleColumns(query, followedBoards(this.db).map((b) => b.id));
      const mine = await this.#assigned(query, boards);
      const seen = new Set(mine.map((i) => String(i.id)));
      const missing = openIdsOnBoard(this.db).filter((id) => !seen.has(id)); // reassigned, archived, deleted, or on a board no longer followed
      const looked = missing.length ? await this.#lookup(query, missing) : [];
      const now = sqlNow(this.now());
      const a = applyItems(this.db, mine, { meId, now, mine: true });
      const b = applyItems(this.db, looked, { meId, now });
      const found = new Set(looked.map((i) => String(i.id)));
      const lost = missing.filter((id) => !found.has(id));
      for (const id of lost) {
        const t = findTicket(this.db, id);
        if (!t) continue; // deleted from the board while monday.com was answering
        run(this.db, "UPDATE tickets SET monday_status = 'not found', monday_synced_at = ? WHERE id = ?", now, t.id);
        addEvent(this.db, t.id, 'sync', 'monday.com: item not found');
      }
      this.lastSync = now;
      this.lastResult = { created: a.created, updated: a.updated + b.updated, moved: a.moved + b.moved, dismissed: a.dismissed, missing: lost.length };
      const noPeople = followedBoards(this.db).filter((f) => !boards.some((x) => x.id === f.id && x.people.length));
      this.lastError = noPeople.length ? `no people column, or no access: ${noPeople.map((x) => x.name || x.id).join(', ')}` : '';
      if (a.created) {
        const t = findTicket(this.db, a.createdIds[0]);
        try { this.notify({ title: 'New from monday.com', body: a.created === 1 ? t.title : `${a.created} tickets, e.g. ${t.title}`, ticket_id: t.id }); } catch (e) { this.log('monday.com notify failed', e); }
      }
      await this.#comments(query, [...a.changedIds, ...b.changedIds]);
    } catch (e) {
      this.columns = null; // a deleted people column would otherwise fail every poll for an hour
      this.lastError = e.code === 'rate' ? 'monday.com rate limit; next try at the usual interval' : isAuth(e) ? `${e.message}. Check the token in Settings` : e.message;
      if (isAuth(e)) this.user = null;
    }
    return this.summary();
  }
}
