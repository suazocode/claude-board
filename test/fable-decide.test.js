// test/fable-decide.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { RunRefused } from '../src/runner/runner.js';
import { decideFableRequest, listFableRequests, FableRefused } from '../src/runner/fable.js';
import { listPrice } from '../src/usage/pricing.js';

const REASON = 'Sonnet keeps missing the fan-out in the join';

// Ticket 1 is parked in In Review with request 1 pending; the agent has a $3 cap. The fake runner records what start was given.
function setup() {
  const db = openDb(':memory:');
  run(db, "INSERT INTO agents (name, emoji, max_budget_usd) VALUES ('Task Orchestrator', 'T', 3)");
  run(db, "INSERT INTO tickets (title, agent_id, status) VALUES ('Hard problem', 1, 'in_review')");
  const id = Number(run(db, 'INSERT INTO model_requests (ticket_id, run_id, agent_id, reason, from_model) VALUES (1, 1, 1, ?, ?)', REASON, 'sonnet').lastInsertRowid);
  const runner = {
    started: [], running: new Set(), failWith: null,
    runsOnTicket(t) { return this.running.has(t) ? [9] : []; },
    ownBudget: (t, a) => t.budget_usd ?? a.max_budget_usd ?? null,
    start(o) { if (this.failWith) throw this.failWith; this.started.push(o); return { id: 100 + this.started.length }; },
  };
  return { db, runner, id };
}
const decide = (ctx, decision, note) => decideFableRequest({ db: ctx.db, runner: ctx.runner, id: ctx.id, decision, note });
const refused = (fn, status, re) => assert.throws(fn, (e) => e instanceof FableRefused && e.status === status && re.test(e.message));

test('list prices by alias: Fable is four times Sonnet, and unknown names are not priced', () => {
  assert.deepEqual(listPrice('fable'), { model: 'fable', input: 8, output: 40 });
  assert.deepEqual(listPrice('sonnet'), { model: 'sonnet', input: 2, output: 10 });
  assert.equal(listPrice('opus').output, 20);
  assert.equal(listPrice('haiku').input, 0.1);
  assert.equal(listPrice('gpt-5'), null);
  assert.equal(listPrice('fable').output / listPrice('sonnet').output, 4);
});

test('a request is described with the agent, the cap that applies, whether Chris can decide now, and both list prices', () => {
  const ctx = setup();
  const [r] = listFableRequests(ctx.db, ctx.runner, { ticketId: 1 });
  assert.deepEqual([r.agent_name, r.agent_emoji, r.ticket_title, r.cap_usd, r.can_decide, r.status], ['Task Orchestrator', 'T', 'Hard problem', 3, true, 'pending']);
  assert.deepEqual(r.prices, { from: { model: 'sonnet', input: 2, output: 10 }, fable: { model: 'fable', input: 8, output: 40 } });
  run(ctx.db, 'UPDATE tickets SET budget_usd = 0 WHERE id = 1');
  assert.equal(listFableRequests(ctx.db, ctx.runner, { ticketId: 1 })[0].cap_usd, null, 'a 0 cap means no cap');
  run(ctx.db, 'UPDATE tickets SET budget_usd = 1.5 WHERE id = 1');
  assert.equal(listFableRequests(ctx.db, ctx.runner, { ticketId: 1 })[0].cap_usd, 1.5, 'the ticket cap comes first');
  ctx.runner.running.add(1);
  assert.equal(listFableRequests(ctx.db, ctx.runner, { ticketId: 1 })[0].can_decide, false);
  assert.deepEqual(listFableRequests(ctx.db, ctx.runner).map((x) => x.id), [ctx.id], 'with no ticket, the pending ones across tickets');
});

