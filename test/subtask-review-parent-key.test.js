// test/subtask-review-parent-key.test.js: review fix 4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, get, all } from '../src/db.js';
import { standardRoutes } from './jira-fake.js';
import { jiraApp, mkParent, item, propose } from './subtask-helpers.js';

const subs = (db, parentId) => all(db, 'SELECT * FROM tickets WHERE parent_id = ? ORDER BY id', parentId);
const createK = (api, id, items, parent_key) => api('POST', `/api/subtask-proposals/${id}/create`, {}, { items, ...(parent_key === undefined ? {} : { parent_key }) });
const status = (re, s) => (x) => x.status === s && re.test(x.message);

test('4. Create, Retry Jira and hand-add refuse when the parent key the card showed is not the parent key now', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  log.length = 0;
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, parent.id, [item('One job'), item('Two job')]);
  // Create: the key changed behind the card
  await assert.rejects(createK(api, pid, [{ index: 0, jira: true }], 'AC-99'), status(/Jira key changed/, 409));
  // a missing parent_key is refused when an item has the Jira tick
  await assert.rejects(createK(api, pid, [{ index: 0, jira: true }]), status(/parent_key/, 409));
  assert.equal(subs(db, parent.id).length, 0);
  assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'pending');
  // no tick: the key is not needed
  const made = await createK(api, pid, [{ index: 1, jira: false }]);
  assert.equal(made.status, 'created');
  // hand-add
  await assert.rejects(api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: 'By hand', jira: true, parent_key: 'AC-99' }), status(/Jira key changed/, 409));
  await assert.rejects(api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: 'By hand', jira: true }), status(/parent_key/, 409));
  assert.equal(subs(db, parent.id).length, 1);
  assert.equal(log.filter((l) => l.method === 'POST').length, 0, 'nothing was sent to Jira');
});

test('4. Retry Jira refuses a parent_key that is missing or not the parent key now, and works with the right one', async () => {
  const next = { n: 900 };
  const routes = { ...standardRoutes(next), 'POST /rest/api/3/issue': { __status: 400, __body: { errorMessages: ['down'] } } };
  const { api, db, jira, log } = jiraApp({ routes });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, parent.id, [item('One job')]);
  const out = await createK(api, pid, [{ index: 0, jira: true }], 'AC-10');
  assert.equal(out.items[0].jira_key, '');
  routes['POST /rest/api/3/issue'] = () => ({ id: String(next.n), key: `AC-${next.n++}` });
  log.length = 0;
  const retry = (body) => api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, body);
  await assert.rejects(retry({ parent_key: 'AC-99' }), status(/Jira key changed/, 409));
  await assert.rejects(retry({}), status(/parent_key/, 409));
  assert.equal(log.filter((l) => l.method === 'POST').length, 0);
  const ok = await retry({ parent_key: 'AC-10' });
  assert.equal(ok.items[0].jira_key, 'AC-900');
});

test('4. the key is checked again just before the Jira call: a key changed while Create was running sends nothing', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, parent.id, [item('One job')]);
  const real = jira.withCreateLock.bind(jira);
  jira.withCreateLock = (fn) => { run(db, "UPDATE tickets SET jira_key = 'AC-20' WHERE id = ?", parent.id); return real(fn); }; // an agent edits the key mid-flight
  log.length = 0;
  const out = await createK(api, pid, [{ index: 0, jira: true }], 'AC-10');
  assert.match(out.items[0].jira_error, /Jira key changed while this was running/);
  assert.equal(log.filter((l) => l.method === 'POST').length, 0);
  assert.equal(get(db, 'SELECT jira_key FROM tickets WHERE parent_id = ?', parent.id).jira_key, '');
});
