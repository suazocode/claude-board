// test/subtask-cancel.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get } from '../src/db.js';
import { cancelPendingProposal, createSubtaskTicket } from '../src/subtasks.js';
import { testApp, ended } from './helpers.js';
import { mkParent, item, propose } from './subtask-helpers.js';

const state = (db, id) => get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', id).status;
const sub = (db, parentId, title) => createSubtaskTicket(db, get(db, 'SELECT * FROM tickets WHERE id = ?', parentId), { title });
const done = (api, id) => api('PATCH', `/api/tickets/${id}`, {}, { status: 'done' });

test('moving the ticket to Done cancels its pending proposal, with an event and a comment; other moves leave it pending', async () => {
  const { api, db } = testApp();
  const t = await mkParent(api, db, { status: 'in_review' });
  const pid = propose(db, t.id, [item('One job')]);
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'in_progress' });
  await api('PATCH', `/api/tickets/${t.id}`, {}, { title: 'Renamed' });
  assert.equal(state(db, pid), 'pending');
  await done(api, t.id);
  assert.equal(state(db, pid), 'cancelled');
  assert.match(get(db, 'SELECT decided_at FROM subtask_proposals WHERE id = ?', pid).decided_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.ok(all(db, "SELECT detail FROM ticket_events WHERE kind = 'subtasks'").some((e) => e.detail === `subtask proposal #${pid} cancelled: the ticket was moved to Done`));
  assert.ok(all(db, "SELECT body FROM comments WHERE author = 'system'").some((c) => c.body === 'Subtask proposal cancelled: the ticket was moved to Done.'));
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'done', title: 'Again' });
  assert.equal(all(db, "SELECT id FROM ticket_events WHERE kind = 'subtasks'").length, 1, 'done to done cancels nothing and writes nothing');
  assert.deepEqual(await api('GET', '/api/subtask-proposals', {}, {}), [], 'a cancelled proposal is not pending any more');
});

test('cancelPendingProposal returns how many it cancelled and ignores decided rows', async () => {
  const { api, db } = testApp();
  const t = await mkParent(api, db, {});
  assert.equal(cancelPendingProposal(db, t.id, 'no longer needed'), 0);
  const pid = propose(db, t.id, [item('One job')]);
  db.prepare("UPDATE subtask_proposals SET status = 'dismissed' WHERE id = ?").run(pid);
  assert.equal(cancelPendingProposal(db, t.id, 'no longer needed'), 0);
  const again = propose(db, t.id, [item('Another job')]);
  assert.equal(cancelPendingProposal(db, t.id, 'no longer needed'), 1);
  assert.equal(state(db, again), 'cancelled');
});

test('deleting the parent removes its proposals and keeps its subtasks as ordinary tickets', async () => {
  const { api, db } = testApp();
  const t = await mkParent(api, db, {});
  propose(db, t.id, [item('One job')]);
  const child = sub(db, t.id, 'Kept child');
  await api('DELETE', `/api/tickets/${t.id}`, {}, {});
  assert.equal(get(db, 'SELECT count(*) n FROM subtask_proposals').n, 0);
  assert.deepEqual({ ...get(db, 'SELECT title, parent_id FROM tickets WHERE id = ?', child) }, { title: 'Kept child', parent_id: null });
  assert.deepEqual(await api('GET', '/api/subtask-proposals', { ticket_id: String(t.id) }, {}), []);
});

test('Stop does not cancel a pending proposal: it stays pending after the run has ended', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await mkParent(api, db, {});
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const pid = propose(db, t.id, [item('One job')]);
    const stopped = ended(runner, r.id);
    assert.equal((await api('POST', `/api/runs/${r.id}/stop`, {}, {})).stopped, true);
    await stopped;
    assert.equal(get(db, 'SELECT status FROM runs WHERE id = ?', r.id).status, 'stopped');
    assert.equal(state(db, pid), 'pending');
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('the last subtask reaching Done sends one notice; a partial finish, a repeat and a move that is not to Done send none; a new subtask makes a new notice possible', async () => {
  const { api, db, runner } = testApp();
  const notes = [];
  runner.notify = (n) => notes.push(n);
  const t = await mkParent(api, db, {});
  const a = sub(db, t.id, 'Sub A'); const b = sub(db, t.id, 'Sub B');
  await done(api, a);
  await api('PATCH', `/api/tickets/${b}`, {}, { status: 'in_progress' });
  assert.deepEqual(notes, []);
  await done(api, b);
  assert.deepEqual(notes, [{ title: 'Subtasks done', body: 'All 2 subtasks of Parent are done', ticket_id: t.id }]);
  assert.ok(all(db, "SELECT detail FROM ticket_events WHERE ticket_id = ? AND kind = 'subtasks'", t.id).some((e) => e.detail === `all 2 subtasks done: #${a}, #${b}`));
  assert.equal(get(db, 'SELECT status FROM tickets WHERE id = ?', t.id).status, 'in_progress', 'the parent status is never changed for it');
  await api('PATCH', `/api/tickets/${b}`, {}, { status: 'backlog' });
  await done(api, b);
  assert.equal(notes.length, 1, 'the same set does not notify twice');
  const c = sub(db, t.id, 'Sub C');
  await done(api, c);
  assert.equal(notes.length, 2);
  assert.equal(notes[1].body, 'All 3 subtasks of Parent are done');
  const solo = await mkParent(api, db, { title: 'Solo' });
  await done(api, sub(db, solo.id, 'Only one'));
  assert.equal(notes[2].body, 'The subtask of Solo is done');
  const plain = await mkParent(api, db, { title: 'No children' });
  await done(api, plain.id);
  assert.equal(notes.length, 3, 'a ticket with no parent notifies nobody');
});
