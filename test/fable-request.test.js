// test/fable-request.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { getSetting, setSetting } from '../src/settings.js';
import { createFableRequest, FableRefused, PARKED } from '../src/runner/fable.js';
import { buildArgs } from '../src/runner/args.js';
import { FABLE_TOOL } from '../src/runner/mcp-config.js';

const REASON = 'Sonnet keeps dropping the late rows in this join and I need a stronger model to check the fan-out.';

// Run 1 is the root run of ticket 1; run 2 is its delegated child. The fake runner is only what createFableRequest reads.
function setup() {
  const db = openDb(':memory:');
  run(db, "INSERT INTO agents (name) VALUES ('Task Orchestrator')");
  run(db, "INSERT INTO agents (name) VALUES ('QA')");
  run(db, "INSERT INTO tickets (title, agent_id, status) VALUES ('Hard problem', 1, 'in_progress')");
  run(db, "INSERT INTO runs (ticket_id, agent_id, session_id, model, status, prompt, cwd) VALUES (1, 1, 's', 'sonnet', 'running', 'p', '/tmp')");
  run(db, 'UPDATE runs SET root_run_id = 1 WHERE id = 1');
  run(db, "INSERT INTO runs (ticket_id, agent_id, parent_run_id, root_run_id, depth, session_id, model, status, prompt, cwd) VALUES (1, 2, 1, 1, 1, 's2', 'haiku', 'running', 'p', '/tmp')");
  const notes = [];
  const runner = { active: new Map([[1, { rootId: 1, parentId: null, ticketId: 1 }], [2, { rootId: 1, parentId: 1, ticketId: 1 }]]), notify: (n) => notes.push(n) };
  return { db, runner, notes };
}

test('a root run records a pending request, parks the ticket in In Review, writes a comment and an event, and notifies', () => {
  const { db, runner, notes } = setup();
  const r = createFableRequest({ db, runner, callerRunId: 1, reason: `  ${REASON}  ` });
  assert.equal(r.id, 1);
  assert.equal(r.message, PARKED);
  assert.equal(PARKED, 'Request recorded. End your turn now with an UPDATE saying you are waiting for Chris to approve Fable.');
  const row = get(db, 'SELECT * FROM model_requests WHERE id = 1');
  assert.deepEqual({ ticket_id: row.ticket_id, run_id: row.run_id, agent_id: row.agent_id, model: row.model, status: row.status, from_model: row.from_model, reason: row.reason, note: row.note, resumed_run_id: row.resumed_run_id },
    { ticket_id: 1, run_id: 1, agent_id: 1, model: 'fable', status: 'pending', from_model: 'sonnet', reason: REASON, note: '', resumed_run_id: null });
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_review');
  assert.deepEqual(all(db, 'SELECT kind, detail FROM ticket_events ORDER BY id').map((e) => [e.kind, e.detail]),
    [['status', 'in_progress -> in_review (Fable request)'], ['fable', 'fable requested (request #1) by Task Orchestrator']]);
  assert.equal(get(db, "SELECT body FROM comments WHERE author = 'system'").body, `Fable requested by Task Orchestrator (running on sonnet). Reason: ${REASON}`);
  assert.deepEqual(notes, [{ title: 'Fable request', body: 'Hard problem: Task Orchestrator asks to use Fable', ticket_id: 1 }]);
});

test('refused: a delegated run, a finished run, switched off, a short or long reason, and a second request while one is pending', () => {
  const { db, runner } = setup();
  const refuse = (args, re) => assert.throws(() => createFableRequest({ db, runner, callerRunId: 1, reason: REASON, ...args }), (e) => e instanceof FableRefused && e.status === 400 && re.test(e.message));
  refuse({ callerRunId: 2 }, /only the agent running the ticket/);
  refuse({ callerRunId: 9 }, /calling run has ended/);
  refuse({ reason: 'too short' }, /too short.*at least 20/);
  refuse({ reason: 'x'.repeat(19) }, /too short/);
  refuse({ reason: ' '.repeat(40) }, /too short/);
  refuse({ reason: undefined }, /too short/);
  refuse({ reason: 'y'.repeat(1501) }, /longer than 1500/);
  setSetting(db, 'fable_requests', '0');
  refuse({}, /switched off in Settings/);
  assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 0);
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_progress', 'a refusal moves nothing');
  setSetting(db, 'fable_requests', '1');
  createFableRequest({ db, runner, callerRunId: 1, reason: 'a'.repeat(20) }); // exactly 20 is enough
  refuse({}, /already has a pending Fable request/);
  run(db, "UPDATE model_requests SET status = 'denied'");
  createFableRequest({ db, runner, callerRunId: 1, reason: 'b'.repeat(1500) }); // 1,500 is allowed, and a decided request no longer blocks
  assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 2);
});

test('the setting defaults to on', () => {
  assert.equal(getSetting(openDb(':memory:'), 'fable_requests'), '1');
});

test('buildArgs allows the tool only when asked, after wait_for and link, and only with a board config', () => {
  const base = { model: 'sonnet', systemPrompt: '', tools: ['Read'], budgetUsd: null, permissionMode: '', sessionId: '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab', resume: false };
  assert.equal(FABLE_TOOL, 'mcp__board__request_fable');
  const on = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json', fable: true });
  assert.deepEqual(on.slice(on.indexOf('--allowedTools') + 1), ['Read', 'mcp__board__wait_for', 'mcp__board__link', 'mcp__board__request_fable']);
  const off = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json' });
  assert.equal(off.includes(FABLE_TOOL), false);
  assert.equal(buildArgs({ ...base, fable: true }).includes(FABLE_TOOL), false);
});

test('asking on a Done and archived ticket un-archives it: a ticket waiting on Chris is never hidden from the board', () => {
  const { db, runner } = setup();
  run(db, "UPDATE tickets SET status = 'done', archived_at = '2026-11-20 10:00:00' WHERE id = 1");
  createFableRequest({ db, runner, callerRunId: 1, reason: REASON });
  const t = get(db, 'SELECT status, archived_at FROM tickets WHERE id = 1');
  assert.deepEqual([t.status, t.archived_at], ['in_review', '']);
});
