// Subtasks: an agent proposes a split, Chris decides, the board makes the tickets (and, when he asks, the Jira sub-tasks).
// Plain SQL and no model. Spec: docs/superpowers/specs/2026-12-01-ticket-subtasks-design.md.
import { all, get, run, addEvent, sqlNow } from './db.js';
import { getSetting } from './settings.js';

// status is the HTTP status the API answers with.
export class SubtaskRefused extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

export const LIMITS = { items: 8, title: { min: 3, max: 140 }, body: 4000, reason: 400, create: 12 };

export const pendingProposal = (db, ticketId) => get(db, "SELECT * FROM subtask_proposals WHERE ticket_id = ? AND status = 'pending'", ticketId) ?? null;
export const proposalsFor = (db, ticketId) => all(db, 'SELECT * FROM subtask_proposals WHERE ticket_id = ? ORDER BY id DESC', ticketId);
export function parseItems(row) {
  try { const v = JSON.parse(row.items); return Array.isArray(v) ? v : []; } catch { return []; }
}

export const PARKED = 'Proposal recorded. End your turn with an UPDATE saying you are waiting for Chris to approve the split.';
const oneLine = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

// One proposed item as the tool sent it ({ title, body, agent, reason }) to what is stored. agent is a name; it becomes an id.
function cleanItem(db, raw, n) {
  const at = `item ${n + 1}`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SubtaskRefused(`${at} must be an object with title, body, agent and reason`);
  if (typeof raw.title !== 'string') throw new SubtaskRefused(`${at}: title is required`);
  const title = oneLine(raw.title);
  if (title.length < LIMITS.title.min || title.length > LIMITS.title.max) throw new SubtaskRefused(`${at}: title must be ${LIMITS.title.min} to ${LIMITS.title.max} characters (it is ${title.length})`);
  if (raw.body != null && typeof raw.body !== 'string') throw new SubtaskRefused(`${at}: body must be text`);
  if (raw.reason != null && typeof raw.reason !== 'string') throw new SubtaskRefused(`${at}: reason must be text`);
  const body = String(raw.body ?? '').trim();
  if (body.length > LIMITS.body) throw new SubtaskRefused(`${at}: body is longer than ${LIMITS.body} characters`);
  const reason = String(raw.reason ?? '').trim();
  if (!reason) throw new SubtaskRefused(`${at}: reason is required (one or two sentences on why this is its own subtask)`);
  if (reason.length > LIMITS.reason) throw new SubtaskRefused(`${at}: reason is longer than ${LIMITS.reason} characters`);
  const name = String(raw.agent ?? '').trim();
  let agent_id = null;
  if (name) {
    const a = get(db, 'SELECT id FROM agents WHERE active = 1 AND lower(name) = lower(?)', name);
    if (!a) throw new SubtaskRefused(`${at}: no agent named "${name}" (agents on the board: ${all(db, 'SELECT name FROM agents WHERE active = 1 ORDER BY name LIMIT 40').map((x) => x.name).join(', ')})`);
    agent_id = a.id;
  }
  return { title, body, agent_id, reason, jira: true }; // the Jira tick starts on; Chris can untick it on the card
}

