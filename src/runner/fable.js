// Fable on request: an agent asks, Chris decides, the board resumes the session. Everything here is plain SQL and no model.
import { all, get, run, addEvent, sqlNow } from '../db.js';
import { getSetting } from '../settings.js';
import { listPrice } from '../usage/pricing.js';
import { RunRefused } from './runner.js';

// status is the HTTP status the API answers with.
export class FableRefused extends Error { constructor(message, status = 400) { super(message); this.status = status; } }

export const pendingRequest = (db, ticketId) => get(db, "SELECT * FROM model_requests WHERE ticket_id = ? AND status = 'pending'", ticketId) ?? null;
export const pendingCounts = (db) => new Map(all(db, "SELECT ticket_id, count(*) n FROM model_requests WHERE status = 'pending' GROUP BY ticket_id").map((r) => [r.ticket_id, r.n]));
export const requestsFor = (db, ticketId) => all(db, 'SELECT * FROM model_requests WHERE ticket_id = ? ORDER BY id DESC', ticketId);

export const REASON = { min: 20, max: 1500 };
export const PARKED = 'Request recorded. End your turn now with an UPDATE saying you are waiting for Chris to approve Fable.';

// The tool's work. Only a root run may ask (a delegated run says so in its reply and its manager decides). The request belongs to the
// root run's ticket and agent. The ticket moves to In Review so it shows as waiting on Chris; nothing polls, and nothing runs until he decides.
export function createFableRequest({ db, runner, callerRunId, reason }) {
  const caller = runner.active.get(callerRunId);
  if (!caller) throw new FableRefused('the calling run has ended');
  if (caller.parentId != null) throw new FableRefused('only the agent running the ticket can ask for Fable. Say in your reply that you think it is needed; your manager decides whether to ask.');
  if (getSetting(db, 'fable_requests') !== '1') throw new FableRefused('Fable requests are switched off in Settings. Carry on with your current model, or say what blocks you.');
  const why = String(reason ?? '').trim();
  if (why.length < REASON.min) throw new FableRefused(`reason is too short (${why.length} characters; at least ${REASON.min}). Say what you tried, why your model will not do, and what Fable would change.`);
  if (why.length > REASON.max) throw new FableRefused(`reason is longer than ${REASON.max} characters`);
  const root = get(db, 'SELECT id, ticket_id, agent_id, model FROM runs WHERE id = ?', caller.rootId);
  if (!root) throw new FableRefused('the root run was not found');
  if (pendingRequest(db, root.ticket_id)) throw new FableRefused('this ticket already has a pending Fable request. End your turn and wait for Chris.');
  const ticket = get(db, 'SELECT title, status FROM tickets WHERE id = ?', root.ticket_id);
  const name = get(db, 'SELECT name FROM agents WHERE id = ?', root.agent_id)?.name || 'An agent';
  const id = Number(run(db, 'INSERT INTO model_requests (ticket_id, run_id, agent_id, reason, from_model) VALUES (?, ?, ?, ?, ?)', root.ticket_id, root.id, root.agent_id, why, root.model).lastInsertRowid);
  if (ticket.status !== 'in_review') {
    // Leaving Done un-archives, as the PATCH route does: a ticket waiting on Chris must never be hidden from the board.
    run(db, "UPDATE tickets SET status = 'in_review', archived_at = '' WHERE id = ?", root.ticket_id);
    addEvent(db, root.ticket_id, 'status', `${ticket.status} -> in_review (Fable request)`);
  }
  addEvent(db, root.ticket_id, 'fable', `fable requested (request #${id}) by ${name}`);
  run(db, "INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, 'system', ?, ?, ?)", root.ticket_id, root.agent_id, root.id, `Fable requested by ${name} (running on ${root.model}). Reason: ${why}`);
  run(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", root.ticket_id);
  try { runner.notify?.({ title: 'Fable request', body: `${ticket.title}: ${name} asks to use Fable`, ticket_id: root.ticket_id }); } catch (e) { console.error('fable notify failed', e); }
  return { id, message: PARKED };
}

export const NOTE_MAX = 500;

// A request as the card shows it: who asked, the cap that would apply to the run (the same chain runner.start uses: ticket, agent, setting),
// whether Chris can decide now (not while a run is active), and both list prices.
export function describeRequest(db, runner, row) {
  const ticket = get(db, 'SELECT * FROM tickets WHERE id = ?', row.ticket_id);
  const agent = row.agent_id ? get(db, 'SELECT id, name, emoji, max_budget_usd FROM agents WHERE id = ?', row.agent_id) : null;
  const cap = ticket ? runner.ownBudget(ticket, agent || {}) : null;
  return {
    ...row,
    ticket_title: ticket?.title || '',
    agent_name: agent?.name || '', agent_emoji: agent?.emoji || '',
    cap_usd: cap != null && cap > 0 ? cap : null,
    can_decide: row.status === 'pending' && !runner.runsOnTicket(row.ticket_id).length,
    prices: { from: listPrice(row.from_model), fable: listPrice(row.model) },
  };
}

// One ticket's history, newest first; with no ticket, the pending requests across the board.
export function listFableRequests(db, runner, { ticketId = null } = {}) {
  const rows = ticketId == null ? all(db, "SELECT * FROM model_requests WHERE status = 'pending' ORDER BY id") : requestsFor(db, ticketId);
  return rows.map((r) => describeRequest(db, runner, r));
}

const approvedText = (reason, note) => ['Chris approved Fable for this run. Reason you gave: ' + reason, note && `Chris adds: ${note}`, 'Carry on.'].filter(Boolean).join('\n');
const deniedText = (note) => `Chris denied the Fable request: ${note || 'no reason given'}. Carry on without it, or stop and say what blocks you.`;

// Chris's answer. Both answers resume the parked session through runner.start, so both wait for the run that asked to finish.
// Approve passes modelOverride for that launch only; the runner checks the approved row itself and spends it. If the start fails
// the request goes back to pending so the click can be repeated. Returns the described row, or null for an unknown id.
export function decideFableRequest({ db, runner, id, decision, note = '' }) {
  if (!['approve', 'deny'].includes(decision)) throw new FableRefused("decision must be 'approve' or 'deny'");
  const row = get(db, 'SELECT * FROM model_requests WHERE id = ?', id);
  if (!row) return null;
  if (row.status !== 'pending') throw new FableRefused(`this request is already ${row.status}`, 409);
  // Done by some other road (the Jira sync moves status directly): there is nothing left to resume.
  if (get(db, 'SELECT status FROM tickets WHERE id = ?', row.ticket_id)?.status === 'done') {
    cancelPendingFable(db, row.ticket_id, 'the ticket is Done');
    throw new FableRefused('the ticket is Done, so the request was cancelled', 409);
  }
  if (runner.runsOnTicket(row.ticket_id).length) throw new FableRefused('the agent is still finishing its turn; try again when its run ends', 409);
  const said = String(note ?? '').trim().slice(0, NOTE_MAX);
  const approve = decision === 'approve';
  run(db, "UPDATE model_requests SET status = ?, note = ?, decided_at = ? WHERE id = ? AND status = 'pending'", approve ? 'approved' : 'denied', said, sqlNow(), id);
  let started;
  try {
    started = runner.start({ ticketId: row.ticket_id, agentId: row.agent_id, text: approve ? approvedText(row.reason, said) : deniedText(said), author: 'system', ...(approve ? { modelOverride: row.model, fableRequestId: id } : {}) });
  } catch (e) {
    run(db, "UPDATE model_requests SET status = 'pending', note = '', decided_at = '', resumed_run_id = NULL WHERE id = ?", id);
    if (e instanceof RunRefused) throw new FableRefused(e.message, /already in progress/.test(e.message) ? 409 : 400);
    throw new FableRefused(`could not start claude: ${e.message}`, 502);
  }
  run(db, 'UPDATE model_requests SET resumed_run_id = ? WHERE id = ?', started.id, id);
  addEvent(db, row.ticket_id, 'fable', `fable request #${id} ${approve ? 'approved' : 'denied'}${said ? `: ${said}` : ''}; run #${started.id}`);
  // The ticket was parked in In Review to wait for Chris; it is the agent's again. Left alone if Chris has moved it since.
  if (get(db, 'SELECT status FROM tickets WHERE id = ?', row.ticket_id)?.status === 'in_review') {
    run(db, "UPDATE tickets SET status = 'in_progress', archived_at = '' WHERE id = ?", row.ticket_id);
    addEvent(db, row.ticket_id, 'status', 'in_review -> in_progress (Fable request decided)');
  }
  return describeRequest(db, runner, get(db, 'SELECT * FROM model_requests WHERE id = ?', id));
}

// Cancels the ticket's pending request, if any, and says so on the ticket. Returns how many it cancelled.
export function cancelPendingFable(db, ticketId, why) {
  const rows = all(db, "SELECT id, agent_id FROM model_requests WHERE ticket_id = ? AND status = 'pending'", ticketId);
  for (const r of rows) {
    run(db, "UPDATE model_requests SET status = 'cancelled', note = ?, decided_at = ? WHERE id = ?", why, sqlNow(), r.id);
    run(db, "INSERT INTO comments (ticket_id, author, agent_id, body) VALUES (?, 'system', ?, ?)", ticketId, r.agent_id, `Fable request cancelled: ${why}.`);
    addEvent(db, ticketId, 'fable', `fable request #${r.id} cancelled: ${why}`);
  }
  return rows.length;
}
