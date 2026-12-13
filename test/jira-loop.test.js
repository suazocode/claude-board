import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all } from '../src/db.js';
import { JiraSync, applyIssues } from '../src/jira/sync.js';

const TOKEN = 'ATATT-test-token-value';
const SITE = 'https://acme.atlassian.net';
const NOW_MS = Date.parse('2026-11-11T12:00:00Z');
const ME = { accountId: 'me', displayName: 'Chris' };
const fresh = ({ site = SITE, email = 'chris@example.com' } = {}) => {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db);
  run(db, "INSERT INTO settings (key, value) VALUES ('jira_base_url', ?), ('jira_email', ?)", site, email);
  return db;
};
const fakeSecrets = (token) => ({ available: true, store: new Map(token ? [['jira_token', token]] : []), async get(k) { return this.store.get(k) || ''; }, async set(k, v) { this.store.set(k, v); }, async del(k) { this.store.delete(k); } });
const issue = (key, over = {}) => ({ key, fields: { summary: `Summary ${key}`, description: null, status: { name: 'To Do', statusCategory: { key: 'new' } }, priority: { name: 'Medium' },
  issuetype: { name: 'Story' }, labels: [], assignee: ME, updated: '2026-11-11T10:00:00.000+0000', ...over } });
const comment = (text) => ({ comments: [{ body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }, author: { displayName: 'Natalie' }, created: '2026-11-11T09:00:00.000+0000' }] });

// Routes by pathname to a body, a function(query) -> body, or { __status }. Records every call.
function fakeFetch(routes, log = []) {
  return async (url, init) => {
    const u = new URL(url);
    const query = Object.fromEntries(u.searchParams);
    log.push({ path: u.pathname, query, auth: init.headers.authorization, origin: u.origin });
    let r = routes[u.pathname];
    if (typeof r === 'function') r = r(query);
    if (r === undefined) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({ errorMessages: [`unstubbed ${u.pathname}`] }) };
    if (r.__status) return { ok: false, status: r.__status, headers: { get: (k) => r.__headers?.[k] ?? null }, json: async () => r.__body || {} };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => r };
  };
}
const SEARCH = '/rest/api/3/search/jql';
const assigned = (pages) => (q) => (q.jql.startsWith('key in') ? { issues: [] } : pages[q.nextPageToken || ''] );
const routes = (pages, extra = {}) => ({ '/rest/api/3/myself': ME, [SEARCH]: assigned(pages), ...extra });
const calls = (log, pred) => log.filter(pred).length;
const isComment = (l) => l.path.endsWith('/comment');
const isAssigned = (l) => l.path === SEARCH && !l.query.jql.startsWith('key in');

test('not configured: no site, email or token makes no calls; site and email without a token neither', async () => {
  for (const [db, secrets] of [[fresh({ site: '', email: '' }), fakeSecrets('')], [fresh(), fakeSecrets('')]]) {
    const log = [];
    const sync = new JiraSync({ db, secrets, fetchImpl: fakeFetch(routes({ '': { issues: [] } }), log), now: () => NOW_MS });
    const s = await sync.poll();
    assert.equal(s.configured, false);
    assert.equal(s.user, null);
    assert.equal(log.length, 0);
  }
  // a token without an email is not configured either
  const log = [];
  const s = await new JiraSync({ db: fresh({ email: '' }), secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(routes({ '': { issues: [] } }), log) }).poll();
  assert.equal(s.configured, false);
  assert.equal(s.last_error, '');
  assert.equal(log.length, 0);
});

