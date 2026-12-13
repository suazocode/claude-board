// test/subtask-propose.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { getSetting, setSetting } from '../src/settings.js';
import { createProposal, SubtaskRefused, PARKED, parseItems, LIMITS } from '../src/subtasks.js';
import { buildArgs } from '../src/runner/args.js';
import { SUBTASKS_TOOL } from '../src/runner/mcp-config.js';

const ITEMS = [
  { title: 'Write the loader', body: 'Load the file into staging.\n\nDone when the row count matches.', agent: 'qa', reason: 'It does not depend on the mart.' },
  { title: 'Add the mart model', body: 'Build it on top of the loader.', agent: '', reason: 'Can be written while the loader is built.' },
];

// Run 1 is the root run of ticket 1; run 2 is its delegated child. Ticket 2 is spare. The fake runner is only what createProposal reads.
function setup() {
  const db = openDb(':memory:');
  run(db, "INSERT INTO agents (name) VALUES ('Task Orchestrator')");
  run(db, "INSERT INTO agents (name) VALUES ('QA')");
  run(db, "INSERT INTO tickets (title, agent_id, status) VALUES ('Big job', 1, 'in_progress')");
  run(db, "INSERT INTO tickets (title) VALUES ('Other')");
  run(db, "INSERT INTO runs (ticket_id, agent_id, session_id, model, status, prompt, cwd) VALUES (1, 1, 's', 'sonnet', 'running', 'p', '/tmp')");
  run(db, 'UPDATE runs SET root_run_id = 1 WHERE id = 1');
  run(db, "INSERT INTO runs (ticket_id, agent_id, parent_run_id, root_run_id, depth, session_id, model, status, prompt, cwd) VALUES (1, 2, 1, 1, 1, 's2', 'haiku', 'running', 'p', '/tmp')");
  const notes = [];
  const runner = { active: new Map([[1, { rootId: 1, parentId: null, ticketId: 1 }], [2, { rootId: 1, parentId: 1, ticketId: 1 }]]), notify: (n) => notes.push(n) };
  return { db, runner, notes };
}

test('a root run records a pending proposal, parks the ticket in In Review, writes a comment and events, and notifies', () => {
  const { db, runner, notes } = setup();
  const r = createProposal({ db, runner, callerRunId: 1, items: ITEMS });
  assert.deepEqual(r, { id: 1, message: PARKED });
  assert.equal(PARKED, 'Proposal recorded. End your turn with an UPDATE saying you are waiting for Chris to approve the split.');
  const row = get(db, 'SELECT * FROM subtask_proposals WHERE id = 1');
  assert.deepEqual([row.ticket_id, row.run_id, row.agent_id, row.status, row.decided_at], [1, 1, 1, 'pending', '']);
  assert.deepEqual(parseItems(row), [
    { title: 'Write the loader', body: 'Load the file into staging.\n\nDone when the row count matches.', agent_id: 2, reason: 'It does not depend on the mart.', jira: true },
    { title: 'Add the mart model', body: 'Build it on top of the loader.', agent_id: null, reason: 'Can be written while the loader is built.', jira: true },
  ]);
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_review');
  assert.deepEqual(all(db, 'SELECT kind, detail FROM ticket_events ORDER BY id').map((e) => [e.kind, e.detail]),
    [['status', 'in_progress -> in_review (subtask proposal)'], ['subtasks', 'subtask proposal #1 by Task Orchestrator (2 items)']]);
  assert.equal(get(db, "SELECT body FROM comments WHERE author = 'system'").body, 'Subtasks proposed by Task Orchestrator (2):\n1. Write the loader\n2. Add the mart model');
  assert.deepEqual(notes, [{ title: 'Subtask proposal', body: 'Big job: Task Orchestrator proposes 2 subtasks', ticket_id: 1 }]);
});

