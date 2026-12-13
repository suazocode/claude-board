// test/subtask-payloads.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { get, run } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { createSubtaskTicket } from '../src/subtasks.js';
import { testApp } from './helpers.js';
import { mkParent, item, propose, reviewer } from './subtask-helpers.js';

const cost = (db, ticketId, usd) => run(db, "INSERT INTO runs (ticket_id, agent_id, session_id, model, status, prompt, cwd, cost_usd) VALUES (?, 1, 's', 'sonnet', 'done', 'p', '/tmp', ?)", ticketId, usd);
const kid = (db, parentId, title, over = {}) => { const id = createSubtaskTicket(db, get(db, 'SELECT * FROM tickets WHERE id = ?', parentId), { title, agent_id: reviewer(db) }); for (const [k, v] of Object.entries(over)) run(db, `UPDATE tickets SET ${k} = ? WHERE id = ?`, v, id); return id; };
const flat = async (api, area = 'all') => Object.values((await api('GET', '/api/board', { area }, {})).columns).flat();

test('the ticket carries its subtasks, both costs, the pending proposal and whether Jira can be written', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const a = kid(db, parent.id, 'Write the loader', { jira_key: 'AC-901', update_text: 'Loaded 3 files.', update_at: '2026-12-01 10:00:00' });
  const b = kid(db, parent.id, 'Add the mart model', { agent_id: null });
  cost(db, a, 0.4); cost(db, a, 0.02); cost(db, parent.id, 0.1);
  run(db, "INSERT INTO subtask_proposals (ticket_id, status, items) VALUES (?, 'created', ?)", parent.id, JSON.stringify([{ title: 'Add the mart model', jira: true, ticket_id: b, jira_key: '', jira_error: 'jira http 400: bad summary' }]));
  const pid = propose(db, parent.id, [item('Next job')]);
  const t = await api('GET', `/api/tickets/${parent.id}`, {}, {});
  assert.deepEqual(t.subtasks.map((s) => [s.id, s.title, s.status, s.agent_name, s.jira_key, s.cost_usd, s.update_text, s.running_run_id, s.queued]),
    [[a, 'Write the loader', 'backlog', 'PR Reviewer', 'AC-901', 0.42, 'Loaded 3 files.', null, false], [b, 'Add the mart model', 'backlog', '', '', 0, '', null, false]]);
  assert.deepEqual([t.subtasks[0].jira_error, t.subtasks[1].jira_error, t.subtasks[1].jira_proposal_id !== null], ['', 'jira http 400: bad summary', true]);
  assert.deepEqual([t.subtask_cost, t.own_cost], [0.42, 0.1]);
  assert.deepEqual([t.subtask_proposal.id, t.subtask_proposal.items[0].title, t.subtask_proposal.parent_jira_key], [pid, 'Next job', 'AC-10']);
  assert.deepEqual(t.jira_write, { ok: false, reason: 'Jira is not available on this server.' });
  const kidTicket = await api('GET', `/api/tickets/${a}`, {}, {});
  assert.deepEqual([kidTicket.parent_id, kidTicket.subtasks, kidTicket.subtask_cost, kidTicket.subtask_proposal], [parent.id, [], 0, null]);
  const longUpdate = kid(db, parent.id, 'Long update', { update_text: 'x'.repeat(900) });
  assert.equal((await api('GET', `/api/tickets/${parent.id}`, {}, {})).subtasks.find((s) => s.id === longUpdate).update_text.length, 300);
  run(db, "UPDATE subtask_proposals SET status = 'dismissed' WHERE id = ?", pid);
  assert.equal((await api('GET', `/api/tickets/${parent.id}`, {}, {})).subtask_proposal, null);
});

test('rows show Running and Queued; the board carries counts on the parent only', async () => {
  const { api, db, runner, queue } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    setSetting(db, 'parallel_runs', '1');
    const parent = await mkParent(api, db, {});
    const a = kid(db, parent.id, 'One'); const b = kid(db, parent.id, 'Two'); kid(db, parent.id, 'Three', { status: 'done' });
    const plain = await mkParent(api, db, { title: 'Plain' });
    assert.deepEqual((await flat(api)).find((r) => r.id === parent.id).subtask_counts, { total: 3, done: 1, running: 0, queued: 0 });
    await api('POST', `/api/tickets/${parent.id}/run-all`, {}, {});
    const t = await api('GET', `/api/tickets/${parent.id}`, {}, {});
    assert.deepEqual(t.subtasks.map((s) => [typeof s.running_run_id, s.queued]), [['number', false], ['object', true], ['object', false]]);
    const rows = await flat(api);
    assert.deepEqual(rows.find((r) => r.id === parent.id).subtask_counts, { total: 3, done: 1, running: 1, queued: 1 });
    assert.equal(rows.find((r) => r.id === plain.id).subtask_counts, null);
    assert.equal(rows.find((r) => r.id === a).parent_id, parent.id);
    assert.deepEqual(rows.find((r) => r.id === b).subtask_counts, null);
  } finally { queue.close(); runner.stopAll({ reason: 'test over' }); delete process.env.FAKE_CLAUDE_MODE; }
});

test('Home lists a subtask in progress like any other task', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, {});
  const a = kid(db, parent.id, 'Doing it', { status: 'in_progress' });
  const home = await api('GET', '/api/home', {}, {});
  assert.ok(home.tasks.some((t) => t.id === a && t.title === 'Doing it'));
});