test('a full poll pages, creates, settles a missing key, fetches changed comments and notifies once', async () => {
  const db = fresh();
  applyIssues(db, [issue('AC-2'), issue('AC-9')], { meId: 'me', now: '2026-11-10 12:00:00' });
  run(db, "UPDATE tickets SET jira_inbox = 0 WHERE source_ref IN ('AC-2', 'AC-9')"); // placed on the board
  const pages = { '': { issues: [issue('AC-2'), issue('AC-1')], nextPageToken: 'p2' }, p2: { issues: [issue('AC-3')] } };
  const log = [];
  const r = routes(pages, {
    [SEARCH]: (q) => (q.jql.startsWith('key in') ? { issues: [{ key: 'AC-9', fields: { status: { name: 'Done', statusCategory: { key: 'done' } }, assignee: ME } }] } : pages[q.nextPageToken || '']),
    '/rest/api/3/issue/AC-1/comment': comment('first look'),
    '/rest/api/3/issue/AC-3/comment': { comments: [] },
  });
  const notes = [];
  const sync = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r, log), now: () => NOW_MS, notify: (n) => notes.push(n) });
  const s = await sync.poll();
  assert.equal(s.configured, true);
  assert.deepEqual(s.user, { accountId: 'me', displayName: 'Chris' });
  assert.equal(s.last_error, '');
  assert.deepEqual(s.last_result, { created: 2, updated: 0, moved: 0, dismissed: 0, closed: 1, reassigned: 0, stillMine: 0, missing: 0 });
  assert.equal(s.last_sync, '2026-11-11 12:00:00');
  assert.equal(get(db, "SELECT value FROM settings WHERE key = 'jira_last_sync'").value, '2026-11-11 12:00:00');
  assert.equal(s.lane, 2);
  assert.equal(s.site, SITE);
  assert.equal(s.email, 'chris@example.com');
  // paging: two assigned-query calls, the second with the page token; fields and maxResults sent
  const searches = log.filter(isAssigned);
  assert.deepEqual(searches.map((l) => l.query.nextPageToken ?? ''), ['', 'p2']);
  assert.ok(searches.every((l) => l.query.maxResults === '100' && l.query.fields.includes('summary') && l.query.jql === 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC'));
  const lookups = log.filter((l) => l.path === SEARCH && l.query.jql.startsWith('key in'));
  assert.deepEqual(lookups.map((l) => [l.query.jql, l.query.fields]), [['key in (AC-9)', 'status,assignee,customfield_10001,customfield_10020']]);
  assert.equal(get(db, "SELECT status FROM tickets WHERE source_ref = 'AC-9'").status, 'done');
  // comments only for the two new keys (AC-2's updated did not change)
  assert.deepEqual(log.filter(isComment).map((l) => [l.path, l.query.orderBy, l.query.maxResults]), [['/rest/api/3/issue/AC-1/comment', '-created', '1'], ['/rest/api/3/issue/AC-3/comment', '-created', '1']]);
  assert.deepEqual({ ...get(db, "SELECT jira_comment, jira_comment_by FROM tickets WHERE source_ref = 'AC-1'") }, { jira_comment: 'first look', jira_comment_by: 'Natalie' });
  // every request carries Basic auth and stays on the site
  assert.ok(log.every((l) => l.origin === SITE && l.auth === `Basic ${Buffer.from(`chris@example.com:${TOKEN}`).toString('base64')}`));
  const ac1 = get(db, "SELECT id FROM tickets WHERE source_ref = 'AC-1'").id;
  assert.deepEqual(notes, [{ title: 'New from Jira', body: '2 tickets, e.g. Summary AC-1', ticket_id: ac1 }]);
});

test('a second poll with nothing changed fetches no comments, updates nothing and leaves the lane alone', async () => {
  const db = fresh();
  const pages = { '': { issues: [issue('AC-1')] } };
  const log = [];
  const notes = [];
  const sync = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(routes(pages, { '/rest/api/3/issue/AC-1/comment': { comments: [] } }), log), now: () => NOW_MS, notify: (n) => notes.push(n) });
  await sync.poll();
  assert.deepEqual(notes.map((n) => n.body), ['Summary AC-1']);
  const before = calls(log, isComment);
  const s = await sync.poll();
  assert.equal(calls(log, isComment), before);
  assert.deepEqual(s.last_result, { created: 0, updated: 0, moved: 0, dismissed: 0, closed: 0, reassigned: 0, stillMine: 0, missing: 0 });
  assert.equal(s.lane, 1);
  assert.equal(notes.length, 1, 'no notification when nothing was created');
  assert.equal(calls(log, (l) => l.path === '/rest/api/3/myself'), 1, 'the user is cached');
});

