// test/fable-cancel.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get, run } from '../src/db.js';
import { cancelPendingFable } from '../src/runner/fable.js';
import { testApp, ended } from './helpers.js';

const agentOf = (db) => get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
const mk = (api, db, extra = {}) => api('POST', '/api/tickets', {}, { title: 'Parked', area: 'work', agent_id: agentOf(db), status: 'in_review', ...extra });
const ask = (db, ticketId) => Number(run(db, "INSERT INTO model_requests (ticket_id, agent_id, reason) VALUES (?, ?, 'a reason that is long enough')", ticketId, agentOf(db)).lastInsertRowid);
const state = (db, id) => get(db, 'SELECT status, note, decided_at FROM model_requests WHERE id = ?', id);

test('moving the ticket to Done cancels its pending request, with an event and a comment; other moves leave it pending', async () => {
  const { api, db } = testApp();
  const t = await mk(api, db);
  const id = ask(db, t.id);
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'in_progress' });
  assert.equal(state(db, id).status, 'pending', 'a move that is not to Done leaves it');
  await api('PATCH', `/api/tickets/${t.id}`, {}, { title: 'Renamed' });
  assert.equal(state(db, id).status, 'pending');
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'done' });
  const s = state(db, id);
  assert.deepEqual([s.status, s.note], ['cancelled', 'the ticket was moved to Done']);
  assert.match(s.decided_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.ok(all(db, "SELECT detail FROM ticket_events WHERE kind = 'fable'").some((e) => e.detail === `fable request #${id} cancelled: the ticket was moved to Done`));
  assert.ok(all(db, "SELECT body FROM comments WHERE author = 'system'").some((c) => c.body === 'Fable request cancelled: the ticket was moved to Done.'));
  await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'done', title: 'Again' });
  assert.equal(all(db, "SELECT id FROM ticket_events WHERE kind = 'fable'").length, 1, 'done to done cancels nothing and writes nothing');
  assert.deepEqual((await api('GET', '/api/model-requests', {}, {})), [], 'a cancelled request is not pending any more');
});

test('cancelPendingFable returns how many it cancelled and ignores decided rows', async () => {
  const { api, db } = testApp();
  const t = await mk(api, db);
  assert.equal(cancelPendingFable(db, t.id, 'no longer needed'), 0);
  const id = ask(db, t.id);
  run(db, "UPDATE model_requests SET status = 'denied' WHERE id = ?", id);
  assert.equal(cancelPendingFable(db, t.id, 'no longer needed'), 0);
  assert.equal(state(db, id).status, 'denied');
  const again = ask(db, t.id);
  assert.equal(cancelPendingFable(db, t.id, 'no longer needed'), 1);
  assert.equal(state(db, again).status, 'cancelled');
});

test('deleting the ticket leaves no request behind', async () => {
  const { api, db } = testApp();
  const t = await mk(api, db);
  ask(db, t.id);
  await api('DELETE', `/api/tickets/${t.id}`, {}, {});
  assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 0);
  assert.deepEqual(await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {}), []);
});

test('Stop does not cancel a pending request: it stays pending and can be decided once the run has ended', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await mk(api, db, { status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const id = ask(db, t.id);
    const stopped = ended(runner, r.id);
    assert.equal((await api('POST', `/api/runs/${r.id}/stop`, {}, {})).stopped, true);
    await stopped;
    assert.equal(get(db, 'SELECT status FROM runs WHERE id = ?', r.id).status, 'stopped');
    assert.equal(state(db, id).status, 'pending');
    assert.equal((await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {}))[0].can_decide, true);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('a ticket that reached Done behind the board (a sync) cancels the request when Chris presses a button, and nothing starts', async () => {
  const { api, db } = testApp();
  const t = await mk(api, db);
  const id = ask(db, t.id);
  run(db, "UPDATE tickets SET status = 'done' WHERE id = ?", t.id);
  await assert.rejects(api('POST', `/api/model-requests/${id}/decide`, {}, { decision: 'approve' }), (e) => e.status === 409 && /ticket is Done, so the request was cancelled/.test(e.message));
  assert.deepEqual([state(db, id).status, state(db, id).note], ['cancelled', 'the ticket is Done']);
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0);
});
