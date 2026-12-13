// test/subtask-review-fixes.test.js: review fix 1.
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

test('1. deleting a board subtask that has a Jira key remembers the key, so the next poll does not bring it back', async () => {
  let shown = false; // Jira lists the new issue only after the board has made it
  const routes = { ...standardRoutes(), '/rest/api/3/search/jql': (req) => (req.query.jql.startsWith('key in') || !shown ? { issues: [] } : { issues: [issueRow('AC-900')] }) };
  const { api, db, jira } = jiraApp({ routes });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  await api('POST', `/api/subtask-proposals/${propose(db, parent.id, [item('One job')])}/create`, {}, { items: [{ index: 0, jira: true }], parent_key: 'AC-10' });
  const [sub] = subs(db, parent.id);
  assert.equal(sub.jira_key, 'AC-900');
  assert.equal(sub.source, 'manual');
  shown = true;
  await api('DELETE', `/api/tickets/${sub.id}`, {}, {});
  assert.deepEqual(all(db, 'SELECT key FROM jira_dismissed').map((r) => r.key), ['AC-900']);
  const before = get(db, 'SELECT count(*) n FROM tickets').n;
  await jira.poll();
  assert.equal(get(db, 'SELECT count(*) n FROM tickets').n, before, 'nothing was imported');
  assert.equal(get(db, 'SELECT count(*) n FROM tickets WHERE jira_inbox = 1').n, 0, 'nothing is in the From Jira lane');
});

test('1. a plain manual ticket with no Jira key leaves nothing behind when deleted', async () => {
  const { api, db } = testApp();
  const t = await mkParent(api, db, {});
  await api('DELETE', `/api/tickets/${t.id}`, {}, {});
  assert.equal(get(db, 'SELECT count(*) n FROM jira_dismissed').n, 0);
});