test('an auth error on myself is reported, clears the user, writes nothing; the next poll asks again', async () => {
  const db = fresh();
  let ok = true;
  const log = [];
  const r = routes({ '': { issues: [issue('AC-1')] } }, { '/rest/api/3/myself': () => (ok ? ME : { __status: 401 }), '/rest/api/3/issue/AC-1/comment': { comments: [] } });
  const sync = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r, log), now: () => NOW_MS });
  await sync.poll();
  assert.ok(sync.user);
  // the token goes bad: the search 401s, the cached user is dropped
  r[SEARCH] = () => ({ __status: 401 });
  ok = false;
  let s = await sync.poll();
  assert.match(s.last_error, /Unauthorized/);
  assert.equal(s.user, null);
  const rows = all(db, 'SELECT id, updated_at, jira_synced_at FROM tickets').map((x) => ({ ...x }));
  s = await sync.poll(); // re-checks myself, which 401s too
  assert.match(s.last_error, /Unauthorized/);
  assert.equal(s.user, null);
  assert.equal(calls(log, (l) => l.path === '/rest/api/3/myself'), 2);
  assert.deepEqual(all(db, 'SELECT id, updated_at, jira_synced_at FROM tickets').map((x) => ({ ...x })), rows, 'rows untouched');
  assert.ok(!JSON.stringify(s).includes(TOKEN));
});

test('a 429 on the search ends the poll with the rate limit in last_error and writes no rows', async () => {
  const db = fresh();
  const log = [];
  const r = routes({}, { [SEARCH]: { __status: 429, __headers: { 'retry-after': '30' } } });
  const s = await new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r, log), now: () => NOW_MS }).poll();
  assert.equal(s.last_error, 'jira rate limit; next try at the usual interval'); // the poll does not wait for Retry-After
  assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 0);
  assert.equal(s.last_sync, null);
  assert.equal(s.last_result, null);
  assert.equal(calls(log, (l) => l.path === SEARCH), 1);
});

test('a comment lookup failing with 404 does not stop the other keys and lands in last_error', async () => {
  const db = fresh();
  const log = [];
  const r = routes({ '': { issues: [issue('AC-1'), issue('AC-2')] } }, { '/rest/api/3/issue/AC-2/comment': comment('still here') }); // AC-1's comment route is unstubbed: 404
  const s = await new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r, log), now: () => NOW_MS }).poll();
  assert.match(s.last_error, /AC-1.*404/);
  assert.equal(get(db, "SELECT jira_comment FROM tickets WHERE source_ref = 'AC-2'").jira_comment, 'still here');
  assert.equal(s.last_result.created, 2);
  assert.equal(s.last_sync, '2026-11-11 12:00:00');
});

test('setToken checks myself before storing; clearToken drops the token and user but keeps the tickets', async () => {
  const db = fresh();
  let good = false;
  const secrets = fakeSecrets('');
  const r = routes({ '': { issues: [issue('AC-1')] } }, { '/rest/api/3/myself': () => (good ? ME : { __status: 401 }), '/rest/api/3/issue/AC-1/comment': { comments: [] } });
  const sync = new JiraSync({ db, secrets, fetchImpl: fakeFetch(r), now: () => NOW_MS });
  await assert.rejects(sync.setToken(TOKEN), /401/);
  assert.equal(secrets.store.size, 0);
  assert.deepEqual(sync.secretsInfo(), { jira_token: { set: false, user: null, checked_at: null } });
  await assert.rejects(sync.setToken(''), /token/);
  good = true;
  assert.deepEqual(await sync.setToken(` ${TOKEN} `), { ok: true, user: { accountId: 'me', displayName: 'Chris' } });
  assert.equal(secrets.store.get('jira_token'), TOKEN);
  assert.deepEqual(sync.secretsInfo(), { jira_token: { set: true, user: { accountId: 'me', displayName: 'Chris' }, checked_at: '2026-11-11 12:00:00' } });
  assert.equal(sync.configured(), true);
  await sync.poll();
  assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 1);
  await sync.clearToken();
  assert.equal(secrets.store.size, 0);
  assert.equal(sync.user, null);
  assert.equal(sync.configured(), false);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 1, 'tickets stay');
  // without a site and email there is nothing to check the token against
  run(db, "UPDATE settings SET value = '' WHERE key = 'jira_email'");
  await assert.rejects(sync.setToken(TOKEN), /set the Jira site and email first/);
});

