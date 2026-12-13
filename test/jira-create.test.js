// test/jira-create.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeJiraClient, makeJiraCreator, textToAdf, JiraError } from '../src/jira/client.js';
import { SITE, TOKEN, jiraFetch, standardRoutes, PROJECT, parentIssue } from './jira-fake.js';

const make = (routes, log = []) => makeJiraCreator({ baseUrl: SITE, email: 'c@x.com', token: TOKEN, fetchImpl: jiraFetch(routes, log) });
const ARGS = { parentKey: 'AC-10', summary: 'Write the loader', description: 'Load the file.\n\nDone when counts match.', assigneeAccountId: 'me' };
const para = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });

test('a Story parent gets the sub-task type: parent read, project read, then one POST with the fixed fields', async () => {
  const log = [];
  const create = make(standardRoutes(), log);
  assert.deepEqual(await create(ARGS), { key: 'AC-900', type: 'Sub-task' });
  assert.deepEqual(log.map((l) => `${l.method} ${l.path}`), ['GET /rest/api/3/issue/AC-10', 'GET /rest/api/3/project/AC', 'POST /rest/api/3/issue']);
  assert.deepEqual(log[0].query, { fields: 'issuetype,project' });
  const post = log[2];
  assert.deepEqual(post.body, { fields: { project: { key: 'AC' }, parent: { key: 'AC-10' }, issuetype: { id: '10003' }, summary: 'Write the loader', assignee: { accountId: 'me' },
    description: { type: 'doc', version: 1, content: [para('Load the file.'), para('Done when counts match.')] } } });
  assert.deepEqual([post.redirect, post.contentType, post.auth], ['error', 'application/json', `Basic ${Buffer.from(`c@x.com:${TOKEN}`).toString('base64')}`]);
  assert.ok(log.every((l) => l.auth === post.auth));
});

test('the sub-task type is found by its subtask flag, not by name', async () => {
  const log = [];
  const types = [{ id: '1', name: 'Story', subtask: false, hierarchyLevel: 0 }, { id: '7', name: 'Mini job', subtask: true, hierarchyLevel: -1 }];
  const out = await make({ ...standardRoutes(), 'GET /rest/api/3/project/AC': { issueTypes: types } }, log)(ARGS);
  assert.deepEqual([out.type, log[2].body.fields.issuetype.id], ['Mini job', '7']);
});

test('an Epic parent (by name, or by level 1) gets the standard Task type, never a sub-task', async () => {
  const log = [];
  assert.equal((await make(standardRoutes(), log)({ ...ARGS, parentKey: 'AC-20' })).type, 'Task');
  assert.deepEqual([log[2].body.fields.issuetype.id, log[2].body.fields.parent.key], ['10001', 'AC-20']);
  // renamed Epic, found by its level; no type called Task, so the first standard type is used
  const routes = { ...standardRoutes(), 'GET /rest/api/3/issue/AC-21': { key: 'AC-21', fields: { issuetype: { id: '9', name: 'Initiative', subtask: false, hierarchyLevel: 1 }, project: { key: 'AC' } } },
    'GET /rest/api/3/project/AC': { issueTypes: [{ id: '9', name: 'Initiative', subtask: false, hierarchyLevel: 1 }, { id: '4', name: 'Chore', subtask: false, hierarchyLevel: 0 }, { id: '5', name: 'Mini', subtask: true, hierarchyLevel: -1 }] } };
  const log2 = [];
  assert.equal((await make(routes, log2)({ ...ARGS, parentKey: 'AC-21' })).type, 'Chore');
  assert.equal(log2[2].body.fields.issuetype.id, '4');
});

test('a Jira sub-task parent is refused before anything is written', async () => {
  const log = [];
  await assert.rejects(make(standardRoutes(), log)({ ...ARGS, parentKey: 'AC-30' }), (e) => e instanceof JiraError && /a Jira sub-task cannot have sub-tasks/.test(e.message));
  assert.deepEqual(log.map((l) => l.method), ['GET']);
});

