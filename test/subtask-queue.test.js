// test/subtask-queue.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { all, get, run } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { createSubtaskTicket } from '../src/subtasks.js';
import { testApp, ended } from './helpers.js';
import { mkParent, reviewer } from './subtask-helpers.js';
import { sleep } from './jira-fake.js';

// A parent with n Backlog subtasks, each with the Reviewer.
async function family(api, db, n) {
  const parent = await mkParent(api, db, {});
  const p = get(db, 'SELECT * FROM tickets WHERE id = ?', parent.id);
  const ids = Array.from({ length: n }, (_, i) => createSubtaskTicket(db, p, { title: `Sub ${i + 1}`, agent_id: reviewer(db) }));
  return { parent, ids };
}
const runAll = (api, id) => api('POST', `/api/tickets/${id}/run-all`, {}, {});
const stat = (db, id) => get(db, 'SELECT status FROM tickets WHERE id = ?', id).status;
const live = (runner, ids) => ids.map((id) => runner.activeRunId(id) != null);

test('Run all starts up to the limit, queues the rest in order, moves started ones to In progress, and starts the next when a run ends', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '2');
    const { parent, ids } = await family(api, db, 4);
    const out = await runAll(api, parent.id);
    assert.deepEqual([out.started, out.queued, out.failed], [[ids[0], ids[1]], [ids[2], ids[3]], []]);
    assert.deepEqual(live(runner, ids), [true, true, false, false]);
    assert.deepEqual(ids.map((id) => stat(db, id)), ['in_progress', 'in_progress', 'backlog', 'backlog']);
    assert.deepEqual(queue.ids(), [ids[2], ids[3]]);
    assert.ok(all(db, 'SELECT detail FROM ticket_events WHERE ticket_id = ?', ids[0]).some((e) => e.detail === 'backlog -> in_progress (Run all)'));
    const first = runner.activeRunId(ids[0]);
    const over = ended(runner, first);
    runner.stop(first);
    await over;
    assert.deepEqual(live(runner, ids), [false, true, true, false], 'the third started when the first ended');
    assert.deepEqual(queue.ids(), [ids[3]]);
    assert.equal(stat(db, ids[2]), 'in_progress');
    assert.ok(runner.activeRoots().length <= 2);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('Run all starts only Backlog subtasks with an agent and no active run, and a second click starts and queues nothing new', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '1');
    const { parent, ids } = await family(api, db, 5);
    run(db, 'UPDATE tickets SET agent_id = NULL WHERE id = ?', ids[1]); // no agent
    run(db, "UPDATE tickets SET status = 'in_progress' WHERE id = ?", ids[2]); // not Backlog
    run(db, "UPDATE tickets SET status = 'done' WHERE id = ?", ids[3]);
    const other = await mkParent(api, db, { title: 'Other parent' });
    const stray = createSubtaskTicket(db, get(db, 'SELECT * FROM tickets WHERE id = ?', other.id), { title: 'Not ours', agent_id: reviewer(db) });
    const out = await runAll(api, parent.id);
    assert.deepEqual([out.started, out.queued], [[ids[0]], [ids[4]]]);
    assert.equal(runner.activeRunId(stray), null, "another parent's subtasks are left alone");
    const again = await runAll(api, parent.id);
    assert.deepEqual([again.started, again.queued, again.failed], [[], [], []]);
    assert.deepEqual(queue.ids(), [ids[4]]);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('Stop all stops the running subtasks and empties the queue for that parent; running ones stay In progress, queued ones stay in Backlog', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '2');
    const { parent, ids } = await family(api, db, 4);
    await runAll(api, parent.id);
    const runs = [runner.activeRunId(ids[0]), runner.activeRunId(ids[1])];
    const over = runs.map((r) => ended(runner, r));
    const out = await api('POST', `/api/tickets/${parent.id}/stop-all`, {}, {});
    assert.deepEqual(out, { stopped: 2, dequeued: 2 });
    await Promise.all(over);
    await sleep(50);
    assert.deepEqual(live(runner, ids), [false, false, false, false], 'nothing started from the queue after the stops');
    assert.deepEqual(queue.ids(), []);
    assert.deepEqual(ids.map((id) => stat(db, id)), ['in_progress', 'in_progress', 'backlog', 'backlog']);
    assert.deepEqual(runs.map((r) => get(db, 'SELECT status FROM runs WHERE id = ?', r).status), ['stopped', 'stopped']);
    assert.deepEqual(await api('POST', `/api/tickets/${parent.id}/stop-all`, {}, {}), { stopped: 0, dequeued: 0 });
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('only runs on subtask tickets use a slot: an ordinary ticket running does not hold one back', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '1');
    const plain = await mkParent(api, db, { title: 'Ordinary' });
    await api('POST', `/api/tickets/${plain.id}/runs`, {}, { text: 'hold' });
    const { parent, ids } = await family(api, db, 2);
    const out = await runAll(api, parent.id);
    assert.deepEqual([out.started, out.queued], [[ids[0]], [ids[1]]]);
    assert.equal(runner.activeRoots().length, 2);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('a start that fails is reported, noted on the ticket, leaves it in Backlog and does not block the rest', async () => {
  const { api, db, runner, queue } = testApp();
  runner.binOverride = '/nonexistent/claude';
  const { parent, ids } = await family(api, db, 2);
  const out = await runAll(api, parent.id);
  assert.deepEqual(out.started, []);
  assert.deepEqual(out.failed.map((f) => f.id), ids);
  assert.ok(out.failed.every((f) => /claude binary not set or missing/.test(f.error)));
  assert.deepEqual(ids.map((id) => stat(db, id)), ['backlog', 'backlog']);
  assert.deepEqual(queue.ids(), []);
  assert.ok(all(db, "SELECT body FROM comments WHERE ticket_id = ? AND author = 'system'", ids[0]).some((c) => /^Run all could not start this subtask: claude binary not set or missing/.test(c.body)));
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0);
});

test('a queued subtask that was deleted, moved on or detached from its parent is skipped when its turn comes', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '1');
    const { parent, ids } = await family(api, db, 4);
    await runAll(api, parent.id);
    assert.deepEqual(queue.ids(), [ids[1], ids[2], ids[3]]);
    await api('DELETE', `/api/tickets/${ids[1]}`, {}, {});
    run(db, "UPDATE tickets SET status = 'done' WHERE id = ?", ids[2]);
    const first = runner.activeRunId(ids[0]);
    const over = ended(runner, first);
    runner.stop(first);
    await over;
    assert.deepEqual(live(runner, ids), [false, false, false, true], 'the fourth started; the deleted and the Done ones were skipped');
    assert.deepEqual(queue.ids(), []);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('run-all and stop-all: 404 for an unknown ticket, 400 when it has no subtasks', async () => {
  const { api, db } = testApp();
  const t = await mkParent(api, db, {});
  for (const verb of ['run-all', 'stop-all']) {
    await assert.rejects(api('POST', `/api/tickets/9999/${verb}`, {}, {}), (e) => e.status === 404);
  }
  await assert.rejects(runAll(api, t.id), (e) => e.status === 400 && /no subtasks/.test(e.message));
  await assert.rejects(api('POST', `/api/tickets/${t.id}/stop-all`, {}, {}), (e) => e.status === 400 && /no subtasks/.test(e.message));
});