test('start polls on a timer read from jira_poll_min and stop clears it', async () => {
  const db = fresh();
  run(db, "INSERT INTO settings (key, value) VALUES ('jira_poll_min', '1')");
  const log = [];
  const sync = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(routes({ '': { issues: [] } }), log), now: () => NOW_MS, minuteMs: 5 });
  sync.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(calls(log, isAssigned) >= 2, 'the timer fired at least once after the first poll');
  sync.stop();
  await sync.polling;
  const n = calls(log, isAssigned);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls(log, isAssigned), n, 'no polls after stop');
});

test('stop while a poll is in flight does not re-arm the timer', async () => {
  const db = fresh();
  run(db, "INSERT INTO settings (key, value) VALUES ('jira_poll_min', '1')");
  const log = [];
  const inner = fakeFetch(routes({ '': { issues: [] } }), log);
  let release; const gate = new Promise((r) => { release = r; });
  let first = true;
  const fetchImpl = async (url, init) => { if (first) { first = false; await gate; } return inner(url, init); };
  const sync = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl, now: () => NOW_MS, minuteMs: 5 });
  sync.start();
  sync.stop();
  setTimeout(release, 0); // the poll is really in flight when stop() runs
  await sync.polling;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls(log, isAssigned), 1, 'only the poll that was already running');
});

test('a key lookup that Jira refuses (400, deleted key) falls back to one issue at a time', async () => {
  const db = fresh();
  applyIssues(db, [issue('AC-8'), issue('AC-9')], { meId: 'me', now: '2026-11-10 12:00:00' });
  const log = [];
  const r = routes({}, {
    [SEARCH]: (q) => (q.jql.startsWith('key in') ? { __status: 400, __body: { errorMessages: ["The issue key 'AC-8' for field 'key' is invalid."] } } : { issues: [] }),
    '/rest/api/3/issue/AC-9': { key: 'AC-9', fields: { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { accountId: 'other', displayName: 'Ben' } } },
  });
  const s = await new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r, log), now: () => NOW_MS }).poll();
  assert.equal(s.last_error, '');
  assert.deepEqual([s.last_result.reassigned, s.last_result.missing], [1, 1]);
  assert.equal(get(db, "SELECT jira_status FROM tickets WHERE source_ref = 'AC-8'").jira_status, 'not found');
  assert.equal(get(db, "SELECT jira_assignee FROM tickets WHERE source_ref = 'AC-9'").jira_assignee, 'Ben');
  assert.ok(log.some((l) => l.path === '/rest/api/3/issue/AC-9' && l.query.fields === 'status,assignee,customfield_10001,customfield_10020'));
});

