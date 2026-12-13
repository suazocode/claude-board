import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSlackClient, SlackError } from '../src/slack/client.js';

const reply = (body, { status = 200, headers = {} } = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body });

test('posts form-encoded params to slack.com with the bearer token and returns the body', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push([String(url), init]); return reply({ ok: true, user_id: 'U1' }); };
  const call = makeSlackClient({ token: 'xoxp-test-token', fetchImpl });
  const r = await call('auth.test', { foo: 'a b', skip: '' });
  assert.equal(r.user_id, 'U1');
  const [url, init] = seen[0];
  assert.equal(url, 'https://slack.com/api/auth.test');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.authorization, 'Bearer xoxp-test-token');
  assert.equal(init.body, 'foo=a+b');
});

test('slack-level errors, http errors, non-JSON and network failures become SlackError without the token', async () => {
  const mk = (fetchImpl) => makeSlackClient({ token: 'xoxp-secret', fetchImpl })('auth.test');
  const clean = (e) => e instanceof SlackError && !e.message.includes('xoxp-secret');
  await assert.rejects(mk(async () => reply({ ok: false, error: 'invalid_auth' })), (e) => clean(e) && e.code === 'invalid_auth');
  await assert.rejects(mk(async () => reply({}, { status: 500 })), (e) => clean(e) && e.status === 500);
  await assert.rejects(mk(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new Error('nope xoxp-secret'); } })), (e) => clean(e) && /non-JSON/.test(e.message));
  await assert.rejects(mk(async () => { throw new Error('ECONNRESET'); }), (e) => clean(e) && /unreachable: ECONNRESET/.test(e.message));
});

test('redacts the token from errors thrown by fetch', async () => {
  const call = makeSlackClient({ token: 'xoxp-test-token', fetchImpl: async () => { throw new Error('boom xoxp-test-token boom'); } });
  await assert.rejects(call('auth.test'), (e) => e instanceof SlackError && e.message.includes('[redacted]') && !e.message.includes('xoxp-test-token'));
});

test('rejects malformed, missing and non-string tokens', () => {
  assert.throws(() => makeSlackClient({ token: 'xoxp-a\nb' }), /printable/);
  assert.throws(() => makeSlackClient({ token: 'xoxp a' }), /printable/);
  assert.throws(() => makeSlackClient({}), /token/);
  assert.throws(() => makeSlackClient({ token: 42 }), /token/);
});

test('rejects a token shorter than 8 characters so redaction cannot mangle messages', () => {
  assert.throws(() => makeSlackClient({ token: 'xoxp-ab' }), /slack token is too short/);
  assert.doesNotThrow(() => makeSlackClient({ token: 'xoxp-abc' }));
});

test('429 carries retryAfter', async () => {
  const call = makeSlackClient({ token: 'xoxp-test-token', fetchImpl: async () => reply({}, { status: 429, headers: { 'retry-after': '7' } }) });
  await assert.rejects(call('search.messages'), (e) => e.status === 429 && e.retryAfter === 7);
});

test('refuses a token that is missing and a method name that could leave slack.com', async () => {
  assert.throws(() => makeSlackClient({ token: '' }), /token/);
  const call = makeSlackClient({ token: 'xoxp-test-token', fetchImpl: async () => reply({ ok: true }) });
  await assert.rejects(call('../evil'), /bad slack method/);
  await assert.rejects(call('https://evil.example/x'), /bad slack method/);
});