test('approve resumes the same agent on fable with the reason, marks the request, moves In Review back to In progress, and records it', () => {
  const ctx = setup();
  const out = decide(ctx, 'approve', '  go on  ');
  const o = ctx.runner.started[0];
  assert.deepEqual([o.ticketId, o.agentId, o.author, o.modelOverride, o.fableRequestId], [1, 1, 'system', 'fable', ctx.id]);
  assert.equal(o.text, `Chris approved Fable for this run. Reason you gave: ${REASON}\nChris adds: go on\nCarry on.`);
  const row = get(ctx.db, 'SELECT * FROM model_requests WHERE id = ?', ctx.id);
  assert.deepEqual([row.status, row.note, row.resumed_run_id], ['approved', 'go on', 101]);
  assert.match(row.decided_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual([out.status, out.resumed_run_id, out.can_decide], ['approved', 101, false]);
  assert.equal(get(ctx.db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_progress');
  assert.deepEqual(all(ctx.db, 'SELECT kind, detail FROM ticket_events ORDER BY id').map((e) => [e.kind, e.detail]),
    [['fable', `fable request #${ctx.id} approved: go on; run #101`], ['status', 'in_review -> in_progress (Fable request decided)']]);
  const bare = setup();
  decide(bare, 'approve');
  assert.equal(bare.runner.started[0].text, `Chris approved Fable for this run. Reason you gave: ${REASON}\nCarry on.`);
});

test('deny resumes on the normal model (no override) with the note, and the ticket is back with the agent', () => {
  const ctx = setup();
  decide(ctx, 'deny', 'not worth the money');
  const o = ctx.runner.started[0];
  assert.equal('modelOverride' in o || 'fableRequestId' in o, false);
  assert.equal(o.text, 'Chris denied the Fable request: not worth the money. Carry on without it, or stop and say what blocks you.');
  const row = get(ctx.db, 'SELECT status, note, resumed_run_id FROM model_requests WHERE id = ?', ctx.id);
  assert.deepEqual({ ...row }, { status: 'denied', note: 'not worth the money', resumed_run_id: 101 });
  const bare = setup();
  decide(bare, 'deny');
  assert.equal(bare.runner.started[0].text, 'Chris denied the Fable request: no reason given. Carry on without it, or stop and say what blocks you.');
});

test('refusals: a run still active (either decision), an already decided request, a bad decision, an unknown id; nothing starts', () => {
  const ctx = setup();
  ctx.runner.running.add(1);
  for (const d of ['approve', 'deny']) refused(() => decide(ctx, d), 409, /still finishing its turn/);
  ctx.runner.running.clear();
  refused(() => decide(ctx, 'maybe'), 400, /'approve' or 'deny'/);
  assert.equal(decideFableRequest({ db: ctx.db, runner: ctx.runner, id: 999, decision: 'approve' }), null);
  assert.equal(ctx.runner.started.length, 0);
  assert.equal(get(ctx.db, 'SELECT status FROM model_requests WHERE id = ?', ctx.id).status, 'pending');
  decide(ctx, 'deny');
  refused(() => decide(ctx, 'approve'), 409, /already denied/);
  assert.equal(ctx.runner.started.length, 1);
});

test('a note is cut to 500 characters; a ticket Chris already moved on stays where he put it', () => {
  const ctx = setup();
  run(ctx.db, "UPDATE tickets SET status = 'backlog' WHERE id = 1");
  decide(ctx, 'approve', 'n'.repeat(900));
  assert.equal(get(ctx.db, 'SELECT note FROM model_requests WHERE id = ?', ctx.id).note.length, 500);
  assert.equal(get(ctx.db, 'SELECT status FROM tickets WHERE id = 1').status, 'backlog');
  assert.equal(all(ctx.db, "SELECT id FROM ticket_events WHERE kind = 'status'").length, 0);
});

test('a start that fails puts the request back to pending, with the right status for each kind of failure, and it can be decided again', () => {
  const ctx = setup();
  ctx.runner.failWith = new RunRefused('claude binary not set or missing: open Settings');
  refused(() => decide(ctx, 'approve', 'try'), 400, /claude binary not set/);
  assert.deepEqual({ ...get(ctx.db, 'SELECT status, note, decided_at, resumed_run_id FROM model_requests WHERE id = ?', ctx.id) }, { status: 'pending', note: '', decided_at: '', resumed_run_id: null });
  ctx.runner.failWith = new RunRefused('a run is already in progress for this ticket');
  refused(() => decide(ctx, 'deny'), 409, /already in progress/);
  ctx.runner.failWith = new Error('spawn ENOENT');
  refused(() => decide(ctx, 'deny'), 502, /could not start claude: spawn ENOENT/);
  assert.equal(get(ctx.db, 'SELECT status FROM model_requests WHERE id = ?', ctx.id).status, 'pending');
  assert.equal(get(ctx.db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_review', 'a failed start moves nothing');
  ctx.runner.failWith = null;
  assert.equal(decide(ctx, 'approve').status, 'approved');
});

test('deciding leaves the ticket un-archived when it moves back to In progress', () => {
  const ctx = setup();
  run(ctx.db, "UPDATE tickets SET archived_at = '2026-11-20 10:00:00' WHERE id = 1");
  decide(ctx, 'deny');
  const t = get(ctx.db, 'SELECT status, archived_at FROM tickets WHERE id = 1');
  assert.deepEqual([t.status, t.archived_at], ['in_progress', '']);
});
