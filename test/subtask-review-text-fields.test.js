// test/subtask-review-text-fields.test.js: review fix 3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { createProposal } from '../src/subtasks.js';
import { testApp } from './helpers.js';
import { mkParent, item, propose, create } from './subtask-helpers.js';

const subs = (db, parentId) => all(db, 'SELECT * FROM tickets WHERE parent_id = ? ORDER BY id', parentId);
const status = (re, s) => (x) => x.status === s && re.test(x.message);

test('3. a title, body or reason that is not text is refused, in Create and in hand-add', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, {});
  const pid = propose(db, parent.id, [item('First')]);
  await assert.rejects(create(api, pid, [{ index: 0, title: { a: 1 } }]), status(/title must be text/, 400));
  await assert.rejects(create(api, pid, [{ index: 0, title: ['abc'] }]), status(/title must be text/, 400));
  await assert.rejects(create(api, pid, [{ title: 'Hand title', body: { x: 1 } }]), status(/body must be text/, 400));
  await assert.rejects(api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: 12345 }), status(/title must be text/, 400));
  await assert.rejects(api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: 'Fine title', body: 5 }), status(/body must be text/, 400));
  assert.equal(subs(db, parent.id).length, 0);
  assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'pending');
  assert.equal(get(db, 'SELECT count(*) n FROM tickets WHERE title LIKE ?', '%object%').n, 0);
});


test('3. an agent proposal whose body or reason is not text is refused too', () => {
  const db = openDb(':memory:');
  run(db, "INSERT INTO agents (name) VALUES ('Boss')");
  run(db, "INSERT INTO tickets (title, agent_id, status) VALUES ('Big', 1, 'in_progress')");
  run(db, "INSERT INTO runs (ticket_id, agent_id, session_id, model, status, prompt, cwd) VALUES (1, 1, 's', 'sonnet', 'running', 'p', '/tmp')");
  run(db, 'UPDATE runs SET root_run_id = 1 WHERE id = 1');
  const runner = { active: new Map([[1, { rootId: 1, parentId: null, ticketId: 1 }]]) };
  const go = (over) => createProposal({ db, runner, callerRunId: 1, items: [{ title: 'Real title', body: 'b', reason: 'r', ...over }] });
  assert.throws(() => go({ body: { x: 1 } }), /item 1: body must be text/);
  assert.throws(() => go({ reason: ['r'] }), /item 1: reason must be text/);
  assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 0);
});