// The tool's work. Only a root run may propose, and not on a ticket that is itself a subtask. The proposal belongs to the root run's
// ticket and agent. The ticket moves to In Review so it shows as waiting on Chris; nothing is created until he decides.
export function createProposal({ db, runner, callerRunId, items }) {
  const caller = runner.active.get(callerRunId);
  if (!caller) throw new SubtaskRefused('the calling run has ended');
  if (caller.parentId != null) throw new SubtaskRefused('only the agent running the ticket can propose subtasks. Say in your reply that you think the ticket should be split; your manager decides whether to propose it.');
  if (getSetting(db, 'subtask_proposals') !== '1') throw new SubtaskRefused('Subtask proposals are switched off in Settings. Carry on with the ticket as it is, or say what blocks you.');
  const root = get(db, 'SELECT id, ticket_id, agent_id FROM runs WHERE id = ?', caller.rootId);
  if (!root) throw new SubtaskRefused('the root run was not found');
  const ticket = get(db, 'SELECT title, status, parent_id FROM tickets WHERE id = ?', root.ticket_id);
  if (ticket.parent_id != null) throw new SubtaskRefused('this ticket is already a subtask; subtasks cannot be split again. Do the work, or say what blocks you.');
  if (pendingProposal(db, root.ticket_id)) throw new SubtaskRefused('this ticket already has a pending subtask proposal. End your turn and wait for Chris.');
  if (!Array.isArray(items) || items.length < 1 || items.length > LIMITS.items) throw new SubtaskRefused(`items must be a list of 1 to ${LIMITS.items} subtasks`);
  const clean = items.map((raw, n) => cleanItem(db, raw, n));
  const name = get(db, 'SELECT name FROM agents WHERE id = ?', root.agent_id)?.name || 'An agent';
  const id = Number(run(db, 'INSERT INTO subtask_proposals (ticket_id, run_id, agent_id, items) VALUES (?, ?, ?, ?)', root.ticket_id, root.id, root.agent_id, JSON.stringify(clean)).lastInsertRowid);
  if (ticket.status !== 'in_review') {
    // Leaving Done un-archives, as the PATCH route does: a ticket waiting on Chris must never be hidden from the board.
    run(db, "UPDATE tickets SET status = 'in_review', archived_at = '' WHERE id = ?", root.ticket_id);
    addEvent(db, root.ticket_id, 'status', `${ticket.status} -> in_review (subtask proposal)`);
  }
  addEvent(db, root.ticket_id, 'subtasks', `subtask proposal #${id} by ${name} (${clean.length} items)`);
  run(db, "INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, 'system', ?, ?, ?)", root.ticket_id, root.agent_id, root.id, `Subtasks proposed by ${name} (${clean.length}):\n${clean.map((it, i) => `${i + 1}. ${it.title}`).join('\n')}`);
  run(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", root.ticket_id);
  try { runner.notify?.({ title: 'Subtask proposal', body: `${ticket.title}: ${name} proposes ${clean.length} subtasks`, ticket_id: root.ticket_id }); } catch (e) { console.error('subtask notify failed', e); }
  return { id, message: PARKED };
}

const retrying = new Set(); // proposal ids whose Jira calls are in flight, so a second click cannot start another round

function agentOrNull(db, v) {
  if (v === '' || v == null) return null;
  const id = typeof v === 'boolean' ? NaN : Number(v);
  if (!Number.isInteger(id) || id <= 0 || !get(db, 'SELECT 1 FROM agents WHERE id = ? AND active = 1', id)) throw new SubtaskRefused('agent not found');
  return id;
}

// What Chris sent from the card. { index, title, agent_id, jira } picks an item of the proposal and may edit it; { title, body, agent_id, jira }
// with no index is an item he typed by hand. Everything is checked before anything is made.
function checkEntries(db, items, entries) {
  if (!Array.isArray(entries) || !entries.length) throw new SubtaskRefused('choose at least one subtask to create');
  if (entries.length > LIMITS.create) throw new SubtaskRefused(`create at most ${LIMITS.create} subtasks at a time`);
  const seen = new Set();
  return entries.map((e, n) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw new SubtaskRefused(`entry ${n + 1} must be an object`);
    const picked = e.index !== undefined && e.index !== null;
    let base = { title: '', body: '', agent_id: null, reason: '', jira: true };
    if (picked) {
      if (!Number.isInteger(e.index) || e.index < 0 || e.index >= items.length) throw new SubtaskRefused(`there is no item ${e.index}`);
      if (seen.has(e.index)) throw new SubtaskRefused(`item ${e.index} is listed twice`);
      seen.add(e.index);
      base = items[e.index];
    }
    if (e.title != null && typeof e.title !== 'string') throw new SubtaskRefused('title must be text');
    if (!picked && e.body != null && typeof e.body !== 'string') throw new SubtaskRefused('body must be text');
    const title = oneLine(e.title ?? base.title);
    if (title.length < LIMITS.title.min || title.length > LIMITS.title.max) throw new SubtaskRefused(`title must be ${LIMITS.title.min} to ${LIMITS.title.max} characters (it is ${title.length})`);
    const body = picked ? base.body : String(e.body ?? '').trim();
    if (body.length > LIMITS.body) throw new SubtaskRefused(`body is longer than ${LIMITS.body} characters`);
    return { index: picked ? e.index : null, title, body, agent_id: agentOrNull(db, 'agent_id' in e ? e.agent_id : base.agent_id), reason: base.reason, jira: 'jira' in e ? e.jira === true : base.jira !== false };
  });
}

