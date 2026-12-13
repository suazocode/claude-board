// test/jira-create-sync.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, get } from '../src/db.js';
import { JiraSync } from '../src/jira/sync.js';
import { SITE, TOKEN, NOW_MS, freshDb, fakeSecrets, jiraFetch, standardRoutes, issueRow, deferred, sleep } from './jira-fake.js';

const ARGS = { parentKey: 'AC-10', summary: 'Write the loader', description: 'Load it.' };
const syncOf = (db, routes, log = [], token = TOKEN) => new JiraSync({ db, secrets: fakeSecrets(token), fetchImpl: jiraFetch(routes, log), now: () => NOW_MS });

test('createIssue assigns the new issue to the token owner and asks /myself only once', async () => {
  const log = [];
  const sync = syncOf(freshDb(), standardRoutes(), log);
  assert.deepEqual(await sync.createIssue(ARGS), { key: 'AC-900', type: 'Sub-task' });
  assert.deepEqual(await sync.createIssue(ARGS), { key: 'AC-901', type: 'Sub-task' });
  const posts = log.filter((l) => l.method === 'POST');
  assert.deepEqual(posts.map((p) => p.body.fields.assignee.accountId), ['me', 'me']);
  assert.equal(log.filter((l) => l.path === '/rest/api/3/myself').length, 1);
  assert.ok(log.every((l) => l.path.startsWith('/rest/api/3/')));
});

test('createIssue refuses when Jira is not set up, and makes no call', async () => {
  const log = [];
  await assert.rejects(syncOf(freshDb(), standardRoutes(), log, '').createIssue(ARGS), /set up Jira in Settings first/);
  await assert.rejects(syncOf(freshDb({ email: '' }), standardRoutes(), log).createIssue(ARGS), /set up Jira in Settings first/);
  assert.equal(log.length, 0);
});

test('writeStatus says what is missing, in plain words, and turns ok once a poll has seen the token', async () => {
  assert.deepEqual(syncOf(freshDb({ site: '' }), {}).writeStatus(), { ok: false, reason: 'Set the Jira site in Settings.' });
  assert.deepEqual(syncOf(freshDb({ email: '' }), {}).writeStatus(), { ok: false, reason: 'Set your Jira email in Settings.' });
  const sync = syncOf(freshDb(), {});
  assert.deepEqual(sync.writeStatus(), { ok: false, reason: 'Add a Jira API token in Settings.' });
  await sync.poll();
  assert.deepEqual(sync.writeStatus(), { ok: true, reason: '' });
});

test('withCreateLock runs creates one at a time in order, returns the value, and opens again after a throw', async () => {
  const sync = syncOf(freshDb(), {});
  const order = [];
  const gate = deferred();
  const first = sync.withCreateLock(async () => { order.push('first start'); await gate.promise; order.push('first end'); return 'one'; });
  const second = sync.withCreateLock(async () => { order.push('second start'); return 'two'; });
  await sleep(20);
  assert.deepEqual(order, ['first start'], 'the second waits its turn');
  gate.resolve();
  assert.deepEqual(await Promise.all([first, second]), ['one', 'two']);
  assert.deepEqual(order, ['first start', 'first end', 'second start']);
  await assert.rejects(sync.withCreateLock(async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await sync.withCreateLock(async () => 'after'), 'after');
  assert.equal(sync.creating, 0);
});

// The board makes its ticket first (no key), then creates the issue and stores the key. The search already shows the new issue.
function raceSetup() {
  const db = freshDb();
  const parent = Number(run(db, "INSERT INTO tickets (title, jira_key) VALUES ('Parent', 'AC-10')").lastInsertRowid);
  const sub = Number(run(db, "INSERT INTO tickets (title, parent_id, source) VALUES ('Sub', ?, 'manual')", parent).lastInsertRowid);
  const gate = deferred();
  const routes = { ...standardRoutes(), 'POST /rest/api/3/issue': async () => { await gate.promise; return { id: '900', key: 'AC-900' }; },
    '/rest/api/3/search/jql': (req) => (req.query.jql.startsWith('key in') ? { issues: [] } : { issues: [issueRow('AC-900')] }) };
  const sync = syncOf(db, routes);
  const create = async () => { const made = await sync.createIssue(ARGS); run(db, 'UPDATE tickets SET jira_key = ? WHERE id = ?', made.key, sub); return made; };
  return { db, sub, gate, sync, create };
}

test('a poll that runs while a create is in flight waits for it, so the issue is not imported a second time', async () => {
  const { db, sub, gate, sync, create } = raceSetup();
  const creating = sync.withCreateLock(create);
  const polling = sync.poll();
  let polled = false;
  polling.then(() => { polled = true; });
  await sleep(80);
  assert.equal(polled, false, 'the poll is holding its apply step');
  assert.equal(get(db, 'SELECT count(*) n FROM tickets').n, 2, 'nothing was imported yet');
  gate.resolve();
  await creating; await polling;
  assert.equal(get(db, "SELECT count(*) n FROM tickets WHERE jira_key = 'AC-900' OR source_ref = 'AC-900'").n, 1, 'one ticket carries the key');
  assert.deepEqual({ ...get(db, 'SELECT jira_key, jira_status, source, jira_inbox FROM tickets WHERE id = ?', sub) }, { jira_key: 'AC-900', jira_status: 'To Do', source: 'manual', jira_inbox: 0 });
  assert.equal(get(db, 'SELECT count(*) n FROM tickets WHERE jira_inbox = 1').n, 0, 'nothing landed in the From Jira lane');
});

test('without the lock the same poll imports a duplicate (this is the bug the lock prevents)', async () => {
  const { db, gate, sync, create } = raceSetup();
  const creating = create(); // no withCreateLock
  await sync.poll();
  assert.equal(get(db, 'SELECT count(*) n FROM tickets').n, 3);
  assert.equal(get(db, 'SELECT count(*) n FROM tickets WHERE jira_inbox = 1').n, 1);
  gate.resolve();
  await creating;
});
