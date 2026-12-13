import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeJiraClient, JiraError } from '../src/jira/client.js';

const reply = (body, { status = 200, headers = {} } = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });
const TOKEN = 'ATATT3xFfGF0-example-token-value';

test('GETs under the site origin with Basic auth and query params', async () => {
  const seen = [];
  const get = makeJiraClient({ baseUrl: 'https://acme.atlassian.net/', email: 'c@x.com', token: TOKEN, fetchImpl: async (u, i) => { seen.push([String(u), i]); return reply({ accountId: 'a1' }); } });
  const r = await get('/rest/api/3/myself', { expand: 'groups', empty: '' });
  assert.equal(r.accountId, 'a1');
  const [url, init] = seen[0];
  assert.equal(url, 'https://acme.atlassian.net/rest/api/3/myself?expand=groups');
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers.authorization, `Basic ${Buffer.from(`c@x.com:${TOKEN}`).toString('base64')}`);
  assert.equal(init.headers.accept, 'application/json');
});

test('errors become JiraError without the token; 401/403 carry code auth; 429 carries retryAfter', async () => {
  const mk = (f) => makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: 'c@x.com', token: TOKEN, fetchImpl: f });
  await assert.rejects(mk(async () => reply({ errorMessages: ['Unauthorized'] }, { status: 401 }))('/rest/api/3/myself'), (e) => e instanceof JiraError && e.status === 401 && e.code === 'auth' && /Unauthorized/.test(e.message) && !e.message.includes(TOKEN));
  await assert.rejects(mk(async () => reply({}, { status: 429, headers: { 'retry-after': '9' } }))('/rest/api/3/myself'), (e) => e.status === 429 && e.retryAfter === 9);
  await assert.rejects(mk(async () => reply({}, { status: 429, headers: { 'retry-after': '-5' } }))('/rest/api/3/myself'), (e) => e.retryAfter === 1);
  await assert.rejects(mk(async () => reply({}, { status: 429, headers: { 'retry-after': '99999' } }))('/rest/api/3/myself'), (e) => e.retryAfter === 3600);
  await assert.rejects(mk(async () => reply({ errors: { f: { a: 1 } } }, { status: 400 }))('/rest/api/3/myself'), (e) => e.message.includes('{"a":1}'));
  await assert.rejects(mk(async () => reply({ errorMessages: [`bad ${TOKEN}`] }, { status: 400 }))('/rest/api/3/myself'), (e) => e.status === 400 && e.message.includes('[redacted]'));
  await assert.rejects(mk(async () => { throw new Error(`ECONNRESET ${TOKEN}`); })('/rest/api/3/myself'), (e) => /unreachable/.test(e.message) && !e.message.includes(TOKEN));
  await assert.rejects(mk(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new Error('x'); } }))('/rest/api/3/myself'), /non-JSON/);
});

test('refuses to leave the site, bad inputs', async () => {
  const get = makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: 'c@x.com', token: TOKEN, fetchImpl: async () => reply({}) });
  await assert.rejects(get('https://evil.example/rest/api/3/myself'), /path must start with/);
  await assert.rejects(get('//evil.example/x'), /site/);
  await assert.rejects(get('rest/api/3/myself'), /path/);
  assert.throws(() => makeJiraClient({ baseUrl: 'http://acme.atlassian.net', email: 'c@x.com', token: TOKEN }), /https/);
  assert.throws(() => makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: '', token: TOKEN }), /email/);
  assert.throws(() => makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: 'c@x.com', token: 'short' }), /token/);
  assert.throws(() => makeJiraClient({ baseUrl: 'https://acme.atlassian.net', email: 'c@x.com', token: 'has space in it value' }), /token/);
});