// A board ticket for one subtask: Backlog, under the parent, the parent's area and repo, the chosen agent (or none). Depth is one:
// a ticket that is itself a subtask cannot have subtasks.
export function createSubtaskTicket(db, parent, { title, body = '', agent_id = null }) {
  if (parent.parent_id != null) throw new SubtaskRefused('a subtask cannot have subtasks', 400);
  const r = run(db, "INSERT INTO tickets (title, body, area, status, repo, agent_id, parent_id, source) VALUES (?, ?, ?, 'backlog', ?, ?, ?, 'manual')", title, body, parent.area, parent.repo, agent_id, parent.id);
  const id = Number(r.lastInsertRowid);
  addEvent(db, id, 'created', `created as a subtask of #${parent.id}`);
  return id;
}

function patchItem(db, proposalId, index, patch) {
  const row = get(db, 'SELECT items FROM subtask_proposals WHERE id = ?', proposalId);
  if (!row) return;
  const items = parseItems(row);
  if (!items[index]) return;
  items[index] = { ...items[index], ...patch };
  run(db, 'UPDATE subtask_proposals SET items = ? WHERE id = ?', JSON.stringify(items), proposalId);
}

// The Jira key the caller saw on the parent (the card sends it as parent_key) must still be the parent's key, so a key changed behind the
// card cannot send a create to another issue. Needed whenever a Jira call may follow; '' means the parent had no key.
function checkParentKey(parent, parentKey, needed) {
  if (!needed) return;
  if (typeof parentKey !== 'string') throw new SubtaskRefused('parent_key is needed when a subtask is ticked for Jira: reload the ticket and try again', 409);
  if (parentKey !== (parent.jira_key || '')) throw new SubtaskRefused("the parent's Jira key changed since this was loaded: reload the ticket and check it", 409);
}

// Why a Jira create cannot be tried now, or ''.
function writeBlock(parent, jira) {
  if (!parent?.jira_key) return 'the parent ticket has no Jira key.';
  if (!jira) return 'Jira is not available on this server.';
  const s = jira.writeStatus();
  return s.ok ? '' : s.reason;
}

// Makes the Jira sub-task for each listed item that wants one and has no key yet, one at a time. A failure marks that item with its
// error and goes on. The key goes on the board ticket inside the create lock, so the sync cannot import the issue as a duplicate.
// Safe to call again: an item that has a key (on the item, or on its ticket, checked again inside the lock) is skipped.
async function pushToJira({ db, jira, proposalId, indexes, parentKey }) {
  for (const index of indexes) {
    const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', proposalId);
    if (!row) return; // the parent went away
    const item = parseItems(row)[index];
    const parent = get(db, 'SELECT id, jira_key FROM tickets WHERE id = ?', row.ticket_id);
    const sub = item?.ticket_id ? get(db, 'SELECT id, jira_key FROM tickets WHERE id = ?', item.ticket_id) : null;
    if (!item || !item.jira || !sub || item.jira_key) continue;
    if (sub.jira_key) { patchItem(db, proposalId, index, { jira_key: sub.jira_key, jira_error: '' }); continue; }
    const why = writeBlock(parent, jira);
    if (why) { patchItem(db, proposalId, index, { jira_error: why }); continue; }
    try {
      await jira.withCreateLock(async () => {
        if (get(db, 'SELECT jira_key FROM tickets WHERE id = ?', sub.id)?.jira_key) return; // made while this call waited for its turn
        if ((get(db, 'SELECT jira_key FROM tickets WHERE id = ?', parent.id)?.jira_key || '') !== parentKey) throw new Error("the parent's Jira key changed while this was running, so nothing was sent to Jira");
        const made = await jira.createIssue({ parentKey: parent.jira_key, summary: item.title, description: item.body });
        run(db, 'UPDATE tickets SET jira_key = ? WHERE id = ?', made.key, sub.id);
        patchItem(db, proposalId, index, { jira_key: made.key, jira_error: '' });
        addEvent(db, sub.id, 'sync', `created in Jira as ${made.key}`);
      });
    } catch (e) { patchItem(db, proposalId, index, { jira_error: String(e.message || e).slice(0, 300) }); }
  }
}

