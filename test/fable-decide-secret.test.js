// test/fable-decide-secret.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandler } from '../src/http.js';

// The decide route with a recording api: what matters is whether the request reaches it.
async function serve(opts) {
  const reached = [];
  const api = async (method, path) => { reached.push(`${method} ${path}`); return { ok: true }; };
  const server = http.createServer(createHandler({ api, ...opts }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, reached, close: () => new Promise((r) => server.close(r)) };
}
const DECIDE = '/api/model-requests/3/decide';
const post = (s, headers = {}, path = DECIDE) => fetch(`${s.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer board', ...headers }, body: '{"decision":"deny"}' });

test('with a decide secret required: no header, a wrong header and a run token are refused; the right header gets through', async () => {
  const decide = { required: true, secret: 'the-secret' };
  const s = await serve({ token: 'board', decide, delegateAuth: (t) => (t === 'run-tok' ? 7 : null) });
  try {
    assert.equal((await post(s)).status, 403);
    assert.equal((await post(s, { 'x-claude-board-decide': 'wrong' })).status, 403);
    assert.equal((await post(s, { 'x-claude-board-decide': 'the-secret-but-longer' })).status, 403);
    assert.equal((await post(s, { 'x-claude-board-decide': 'the-secret', authorization: 'Bearer run-tok' })).status, 403, 'a run token never decides, even with the header');
    assert.deepEqual(s.reached, []);
    assert.equal((await post(s, { 'x-claude-board-decide': 'the-secret' })).status, 200);
    assert.deepEqual(s.reached, [`POST ${DECIDE}`]);
    // only the decide route is gated; the rest of the API needs just the board token
    assert.equal((await fetch(`${s.base}/api/health`, { headers: { authorization: 'Bearer board' } })).status, 200);
    assert.equal((await post(s, {}, '/api/model-requests/3/other')).status, 200);
  } finally { await s.close(); }
});

test('until the secret has arrived from the app, the decide route refuses everything', async () => {
  const decide = { required: true, secret: '' };
  const s = await serve({ token: 'board', decide });
  try {
    assert.equal((await post(s)).status, 503);
    assert.equal((await post(s, { 'x-claude-board-decide': '' })).status, 503);
    assert.deepEqual(s.reached, []);
    decide.secret = 'arrived'; // the holder is mutable: the handler sees it at once
    assert.equal((await post(s, { 'x-claude-board-decide': 'arrived' })).status, 200);
  } finally { await s.close(); }
});

test('when no secret is required (standalone, tests) the route behaves as before: the board token or nothing, run tokens still refused', async () => {
  const s = await serve({ token: 'board', decide: { required: false, secret: '' }, delegateAuth: (t) => (t === 'run-tok' ? 7 : null) });
  const open = await serve({ delegateAuth: (t) => (t === 'run-tok' ? 7 : null) });
  try {
    assert.equal((await post(s)).status, 200);
    assert.equal((await post(s, { authorization: 'Bearer run-tok' })).status, 403);
    assert.equal((await post(s, { authorization: 'Bearer nope' })).status, 401);
    assert.equal((await post(open, { authorization: '' })).status, 200);
    assert.equal((await post(open, { authorization: 'Bearer run-tok' })).status, 403);
  } finally { await s.close(); await open.close(); }
});
