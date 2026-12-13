// test/awaiting-input.test.js: a board row says when the agent has finished and the next move is Chris's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get, run } from '../src/db.js';
import { testApp } from './helpers.js';

const rowsOf = async (api) => Object.values((await api('GET', '/api/board', { area: 'all' }, {})).columns).flat();

test('awaiting_input: set once the latest run finished, cleared by Chris replying, a new run, or Done', async () => {
  const { api, db } = testApp();
  const agent = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title, status = 'in_progress') => api('POST', '/api/tickets', {}, { title, area: 'work', agent_id: agent, status });
  const flag = async (id) => (await rowsOf(api)).find((r) => r.id === id).awaiting_input;
  const addRun = (ticketId, status, { depth = 0, endedAt = "datetime('now', '-1 minute')" } = {}) =>
    Number(run(db, `INSERT INTO runs (ticket_id, agent_id, depth, status, ended_at) VALUES (?, ?, ?, ?, ${status === 'running' ? 'NULL' : endedAt})`, ticketId, agent, depth, status).lastInsertRowid);

  const none = await mk('Never run');
  assert.equal(await flag(none.id), false, 'no run yet: nothing is waiting on Chris');

  const finished = await mk('Finished');
  addRun(finished.id, 'done');
  assert.equal(await flag(finished.id), true);

  const replied = await mk('Replied');
  addRun(replied.id, 'done');
  run(db, "INSERT INTO comments (ticket_id, author, body, created_at) VALUES (?, 'you', 'thanks', datetime('now'))", replied.id);
  assert.equal(await flag(replied.id), false, 'a comment from Chris after the run ends the wait');

  const earlier = await mk('Comment before the run');
  run(db, "INSERT INTO comments (ticket_id, author, body, created_at) VALUES (?, 'you', 'please do X', datetime('now', '-5 minutes'))", earlier.id);
  addRun(earlier.id, 'done');
  assert.equal(await flag(earlier.id), true, 'a comment that came before the run does not clear it');

  const again = await mk('Running again');
  addRun(again.id, 'done');
  addRun(again.id, 'running');
  assert.equal(await flag(again.id), false, 'a run in progress: the agent is working, not waiting');

  const failed = await mk('Failed');
  addRun(failed.id, 'failed');
  assert.equal(await flag(failed.id), false, 'only a finished run counts; a failure has its own flag');

  const stopped = await mk('Stopped');
  addRun(stopped.id, 'stopped');
  assert.equal(await flag(stopped.id), false);

  const childOnly = await mk('Only a delegated child finished');
  addRun(childOnly.id, 'done', { depth: 1 });
  assert.equal(await flag(childOnly.id), false, 'a delegated run ending is not the root run finishing');

  const done = await mk('Done ticket', 'done');
  addRun(done.id, 'done');
  assert.equal(await flag(done.id), false, 'a Done ticket is not waiting');
});

test('awaiting_input: a pending Fable request or subtask proposal also waits on Chris', async () => {
  const { api, db } = testApp();
  const agent = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title) => api('POST', '/api/tickets', {}, { title, area: 'work', agent_id: agent, status: 'in_review' });
  const fable = await mk('Fable ask');
  const split = await mk('Split ask');
  const quiet = await mk('Quiet');
  run(db, "INSERT INTO model_requests (ticket_id, run_id, agent_id, reason, from_model) VALUES (?, 1, ?, 'a reason long enough to count', 'opus')", fable.id, agent);
  run(db, "INSERT INTO subtask_proposals (ticket_id, run_id, agent_id, status, items) VALUES (?, 1, ?, 'pending', '[]')", split.id, agent);
  const rows = await rowsOf(api);
  const by = (id) => rows.find((r) => r.id === id).awaiting_input;
  assert.deepEqual([by(fable.id), by(split.id), by(quiet.id)], [true, true, false]);
});

test('run_failed: the latest root run failed and Chris has not replied; not for stopped, running, replied or Done', async () => {
  const { api, db } = testApp();
  const agent = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title, status = 'in_progress') => api('POST', '/api/tickets', {}, { title, area: 'work', agent_id: agent, status });
  const flag = async (id) => (await rowsOf(api)).find((r) => r.id === id).run_failed;
  const addRun = (ticketId, status, depth = 0) => run(db, `INSERT INTO runs (ticket_id, agent_id, depth, status, ended_at) VALUES (?, ?, ?, ?, ${status === 'running' ? 'NULL' : "datetime('now', '-1 minute')"})`, ticketId, agent, depth, status);

  const failed = await mk('Failed'); addRun(failed.id, 'failed');
  assert.equal(await flag(failed.id), true);
  const none = await mk('Never run');
  assert.equal(await flag(none.id), false);
  const stopped = await mk('Stopped'); addRun(stopped.id, 'stopped');
  assert.equal(await flag(stopped.id), false, 'Chris stopped it himself');
  const retry = await mk('Failed then done'); addRun(retry.id, 'failed'); addRun(retry.id, 'done');
  assert.equal(await flag(retry.id), false, 'only the latest run counts');
  const again = await mk('Failed then running'); addRun(again.id, 'failed'); addRun(again.id, 'running');
  assert.equal(await flag(again.id), false);
  const replied = await mk('Failed and replied'); addRun(replied.id, 'failed');
  run(db, "INSERT INTO comments (ticket_id, author, body, created_at) VALUES (?, 'you', 'try again', datetime('now'))", replied.id);
  assert.equal(await flag(replied.id), false);
  const child = await mk('Child failed'); addRun(child.id, 'failed', 1);
  assert.equal(await flag(child.id), false, 'a delegated run failing is its manager\'s to handle');
  const done = await mk('Done', 'done'); addRun(done.id, 'failed');
  assert.equal(await flag(done.id), false);
});