// A proposal as the card shows it: who proposed, each item's agent name, the parent's Jira key, and whether Jira can be written now.
export function describeProposal(db, jira, row) {
  const ticket = get(db, 'SELECT title, jira_key FROM tickets WHERE id = ?', row.ticket_id);
  const agent = row.agent_id ? get(db, 'SELECT name, emoji FROM agents WHERE id = ?', row.agent_id) : null;
  const names = new Map(all(db, 'SELECT id, name FROM agents').map((a) => [a.id, a.name]));
  const write = !ticket?.jira_key ? { ok: false, reason: '' } : jira ? jira.writeStatus() : { ok: false, reason: 'Jira is not available on this server.' };
  return { ...row, items: parseItems(row).map((i) => ({ ...i, agent_name: names.get(i.agent_id) || '' })), ticket_title: ticket?.title || '',
    agent_name: agent?.name || '', agent_emoji: agent?.emoji || '', parent_jira_key: ticket?.jira_key || '', jira: write };
}

// One ticket's history, newest first; with no ticket, the pending proposals across the board.
export function listProposals(db, jira, { ticketId = null } = {}) {
  const rows = ticketId == null ? all(db, "SELECT * FROM subtask_proposals WHERE status = 'pending' ORDER BY id") : proposalsFor(db, ticketId);
  return rows.map((r) => describeProposal(db, jira, r));
}

// Cancels the ticket's pending proposal, if any, and says so on the ticket. Returns how many it cancelled.
export function cancelPendingProposal(db, ticketId, why) {
  const rows = all(db, "SELECT id, agent_id FROM subtask_proposals WHERE ticket_id = ? AND status = 'pending'", ticketId);
  for (const r of rows) {
    run(db, "UPDATE subtask_proposals SET status = 'cancelled', decided_at = ? WHERE id = ?", sqlNow(), r.id);
    run(db, "INSERT INTO comments (ticket_id, author, agent_id, body) VALUES (?, 'system', ?, ?)", ticketId, r.agent_id, `Subtask proposal cancelled: ${why}.`);
    addEvent(db, ticketId, 'subtasks', `subtask proposal #${r.id} cancelled: ${why}`);
  }
  return rows.length;
}

// Returns the described proposal, or null for an unknown id.
export function dismissProposal(db, jira, id) {
  const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id);
  if (!row) return null;
  if (row.status !== 'pending') throw new SubtaskRefused(`this proposal is already ${row.status}`, 409);
  run(db, "UPDATE subtask_proposals SET status = 'dismissed', decided_at = ? WHERE id = ?", sqlNow(), id);
  run(db, "INSERT INTO comments (ticket_id, author, agent_id, body) VALUES (?, 'system', ?, 'Subtask proposal dismissed.')", row.ticket_id, row.agent_id);
  addEvent(db, row.ticket_id, 'subtasks', `subtask proposal #${id} dismissed`);
  return describeProposal(db, jira, get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id));
}

