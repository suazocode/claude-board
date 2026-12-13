// test/subtask-decide-secret.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandler } from '../src/http.js';
import { testApp, ended } from './helpers.js';
import { serve, mkParent } from './subtask-helpers.js';

// The gated routes with a recording api: what matters is whether the request reaches it.
async function recorder(opts) {
  const reached = [];
  const api = async (method, path) => { reached.push(`${method} ${path}`); return { ok: true }; };
  const server = http.createServer(createHandler({ api, ...opts }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, reached, close: () => new Promise((r) => server.close(r)) };
}
const GATED = ['/api/subtask-proposals/3/create', '/api/subtask-proposals/3/retry-jira', '/api/tickets/5/subtasks'];
const OPEN = ['/api/subtask-proposals/3/dismiss', '/api/subtask-proposals', '/api/tickets/5/run-all', '/api/tickets/5/links'];
const post = (s, headers = {}, path = GATED[0]) => fetch(`${s.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer board', ...headers }, body: '{}' });

test('with a decide secret required: no header, a wrong header and a run token are refused on every gated route; the right header gets through', async () => {
  const decide = { required: true, secret: 'the-secret' };
  const s = await recorder({ token: 'board', decide, delegateAuth: (t) => (t === 'run-tok' ? 7 : null) });
  try {
    for (const p of GATED) {
      assert.equal((await post(s, {}, p)).status, 403);
      assert.equal((await post(s, { 'x-claude-board-decide': 'wrong' }, p)).status, 403);
      assert.equal((await post(s, { 'x-claude-board-decide': 'the-secret', authorization: 'Bearer run-tok' }, p)).status, 403, 'a run token never decides, even with the header');
    }
    assert.deepEqual(s.reached, []);
    for (const p of GATED) assert.equal((await post(s, { 'x-claude-board-decide': 'the-secret' }, p)).status, 200);
    assert.deepEqual(s.reached, GATED.map((p) => `POST ${p}`));
    s.reached.length = 0;
    for (const p of OPEN) assert.equal((await post(s, {}, p)).status, 200, `${p} needs only the board token`);
  } finally { await s.close(); }
});

test('until the secret has arrived from the app, the gated routes refuse everything; the fable decide route is still gated too', async () => {
  const decide = { required: true, secret: '' };
  const s = await recorder({ token: 'board', decide });
  try {
    for (const p of [...GATED, '/api/model-requests/3/decide']) assert.equal((await post(s, {}, p)).status, 503);
    assert.deepEqual(s.reached, []);
    decide.secret = 'arrived';
    assert.equal((await post(s, { 'x-claude-board-decide': 'arrived' })).status, 200);
  } finally { await s.close(); }
});

test('when no secret is required (standalone, tests) the board token or nothing is enough, and run tokens are still refused', async () => {
  const s = await recorder({ token: 'board', decide: { required: false, secret: '' }, delegateAuth: (t) => (t === 'run-tok' ? 7 : null) });
  const open = await recorder({ delegateAuth: (t) => (t === 'run-tok' ? 7 : null) });
  try {
    for (const p of GATED) {
      assert.equal((await post(s, {}, p)).status, 200);
      assert.equal((await post(s, { authorization: 'Bearer run-tok' }, p)).status, 403);
      assert.equal((await post(s, { authorization: 'Bearer nope' }, p)).status, 401);
      assert.equal((await post(open, { authorization: '' }, p)).status, 200);
      assert.equal((await post(open, { authorization: 'Bearer run-tok' }, p)).status, 403);
    }
  } finally { await s.close(); await open.close(); }
});

test('through the real api: a live run token is refused on every gated route with or without a board token; the board token passes the guard; dismiss is not gated', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  let open; let guarded;
  try {
    open = await serve({ api, runner, db, token: '' }); // served first so the held run gets a token
    const held = await mkParent(api, db, {});
    const r = await api('POST', `/api/tickets/${held.id}/runs`, {}, { text: 'hold' });
    const runToken = [...runner.tokens].find(([, rid]) => rid === r.id)[0];
    const paths = ['/api/subtask-proposals/1/create', '/api/subtask-proposals/1/retry-jira', `/api/tickets/${held.id}/subtasks`];
    const call = (base, auth, p) => fetch(`${base}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: '{}' });
    for (const p of paths) assert.equal((await call(open.base, `Bearer ${runToken}`, p)).status, 403);
    await open.close(); open = null;
    guarded = await serve({ api, runner, db, token: 'boardtok' });
    for (const p of paths) {
      assert.equal((await call(guarded.base, `Bearer ${runToken}`, p)).status, 403);
      assert.equal((await call(guarded.base, '', p)).status, 401);
    }
    assert.equal((await call(guarded.base, 'Bearer boardtok', '/api/subtask-proposals/999/create')).status, 404, 'the board token passes the guard');
    assert.equal((await call(guarded.base, 'Bearer boardtok', '/api/subtask-proposals/999/dismiss')).status, 404);
    const stopped = ended(runner, r.id);
    await api('POST', `/api/runs/${r.id}/stop`, {}, {});
    await stopped;
  } finally { delete process.env.FAKE_CLAUDE_MODE; await open?.close(); await guarded?.close(); }
});
