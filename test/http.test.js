import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHandler } from '../src/http.js';
import { Runner } from '../src/runner/runner.js';
import { streamRun } from '../src/runner/sse.js';
import { run } from '../src/db.js';
import { testApp, FAKE_CLAUDE as FAKE } from './helpers.js';

async function serve(opts) {
  const server = http.createServer(createHandler(opts));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

test('api needs the token when one is set', async () => {
  const { api } = testApp();
  const s = await serve({ api, token: 'secret' });
  try {
    assert.equal((await fetch(`${s.base}/api/health`)).status, 401);
    assert.equal((await fetch(`${s.base}/api/health`, { headers: { authorization: 'Bearer secret' } })).status, 200);
    assert.equal((await fetch(`${s.base}/api/health?token=secret`)).status, 200);
    assert.equal((await fetch(`${s.base}/api/health`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
  } finally { await s.close(); }
});

test('api is open when no token is set; unknown routes are 404', async () => {
  const { api } = testApp();
  const s = await serve({ api });
  try {
    const r = await fetch(`${s.base}/api/health`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).ok, true);
    assert.equal((await fetch(`${s.base}/api/nope`)).status, 404);
    assert.equal((await fetch(`${s.base}/anything`)).status, 404);
  } finally { await s.close(); }
});

test('validation errors come back as 400 with the message', async () => {
  const { api } = testApp();
  const s = await serve({ api });
  try {
    const r = await fetch(`${s.base}/api/tickets`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /title is required/);
    const bad = await fetch(`${s.base}/api/tickets`, { method: 'POST', body: 'not json' });
    assert.equal(bad.status, 400);
  } finally { await s.close(); }
});

test('static dir serves files and falls back to index.html', async () => {
  const { api } = testApp();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-static-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>hi</h1>');
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1)');
  const s = await serve({ api, staticDir: dir });
  try {
    const idx = await fetch(`${s.base}/some/route`);
    assert.equal(idx.status, 200);
    assert.match(idx.headers.get('content-type'), /text\/html/);
    assert.match(await idx.text(), /hi/);
    const js = await fetch(`${s.base}/app.js`);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.equal(idx.headers.get('cache-control'), 'no-cache');
    assert.equal(js.headers.get('cache-control'), null);
    const trav = await fetch(`${s.base}/../../etc/passwd`); // normalised back inside dir -> index.html
    assert.equal(trav.status, 200);
    assert.match(await trav.text(), /hi/);
  } finally { await s.close(); }
});

test('cross-site origins are refused', async () => {
  const { api } = testApp();
  const s = await serve({ api });
  try {
    const post = (origin) => fetch(`${s.base}/api/tickets`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: '{}' });
    const evil = await post('https://evil.example');
    assert.equal(evil.status, 403);
    assert.match((await evil.json()).error, /forbidden origin/);
    assert.equal((await post('not a url')).status, 403);
    assert.equal((await post('http://localhost:5173')).status, 400); // passed the origin check, reached validation
    assert.equal((await post('http://127.0.0.1:4000')).status, 400);
  } finally { await s.close(); }
});

test('non-loopback Host headers are refused', async () => {
  const { api } = testApp();
  const s = await serve({ api });
  const get = (host) => new Promise((resolve, reject) => {
    const req = http.request(`${s.base}/api/health`, { headers: { host } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
  try {
    const bad = await get('evil.example:3210');
    assert.equal(bad.status, 403);
    assert.equal(JSON.parse(bad.body).error, 'forbidden host');
    assert.equal((await get('localhost:5173')).status, 200);
  } finally { await s.close(); }
});

async function readSse(url) {
  const res = await fetch(url);
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const text = await res.text();
  return text.split('\n\n').filter((b) => b.startsWith('event:')).map((b) => { const [e, d] = b.split('\n'); return { event: e.slice(7), data: JSON.parse(d.slice(6)) }; });
}

test('GET /api/runs/:id/stream replays and follows a run, then ends', async () => {
  const { api, db, cfg } = testApp();
  run(db, "INSERT INTO tickets (title, agent_id) VALUES ('t', 1)");
  const runner = new Runner({ db, cfg, bin: FAKE });
  const s = await serve({ api, token: 'secret', onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }) });
  try {
    assert.equal((await fetch(`${s.base}/api/runs/1/stream`)).status, 401);
    const r = runner.start({ ticketId: 1, text: 'go' });
    const events = await readSse(`${s.base}/api/runs/${r.id}/stream?token=secret`);
    const kinds = events.map((e) => e.event);
    assert.ok(kinds.includes('text') && kinds[kinds.length - 1] === 'end', kinds.join(','));
    assert.equal(events[events.length - 1].data.status, 'done');
    // a finished run replays its result and ends at once
    const again = await readSse(`${s.base}/api/runs/${r.id}/stream?token=secret`);
    assert.deepEqual(again.map((e) => e.event), ['text', 'end']);
    assert.match(again[0].data.text, /^Hello world/);
    const missing = await readSse(`${s.base}/api/runs/999/stream?token=secret`);
    assert.deepEqual(missing.map((e) => e.event), ['end']);
    assert.equal(missing[0].data.status, 'failed');
  } finally { await s.close(); }
});

test('sse: replay then live end on stop, listener removed afterwards', async () => {
  const { api, runner, db } = testApp();
  const t = await api('POST', '/api/tickets', {}, { title: 'slow', area: 'work' });
  const base = runner.listenerCount('event'); // the subtask queue keeps one listener of its own, so count against that
  process.env.FAKE_CLAUDE_MODE = 'slow';
  const s = await serve({ api, onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }) });
  try {
    const agents = await api('GET', '/api/agents', {}, {});
    const r = runner.start({ ticketId: t.id, agentId: agents[0].id, text: 'go' });
    const resp = await fetch(`${s.base}/api/runs/${r.id}/stream`);
    assert.equal(resp.status, 200);
    const reader = resp.body.getReader(); const dec = new TextDecoder();
    let buf = '';
    const until = async (re) => { while (!re.test(buf)) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value); } };
    assert.doesNotMatch(buf, /event: end/); // still running: nothing has ended yet
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(runner.listenerCount('event') > base, true);
    runner.stop(r.id);
    await until(/event: end/);
    assert.match(buf, /event: end\ndata: .*"status":"stopped"/);
    await until(/never-matches/); // drain to the end of the stream
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(runner.listenerCount('event'), base);
  } finally { delete process.env.FAKE_CLAUDE_MODE; await s.close(); }
});