// Chris's Create. The board tickets are made and the proposal marked created in one transaction with no await in it, so a second click
// finds it created and is refused. Then each ticked item goes to Jira. Returns the described proposal, or null for an unknown id.
export async function createFromProposal({ db, jira, id, entries, parentKey }) {
  const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id);
  if (!row) return null;
  if (row.status !== 'pending') throw new SubtaskRefused(`this proposal is already ${row.status}`, 409);
  const parent = get(db, 'SELECT * FROM tickets WHERE id = ?', row.ticket_id);
  if (parent.status === 'done') { // Done by some other road (the Jira sync moves status directly): there is nothing left to split
    cancelPendingProposal(db, row.ticket_id, 'the ticket is Done');
    throw new SubtaskRefused('the ticket is Done, so the proposal was cancelled', 409);
  }
  const items = parseItems(row);
  if (parent.parent_id != null) throw new SubtaskRefused('a subtask cannot have subtasks', 400); // before anything else, so the answer does not depend on the key
  const chosen = checkEntries(db, items, entries);
  checkParentKey(parent, parentKey, chosen.some((c) => c.jira));
  const next = items.map((i) => ({ ...i }));
  const made = [];
  db.exec('BEGIN');
  try {
    for (const c of chosen) {
      const ticketId = createSubtaskTicket(db, parent, c);
      const kept = { title: c.title, body: c.body, agent_id: c.agent_id, reason: c.reason, jira: c.jira && !!parent.jira_key, ticket_id: ticketId, jira_key: '', jira_error: '' };
      if (c.index === null) next.push(kept); else next[c.index] = kept;
      made.push({ ticketId, index: c.index === null ? next.length - 1 : c.index, jira: kept.jira });
    }
    run(db, "UPDATE subtask_proposals SET status = 'created', items = ?, decided_at = ? WHERE id = ? AND status = 'pending'", JSON.stringify(next), sqlNow(), id);
    addEvent(db, parent.id, 'subtasks', `subtask proposal #${id}: created ${made.length} (${made.map((m) => `#${m.ticketId}`).join(', ')})`);
    if (parent.status === 'in_review') { // it was parked for this decision; it is the agent's and Chris's again
      run(db, "UPDATE tickets SET status = 'in_progress', archived_at = '' WHERE id = ?", parent.id);
      addEvent(db, parent.id, 'status', 'in_review -> in_progress (subtasks created)');
    }
    run(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", parent.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  retrying.add(id);
  try { await pushToJira({ db, jira, proposalId: id, indexes: made.filter((m) => m.jira).map((m) => m.index), parentKey }); }
  finally { retrying.delete(id); }
  return describeProposal(db, jira, get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id));
}

// Retry Jira: every created item that wants a Jira sub-task and has no key. Returns the described proposal, or null for an unknown id.
export async function retryJira({ db, jira, id, parentKey }) {
  const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id);
  if (!row) return null;
  if (row.status !== 'created') throw new SubtaskRefused(`nothing to retry: this proposal is ${row.status}`, 409);
  if (retrying.has(id)) throw new SubtaskRefused('Jira is already being tried for this proposal', 409);
  retrying.add(id);
  try {
    const todo = parseItems(row).map((it, i) => (it.jira && it.ticket_id && !it.jira_key ? i : -1)).filter((i) => i >= 0);
    checkParentKey(get(db, 'SELECT jira_key FROM tickets WHERE id = ?', row.ticket_id) || {}, parentKey, todo.length > 0);
    await pushToJira({ db, jira, proposalId: id, indexes: todo, parentKey });
  } finally { retrying.delete(id); }
  return describeProposal(db, jira, get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', id));
}

// One subtask typed in by hand. It is recorded as a one-item proposal that is already created, so Retry Jira treats it like the others.
// Returns { ticket_id, proposal_id, jira_key, jira_error }, or null for an unknown parent.
export async function addSubtask({ db, jira, ticketId, fields }) {
  const parent = get(db, 'SELECT * FROM tickets WHERE id = ?', ticketId);
  if (!parent) return null;
  if (parent.parent_id != null) throw new SubtaskRefused('a subtask cannot have subtasks', 400);
  const f = fields && typeof fields === 'object' ? fields : {};
  const [c] = checkEntries(db, [], [{ title: f.title, body: f.body, agent_id: f.agent_id, jira: f.jira !== false }]);
  checkParentKey(parent, f.parent_key, c.jira);
  const tick = c.jira && !!parent.jira_key;
  let sub; let proposalId;
  db.exec('BEGIN');
  try {
    sub = createSubtaskTicket(db, parent, c);
    const one = [{ title: c.title, body: c.body, agent_id: c.agent_id, reason: '', jira: tick, ticket_id: sub, jira_key: '', jira_error: '' }];
    proposalId = Number(run(db, "INSERT INTO subtask_proposals (ticket_id, status, items, decided_at) VALUES (?, 'created', ?, ?)", parent.id, JSON.stringify(one), sqlNow()).lastInsertRowid);
    addEvent(db, parent.id, 'subtasks', `subtask #${sub} added by hand`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (tick) {
    retrying.add(proposalId);
    try { await pushToJira({ db, jira, proposalId, indexes: [0], parentKey: f.parent_key }); } finally { retrying.delete(proposalId); }
  }
  const made = parseItems(get(db, 'SELECT items FROM subtask_proposals WHERE id = ?', proposalId))[0];
  return { ticket_id: sub, proposal_id: proposalId, jira_key: made.jira_key, jira_error: made.jira_error };
}

// When every subtask of a parent is Done, the parent gets one notice and one event ("all 3 subtasks done: #4, #5, #6"). The event text
// names the set, so the same set never notifies twice and a subtask added later can. The parent's own status is never changed.
export function checkSubtasksDone(db, runner, parentId) {
  const kids = all(db, 'SELECT id, status FROM tickets WHERE parent_id = ? ORDER BY id', parentId);
  if (!kids.length || kids.some((k) => k.status !== 'done')) return false;
  const parent = get(db, 'SELECT title FROM tickets WHERE id = ?', parentId);
  if (!parent) return false;
  const detail = `all ${kids.length} subtasks done: ${kids.map((k) => `#${k.id}`).join(', ')}`;
  if (get(db, "SELECT 1 FROM ticket_events WHERE ticket_id = ? AND kind = 'subtasks' AND detail = ?", parentId, detail)) return false;
  addEvent(db, parentId, 'subtasks', detail);
  const body = kids.length === 1 ? `The subtask of ${parent.title} is done` : `All ${kids.length} subtasks of ${parent.title} are done`;
  try { runner.notify?.({ title: 'Subtasks done', body, ticket_id: parentId }); } catch (e) { console.error('subtasks notify failed', e); }
  return true;
}

const round4 = (n) => Math.round((Number(n) || 0) * 10000) / 10000;

// What the drawer needs about a ticket's subtasks: one summary row each (with the Jira failure for its item, if any), the sum of their run
// costs, the ticket's own run cost, and whether Jira can be written now (for the Add subtask tick).
export function subtaskPayload(db, runner, queue, jira, ticketId) {
  const failed = new Map(); // subtask ticket id -> { proposal_id, error }
  for (const p of all(db, "SELECT * FROM subtask_proposals WHERE ticket_id = ? AND status = 'created'", ticketId)) {
    for (const it of parseItems(p)) if (it.jira && it.ticket_id && !it.jira_key) failed.set(it.ticket_id, { proposal_id: p.id, error: it.jira_error || 'not created in Jira yet' });
  }
  const subtasks = all(db, `SELECT t.id, t.title, t.status, t.agent_id, t.jira_key, t.update_text, t.update_at, a.name AS agent_name, a.emoji AS agent_emoji,
      (SELECT COALESCE(SUM(r.cost_usd), 0) FROM runs r WHERE r.ticket_id = t.id) AS cost_usd
    FROM tickets t LEFT JOIN agents a ON a.id = t.agent_id WHERE t.parent_id = ? ORDER BY t.id`, ticketId).map((s) => ({
    ...s, agent_name: s.agent_name || '', agent_emoji: s.agent_emoji || '', update_text: String(s.update_text || '').slice(0, 300), cost_usd: round4(s.cost_usd),
    running_run_id: runner.activeRunId(s.id), queued: queue.isQueued(s.id),
    jira_error: failed.get(s.id)?.error || '', jira_proposal_id: failed.get(s.id)?.proposal_id ?? null,
  }));
  return {
    subtasks,
    subtask_cost: round4(subtasks.reduce((n, s) => n + s.cost_usd, 0)),
    own_cost: round4(get(db, 'SELECT COALESCE(SUM(cost_usd), 0) c FROM runs WHERE ticket_id = ?', ticketId).c),
    jira_write: jira ? jira.writeStatus() : { ok: false, reason: 'Jira is not available on this server.' },
  };
}

// parent id -> { total, done, running, queued }, for the board rows. Parents only: a ticket with no subtasks has no entry.
export function subtaskCounts(db, runner, queue) {
  const out = new Map();
  for (const r of all(db, "SELECT parent_id p, COUNT(*) total, SUM(status = 'done') done FROM tickets WHERE parent_id IS NOT NULL GROUP BY parent_id")) out.set(r.p, { total: r.total, done: r.done, running: 0, queued: 0 });
  const parentOf = (id) => get(db, 'SELECT parent_id FROM tickets WHERE id = ?', id)?.parent_id;
  for (const { ticket_id } of runner.activeRoots()) { const c = out.get(parentOf(ticket_id)); if (c) c.running++; }
  for (const id of queue.ids()) { const c = out.get(parentOf(id)); if (c) c.queued++; }
  return out;
}