test('a 429 on a comment fetch ends the poll, keeps last_sync and last_result, and the next poll fetches it again; a 404 does not retry', async () => {
  const db = fresh();
  const log = [];
  let limited = true;
  const r = routes({ '': { issues: [issue('AC-1'), issue('AC-2')] } }, {
    '/rest/api/3/issue/AC-1/comment': () => (limited ? { __status: 429, __headers: { 'retry-after': '5' } } : comment('late')),
    // AC-2's comment route is unstubbed: a 404, permanent
  });
  const sync = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r, log), now: () => NOW_MS });
  let s = await sync.poll();
  assert.equal(s.last_error, 'jira rate limit; next try at the usual interval');
  assert.equal(s.last_sync, null);
  assert.equal(s.last_result, null);
  assert.equal(calls(log, (l) => l.path === '/rest/api/3/issue/AC-2/comment'), 0, 'the poll ended at the 429');
  limited = false;
  s = await sync.poll();
  assert.equal(get(db, "SELECT jira_comment FROM tickets WHERE source_ref = 'AC-1'").jira_comment, 'late');
  assert.equal(s.last_sync, '2026-11-11 12:00:00');
  assert.match(s.last_error, /AC-2.*404/);
  const ac1 = calls(log, (l) => l.path === '/rest/api/3/issue/AC-1/comment'), ac2 = calls(log, (l) => l.path === '/rest/api/3/issue/AC-2/comment');
  s = await sync.poll();
  assert.equal(s.last_error, '');
  assert.equal(calls(log, (l) => l.path === '/rest/api/3/issue/AC-1/comment'), ac1, 'fetched once it succeeded');
  assert.equal(calls(log, (l) => l.path === '/rest/api/3/issue/AC-2/comment'), ac2, 'a 404 is not retried');
});

test('a 500 or an unreachable site on a comment fetch is retried next poll but does not end this one', async () => {
  const db = fresh();
  const log = [];
  let down = true;
  const r = routes({ '': { issues: [issue('AC-1'), issue('AC-2')] } }, {
    '/rest/api/3/issue/AC-1/comment': () => (down ? { __status: 503 } : comment('back')),
    '/rest/api/3/issue/AC-2/comment': comment('fine'),
  });
  const sync = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r, log), now: () => NOW_MS });
  let s = await sync.poll();
  assert.match(s.last_error, /AC-1.*503/);
  assert.equal(s.last_sync, '2026-11-11 12:00:00');
  down = false;
  s = await sync.poll();
  assert.equal(get(db, "SELECT jira_comment FROM tickets WHERE source_ref = 'AC-1'").jira_comment, 'back');
  assert.equal(calls(log, (l) => l.path === '/rest/api/3/issue/AC-2/comment'), 1);
});

test('an auth error during the comment fetches ends the poll and clears the user', async () => {
  const db = fresh();
  const r = routes({ '': { issues: [issue('AC-1'), issue('AC-2')] } }, { '/rest/api/3/issue/AC-1/comment': { __status: 401 }, '/rest/api/3/issue/AC-2/comment': comment('x') });
  const log = [];
  const s = await new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r, log), now: () => NOW_MS }).poll();
  assert.match(s.last_error, /Unauthorized/);
  assert.equal(s.user, null);
  assert.equal(s.last_sync, null);
  assert.equal(calls(log, (l) => l.path === '/rest/api/3/issue/AC-2/comment'), 0);
});

test('malformed board keys are never put in JQL and settle as not found', async () => {
  const db = fresh();
  applyIssues(db, [issue('ac-1'), issue('AC-1;x')], { meId: 'me', now: '2026-11-10 12:00:00' });
  const log = [];
  const s = await new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(routes({ '': { issues: [] } }), log), now: () => NOW_MS }).poll();
  assert.equal(calls(log, (l) => l.path === SEARCH && l.query.jql.startsWith('key in')), 0);
  assert.equal(calls(log, (l) => l.path.startsWith('/rest/api/3/issue/')), 0);
  assert.equal(s.last_result.missing, 2);
  assert.deepEqual(all(db, 'SELECT jira_status FROM tickets ORDER BY id').map((x) => x.jira_status), ['not found', 'not found']);
});

test('51 missing keys are looked up in two chunks', async () => {
  const db = fresh();
  applyIssues(db, Array.from({ length: 51 }, (_, i) => issue(`AC-${100 + i}`)), { meId: 'me', now: '2026-11-10 12:00:00' });
  const log = [];
  const s = await new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(routes({ '': { issues: [] } }), log), now: () => NOW_MS }).poll();
  const lookups = log.filter((l) => l.path === SEARCH && l.query.jql.startsWith('key in'));
  assert.deepEqual(lookups.map((l) => l.query.jql.split(',').length), [50, 1]);
  assert.equal(s.last_result.missing, 51);
});