test('refused with a plain message: a delegated run, a finished run, switched off, a subtask ticket, and every bad item', () => {
  const { db, runner } = setup();
  const refuse = (args, re) => assert.throws(() => createProposal({ db, runner, callerRunId: 1, items: ITEMS, ...args }), (e) => e instanceof SubtaskRefused && e.status === 400 && re.test(e.message));
  const one = (over) => [{ ...ITEMS[0], ...over }];
  refuse({ callerRunId: 2 }, /only the agent running the ticket/);
  refuse({ callerRunId: 9 }, /calling run has ended/);
  for (const items of [undefined, [], 'x', Array.from({ length: 9 }, () => ITEMS[0])]) refuse({ items }, /items must be a list of 1 to 8/);
  refuse({ items: ['x'] }, /item 1 must be an object/);
  refuse({ items: one({ title: 'ab' }) }, /item 1: title must be 3 to 140 characters \(it is 2\)/);
  refuse({ items: one({ title: 'x'.repeat(141) }) }, /title must be 3 to 140/);
  refuse({ items: one({ title: undefined }) }, /title is required/);
  refuse({ items: one({ body: 'b'.repeat(4001) }) }, /body is longer than 4000/);
  refuse({ items: one({ reason: ' ' }) }, /reason is required/);
  refuse({ items: one({ reason: 'r'.repeat(401) }) }, /reason is longer than 400/);
  refuse({ items: one({ agent: 'Nobody' }) }, /no agent named "Nobody" \(agents on the board: QA, Task Orchestrator\)/);
  setSetting(db, 'subtask_proposals', '0');
  refuse({}, /switched off in Settings/);
  setSetting(db, 'subtask_proposals', '1');
  run(db, 'UPDATE tickets SET parent_id = 2 WHERE id = 1');
  refuse({}, /already a subtask/);
  run(db, 'UPDATE tickets SET parent_id = NULL WHERE id = 1');
  assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 0);
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = 1').status, 'in_progress', 'a refusal moves nothing');
});

test('limits are inclusive, one proposal can be pending per ticket, and a decided one no longer blocks', () => {
  const { db, runner } = setup();
  const edge = { title: 'abc', body: 'b'.repeat(LIMITS.body), agent: 'QA', reason: 'r'.repeat(LIMITS.reason) };
  const eight = Array.from({ length: 8 }, (_, i) => ({ ...edge, title: i === 7 ? 'x'.repeat(140) : `job ${i}` }));
  createProposal({ db, runner, callerRunId: 1, items: eight });
  assert.equal(parseItems(get(db, 'SELECT * FROM subtask_proposals WHERE id = 1')).length, 8);
  assert.throws(() => createProposal({ db, runner, callerRunId: 1, items: ITEMS }), (e) => e instanceof SubtaskRefused && /already has a pending subtask proposal/.test(e.message));
  run(db, "UPDATE subtask_proposals SET status = 'dismissed'");
  createProposal({ db, runner, callerRunId: 1, items: ITEMS });
  assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 2);
});

test('the setting defaults to on', () => {
  assert.equal(getSetting(openDb(':memory:'), 'subtask_proposals'), '1');
});

test('buildArgs allows the tool only when asked, after request_fable, and only with a board config', () => {
  const base = { model: 'sonnet', systemPrompt: '', tools: ['Read'], budgetUsd: null, permissionMode: '', sessionId: '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab', resume: false };
  assert.equal(SUBTASKS_TOOL, 'mcp__board__propose_subtasks');
  const on = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json', fable: true, subtasks: true });
  assert.deepEqual(on.slice(on.indexOf('--allowedTools') + 1), ['Read', 'mcp__board__wait_for', 'mcp__board__link', 'mcp__board__request_fable', 'mcp__board__propose_subtasks']);
  assert.equal(buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json' }).includes(SUBTASKS_TOOL), false);
  assert.equal(buildArgs({ ...base, subtasks: true }).includes(SUBTASKS_TOOL), false);
});