test('a project with no suitable type is refused, with a plain message, and nothing is written', async () => {
  const log = [];
  const noSub = { ...standardRoutes(), 'GET /rest/api/3/project/AC': { issueTypes: [{ id: '1', name: 'Task', subtask: false, hierarchyLevel: 0 }] } };
  await assert.rejects(make(noSub, log)(ARGS), /project AC has no sub-task type/);
  const noPlain = { ...standardRoutes(), 'GET /rest/api/3/project/AC': { issueTypes: [{ id: '3', name: 'Epic', subtask: false, hierarchyLevel: 1 }] } };
  await assert.rejects(make(noPlain, log)({ ...ARGS, parentKey: 'AC-20' }), /project AC has no standard task type/);
  assert.equal(log.some((l) => l.method === 'POST'), false);
});

test('the summary is one line of at most 255 characters; a blank body sends no description; single newlines are line breaks', async () => {
  const log = [];
  const create = make(standardRoutes(), log);
  await create({ ...ARGS, summary: `  ${'a b\n'.repeat(120)}  `, description: '   ' });
  const f = log.find((l) => l.method === 'POST').body.fields;
  assert.ok(f.summary.length === 255 && !/\n/.test(f.summary));
  assert.equal('description' in f, false);
  await create({ ...ARGS, description: 'one\ntwo' });
  assert.deepEqual(log.filter((l) => l.method === 'POST')[1].body.fields.description.content, [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }, { type: 'text', text: 'two' }] }]);
});

test('errors become JiraError without the token; 401/403 carry code auth; a reply with no key is an error', async () => {
  const failing = (post) => make({ ...standardRoutes(), 'POST /rest/api/3/issue': post });
  await assert.rejects(failing({ __status: 400, __body: { errors: { summary: `bad ${TOKEN}` } } })(ARGS), (e) => e.status === 400 && /jira http 400: bad \[redacted\]/.test(e.message) && !e.message.includes(TOKEN));
  await assert.rejects(failing({ __status: 403, __body: { errorMessages: ['no permission'] } })(ARGS), (e) => e.status === 403 && e.code === 'auth');
  await assert.rejects(failing({ id: '1' })(ARGS), /did not return the new issue key/);
  const down = makeJiraCreator({ baseUrl: SITE, email: 'c@x.com', token: TOKEN, fetchImpl: async () => { throw new Error(`ECONNRESET ${TOKEN}`); } });
  await assert.rejects(down(ARGS), (e) => /unreachable/.test(e.message) && !e.message.includes(TOKEN));
});

test('bad inputs are refused before any request is made', async () => {
  const log = [];
  const create = make(standardRoutes(), log);
  await assert.rejects(create({ ...ARGS, parentKey: 'not a key' }), /not a Jira key/);
  await assert.rejects(create({ ...ARGS, parentKey: '../../admin' }), /not a Jira key/);
  await assert.rejects(create({ ...ARGS, summary: '  ' }), /needs a summary/);
  await assert.rejects(create({ ...ARGS, assigneeAccountId: '' }), /who you are/);
  assert.equal(log.length, 0);
  assert.throws(() => makeJiraCreator({ baseUrl: 'http://acme.atlassian.net', email: 'c@x.com', token: TOKEN }), /https/);
  assert.throws(() => makeJiraCreator({ baseUrl: SITE, email: '', token: TOKEN }), /email/);
});

test('the only write in the client is the one POST to /rest/api/3/issue; makeJiraClient still only reads', async () => {
  const src = fs.readFileSync(new URL('../src/jira/client.js', import.meta.url), 'utf8');
  assert.equal((src.match(/'POST'/g) || []).length, 1);
  assert.equal(/'(PUT|PATCH|DELETE)'/.test(src), false);
  assert.ok(src.includes("send('POST', '/rest/api/3/issue'"));
  const log = [];
  const get = makeJiraClient({ baseUrl: SITE, email: 'c@x.com', token: TOKEN, fetchImpl: jiraFetch({ '/rest/api/3/issue': { ok: true } }, log) });
  await get('/rest/api/3/issue');
  assert.deepEqual(log.map((l) => l.method), ['GET']);
  assert.equal(parentIssue('AC-1').fields.project.key, 'AC'); assert.ok(PROJECT.issueTypes.length);
});

test('textToAdf: blank gives null, blank lines split paragraphs, CRLF is read as newlines', () => {
  assert.equal(textToAdf(''), null);
  assert.equal(textToAdf(undefined), null);
  assert.deepEqual(textToAdf('a\r\n\r\nb'), { type: 'doc', version: 1, content: [para('a'), para('b')] });
});