test('a 500 inside the one-key fallback ends the poll; only a 404 means gone', async () => {
  const db = fresh();
  applyIssues(db, [issue('AC-8')], { meId: 'me', now: '2026-11-10 12:00:00' });
  const r = routes({}, {
    [SEARCH]: (q) => (q.jql.startsWith('key in') ? { __status: 400 } : { issues: [] }),
    '/rest/api/3/issue/AC-8': { __status: 500 },
  });
  const s = await new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r), now: () => NOW_MS }).poll();
  assert.match(s.last_error, /500/);
  assert.equal(s.last_sync, null);
  assert.equal(get(db, "SELECT jira_status FROM tickets WHERE source_ref = 'AC-8'").jira_status, 'To Do');
});

test('paging that never ends stops at a repeated token or 50 pages and writes nothing', async () => {
  for (const [next, expected] of [[() => 'same', 2], [(q) => `p${Number(String(q.nextPageToken || 'p0').slice(1)) + 1}`, 50]]) {
    const db = fresh();
    const log = [];
    const r = routes({}, { [SEARCH]: (q) => ({ issues: [issue(`AC-${log.length}`)], nextPageToken: next(q) }) });
    const s = await new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(r, log), now: () => NOW_MS }).poll();
    assert.equal(s.last_error, 'jira paging did not end');
    assert.equal(calls(log, isAssigned), expected);
    assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 0);
  }
});

test('setToken while a poll is in flight on the old token is not overwritten by that poll', async () => {
  const db = fresh();
  const OLD = 'ATATT-old-token-value';
  const basic = (t) => `Basic ${Buffer.from(`chris@example.com:${t}`).toString('base64')}`;
  const inner = fakeFetch(routes({ '': { issues: [] } }));
  let release; const gate = new Promise((res) => { release = res; });
  const fetchImpl = async (url, init) => {
    if (new URL(url).pathname === '/rest/api/3/myself') {
      if (init.headers.authorization === basic(OLD)) { await gate; return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ accountId: 'old', displayName: 'Old' }) }; }
    }
    return inner(url, init);
  };
  const secrets = fakeSecrets(OLD);
  const sync = new JiraSync({ db, secrets, fetchImpl, now: () => NOW_MS });
  const polled = sync.poll(); // stuck on myself with the old token
  await new Promise((res) => setTimeout(res, 0));
  const switched = sync.setToken(TOKEN);
  setTimeout(release, 5);
  await Promise.all([polled, switched]);
  assert.deepEqual(sync.user, { accountId: 'me', displayName: 'Chris' });
  assert.equal(secrets.store.get('jira_token'), TOKEN);
});

test('jira_poll_min 0 is clamped to one minute, not the default', async () => {
  const db = fresh();
  run(db, "INSERT INTO settings (key, value) VALUES ('jira_poll_min', '0')");
  const log = [];
  const sync = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(routes({ '': { issues: [] } }), log), now: () => NOW_MS, minuteMs: 10 });
  sync.start();
  await new Promise((r) => setTimeout(r, 45));
  sync.stop();
  await sync.polling;
  assert.ok(calls(log, isAssigned) >= 3, `polls ${calls(log, isAssigned)}`); // the 5-minute default would give one
});

test('an error from an earlier poll is cleared once the loop finds itself not configured', async () => {
  const db = fresh();
  const s1 = await new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(routes({}, { '/rest/api/3/myself': { __status: 401 } })), now: () => NOW_MS }).poll();
  assert.match(s1.last_error, /Unauthorized/);
  const sync = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: fakeFetch(routes({}, { '/rest/api/3/myself': { __status: 401 } })), now: () => NOW_MS });
  await sync.poll();
  run(db, "UPDATE settings SET value = '' WHERE key = 'jira_email'");
  assert.equal((await sync.poll()).last_error, '');
});
