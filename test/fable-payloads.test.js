// test/fable-payloads.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get, run } from '../src/db.js';
import { testApp } from './helpers.js';
import { setSetting } from '../src/settings.js';

test('the ticket carries its pending request in full; the board and Home carry a count', async () => {
  const { api, db } = testApp();
  setSetting(db, 'run_budget_usd', '2'); // a cap set by Chris: the card shows it
  const agent = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title) => api('POST', '/api/tickets', {}, { title, area: 'work', agent_id: agent, status: 'in_review' });
  const parked = await mk('Parked');
  const quiet = await mk('Quiet');
  const id = Number(run(db, "INSERT INTO model_requests (ticket_id, run_id, agent_id, reason, from_model) VALUES (?, 1, ?, 'a reason long enough to count', 'opus')", parked.id, agent).lastInsertRowid);

  const full = await api('GET', `/api/tickets/${parked.id}`, {}, {});
  assert.deepEqual([full.fable_request.id, full.fable_request.reason, full.fable_request.can_decide, full.fable_request.cap_usd, full.fable_request.agent_name], [id, 'a reason long enough to count', true, 2, 'PR Reviewer']);
  assert.deepEqual(full.fable_request.prices, { from: { model: 'opus', input: 4, output: 20 }, fable: { model: 'fable', input: 8, output: 40 } });
  assert.equal((await api('GET', `/api/tickets/${quiet.id}`, {}, {})).fable_request, null);

  const rows = Object.values((await api('GET', '/api/board', { area: 'all' }, {})).columns).flat();
  assert.deepEqual([rows.find((r) => r.id === parked.id).fable_pending, rows.find((r) => r.id === quiet.id).fable_pending], [1, 0]);

  const tasks = (await api('GET', '/api/home', {}, {})).tasks;
  assert.deepEqual([tasks.find((x) => x.id === parked.id).fable_pending, tasks.find((x) => x.id === quiet.id).fable_pending], [1, 0]);

  run(db, "UPDATE model_requests SET status = 'denied' WHERE id = ?", id);
  assert.equal((await api('GET', `/api/tickets/${parked.id}`, {}, {})).fable_request, null, 'a decided request is no longer shown as pending');
  assert.equal(Object.values((await api('GET', '/api/board', { area: 'all' }, {})).columns).flat().find((r) => r.id === parked.id).fable_pending, 0);
  assert.equal((await api('GET', '/api/home', {}, {})).tasks.find((x) => x.id === parked.id).fable_pending, 0);
});
