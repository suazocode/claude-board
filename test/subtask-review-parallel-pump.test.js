// test/subtask-review-fixes.test.js: review fix 2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, get, all } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { createSubtaskTicket } from '../src/subtasks.js';
import { standardRoutes, issueRow } from './jira-fake.js';
import { testApp } from './helpers.js';
import { jiraApp, mkParent, item, propose, create, reviewer } from './subtask-helpers.js';

const subs = (db, parentId) => all(db, 'SELECT * FROM tickets WHERE parent_id = ? ORDER BY id', parentId);
const status = (re, s) => (x) => x.status === s && re.test(x.message);

test('2. raising parallel_runs starts queued subtasks without waiting for a run to end', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '1');
    const parent = await mkParent(api, db, {});
    const p = get(db, 'SELECT * FROM tickets WHERE id = ?', parent.id);
    const ids = [1, 2, 3].map((n) => createSubtaskTicket(db, p, { title: `Sub ${n}`, agent_id: reviewer(db) }));
    await api('POST', `/api/tickets/${parent.id}/run-all`, {}, {});
    assert.deepEqual(queue.ids(), [ids[1], ids[2]]);
    await api('PATCH', '/api/settings', {}, { parallel_runs: '3' });
    assert.deepEqual(queue.ids(), []);
    assert.deepEqual(ids.map((id) => runner.activeRunId(id) != null), [true, true, true]);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

