import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'runner', 'mcp-server.js');

// A stand-in board: records every request and answers like /api/delegate/* would.
async function fakeBoard({ polls = 1, failFirstPoll = false, badBody = false, noReports = false } = {}) {
  const calls = [];
  let seen = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      const send = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.headers.authorization !== 'Bearer tok') return send(401, { error: 'unauthorized' });
      if (req.url === '/api/delegate/reports') return send(200, { caller: { run_id: 1, agent: 'CEO' }, reports: noReports ? [] : [{ name: 'Engineer', role: 'Builds it' }, { name: 'Tester', role: '' }] });
      if (req.url === '/api/delegate/runs' && req.method === 'POST') {
        if (body.includes('Nobody')) return send(400, { error: 'Nobody is not one of your direct reports' });
        return send(200, { id: 42, agent: 'Engineer', model: 'sonnet' });
      }
      if (req.url === '/api/delegate/watch' && req.method === 'POST') {
        if (body.includes('rm -rf')) return send(400, { error: 'check refused: rm is not an allowed program. Allowed programs: test ...' });
        return send(200, { id: 7, every_s: 120, deadline_at: '2026-11-13 20:00:00', message: 'Watching: the build. End your turn now.' });
      }
      if (req.url === '/api/delegate/link' && req.method === 'POST') {
        if (body.includes('maybe')) return send(400, { error: 'state for a test link must be one of pass, fail, pending' });
        return send(200, { id: 5, kind: 'test', ref: 'dbt build', label: '12 unit tests', state: 'pass', created: !body.includes('again') });
      }
      if (req.url === '/api/delegate/runs/42' && badBody) { res.writeHead(200); return res.end('not json'); }
      if (req.url === '/api/delegate/runs/42' && failFirstPoll && calls.filter((c) => c.url === req.url).length === 1) return send(500, { error: 'hiccup' });
      if (req.url === '/api/delegate/runs/42') { seen++; return send(200, seen <= polls ? { id: 42, status: 'running', ended: false } : { id: 42, status: 'done', ended: true, result: 'child says hi', error: '', cost_usd: 0.01 }); }
      send(404, { error: 'no route' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

function startMcp(url, token = 'tok', extraEnv = {}) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, DELEGATE_URL: url, DELEGATE_TOKEN: token, DELEGATE_POLL_MS: '20', ...extraEnv }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id); });
  const call = (id, method, params) => new Promise((res) => { waiting.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  const exited = new Promise((res) => child.on('exit', res));
  return { child, call, notify, exited };
}

test('initialize, tools/list (reports as the enum) and a delegate call that polls until the child ends', async () => {
  const board = await fakeBoard({ polls: 2 });
  const mcp = startMcp(board.url);
  try {
    const init = await mcp.call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.protocolVersion, '2025-06-18');
    assert.deepEqual(init.result.capabilities, { tools: {} });
    mcp.notify('notifications/initialized');
    const list = await mcp.call(2, 'tools/list', {});
    const tool = list.result.tools[0];
    assert.equal(tool.name, 'delegate');
    assert.deepEqual(tool.inputSchema.properties.agent.enum, ['Engineer', 'Tester']);
    assert.match(tool.description, /Engineer \(Builds it\); Tester \(no role\)/);
    assert.deepEqual(tool.inputSchema.required, ['agent', 'task']);
    const r = await mcp.call(3, 'tools/call', { name: 'delegate', arguments: { agent: 'Engineer', task: 'do it' } });
    assert.deepEqual(r.result, { content: [{ type: 'text', text: 'child says hi' }], isError: false });
    assert.deepEqual(board.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ agent: 'Engineer', task: 'do it' }]);
    assert.equal(board.calls.filter((c) => c.url === '/api/delegate/runs/42').length, 3);
    assert.ok(board.calls.every((c) => c.auth === 'Bearer tok'));
    assert.equal((await mcp.call(4, 'ping', {})).result && true, true);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('refusals and bad arguments come back as isError text, never as a crash; unknown methods are JSON-RPC errors', async () => {
  const board = await fakeBoard();
  const mcp = startMcp(board.url);
  try {
    const refused = await mcp.call(1, 'tools/call', { name: 'delegate', arguments: { agent: 'Nobody', task: 'x' } });
    assert.equal(refused.result.isError, true);
    assert.match(refused.result.content[0].text, /delegation refused: Nobody is not one of your direct reports/);
    const blank = await mcp.call(2, 'tools/call', { name: 'delegate', arguments: { agent: 'Engineer', task: '  ' } });
    assert.equal(blank.result.isError, true);
    const other = await mcp.call(3, 'tools/call', { name: 'other', arguments: {} });
    assert.equal(other.error.code, -32602);
    const unknown = await mcp.call(4, 'nope/method', {});
    assert.equal(unknown.error.code, -32601);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('a wrong token still lists wait_for, surfaces as an error result on a call, and the server exits when stdin closes', async () => {
  const board = await fakeBoard();
  const mcp = startMcp(board.url, 'wrong');
  try {
    const list = await mcp.call(1, 'tools/list', {});
    assert.deepEqual(list.result.tools.map((t) => t.name), ['wait_for', 'link']);
    const r = await mcp.call(2, 'tools/call', { name: 'wait_for', arguments: { description: 'x', check: 'file-exists x' } });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /unauthorized/);
  } finally { mcp.child.stdin.end(); }
  assert.equal(await mcp.exited, 0);
  await board.close();
});

test('one failed poll is retried and the child result still comes back', async () => {
  const board = await fakeBoard({ polls: 0, failFirstPoll: true });
  const mcp = startMcp(board.url);
  try {
    const r = await mcp.call(1, 'tools/call', { name: 'delegate', arguments: { agent: 'Engineer', task: 'do it' } });
    assert.deepEqual(r.result, { content: [{ type: 'text', text: 'child says hi' }], isError: false });
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('a poll answering 200 with a non-JSON body ends the call with an error about the board, not a hang', async () => {
  const board = await fakeBoard({ badBody: true });
  const mcp = startMcp(board.url);
  try {
    const r = await mcp.call(1, 'tools/call', { name: 'delegate', arguments: { agent: 'Engineer', task: 'do it' } });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /board/);
    assert.doesNotMatch(r.result.content[0].text, /refused/);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('the overall deadline ends a run that never finishes', async () => {
  const board = await fakeBoard({ polls: 1e9 });
  const mcp = startMcp(board.url, 'tok', { DELEGATE_MAX_MS: '200' });
  try {
    const r = await mcp.call(1, 'tools/call', { name: 'delegate', arguments: { agent: 'Engineer', task: 'do it' } });
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /delegation timed out waiting for Engineer/);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('no reports means no delegate tool, but wait_for and link are always there', async () => {
  const board = await fakeBoard({ noReports: true });
  const mcp = startMcp(board.url);
  try {
    assert.deepEqual((await mcp.call(1, 'tools/list', {})).result.tools.map((t) => t.name), ['wait_for', 'link']);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('wait_for: its description teaches detached jobs, read-only checks and ending the turn; calls post to the watch route', async () => {
  const board = await fakeBoard();
  const mcp = startMcp(board.url);
  try {
    const tools = (await mcp.call(1, 'tools/list', {})).result.tools;
    assert.deepEqual(tools.map((t) => t.name), ['delegate', 'wait_for', 'link']);
    const w = tools[1];
    assert.deepEqual(w.inputSchema.required, ['description', 'check']);
    for (const re of [/nohup .*> build\.log 2>&1/, /file-exists PATH/, /file-contains PATH "TEXT"/, /gh-pr-checks 934 accelins\/data-domain-policy/, /nothing else is accepted/, /END YOUR TURN at once/, /The board resumes you/]) assert.match(w.description, re);
    const r = await mcp.call(2, 'tools/call', { name: 'wait_for', arguments: { description: 'the build', check: 'file-exists /tmp/done', every_seconds: 60 } });
    assert.deepEqual(r.result, { content: [{ type: 'text', text: 'Watching: the build. End your turn now.' }], isError: false });
    assert.deepEqual(board.calls.find((c) => c.url === '/api/delegate/watch').body, { description: 'the build', check: 'file-exists /tmp/done', every_seconds: 60 });
    const refused = await mcp.call(3, 'tools/call', { name: 'wait_for', arguments: { description: 'x', check: 'rm -rf /' } });
    assert.equal(refused.result.isError, true);
    assert.match(refused.result.content[0].text, /^wait_for refused: check refused: rm is not an allowed program/);
    const blank = await mcp.call(4, 'tools/call', { name: 'wait_for', arguments: { description: ' ', check: 'file-exists x' } });
    assert.equal(blank.result.isError, true);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('link: listed with its schema for every run; calls post to the link route; refusals and blank refs are tool errors', async () => {
  const board = await fakeBoard({ noReports: true });
  const mcp = startMcp(board.url);
  try {
    const tools = (await mcp.call(1, 'tools/list', {})).result.tools;
    const l = tools.find((t) => t.name === 'link');
    assert.deepEqual(l.inputSchema.required, ['kind', 'ref']);
    assert.deepEqual(l.inputSchema.properties.kind.enum, ['pr', 'test', 'doc', 'file', 'url', 'jira']);
    assert.deepEqual(l.inputSchema.properties.state.enum, ['pass', 'fail', 'pending']);
    for (const re of [/pull request you opened/, /test results/, /state is for test links only/, /read from GitHub/, /not duplicated/]) assert.match(l.description, re);
    const r = await mcp.call(2, 'tools/call', { name: 'link', arguments: { kind: 'test', ref: 'dbt build', label: '12 unit tests', state: 'pass' } });
    assert.deepEqual(r.result, { content: [{ type: 'text', text: 'Recorded: test link dbt build (12 unit tests), state pass.' }], isError: false });
    assert.deepEqual(board.calls.find((c) => c.url === '/api/delegate/link').body, { kind: 'test', ref: 'dbt build', label: '12 unit tests', state: 'pass' });
    const again = await mcp.call(3, 'tools/call', { name: 'link', arguments: { kind: 'test', ref: 'dbt build again' } });
    assert.match(again.result.content[0].text, /^Already on the ticket: test link dbt build/);
    const refused = await mcp.call(4, 'tools/call', { name: 'link', arguments: { kind: 'test', ref: 'x', state: 'maybe' } });
    assert.equal(refused.result.isError, true);
    assert.match(refused.result.content[0].text, /^link refused: state for a test link must be one of/);
    const before = board.calls.length;
    for (const [id, args] of [[5, { kind: 'pr', ref: '  ' }], [6, { kind: 'pr' }], [7, { kind: 'pr', ref: 42 }], [8, { kind: 'bogus', ref: 'x' }], [9, {}]]) {
      const bad = await mcp.call(id, 'tools/call', { name: 'link', arguments: args });
      assert.equal(bad.result.isError, true, JSON.stringify(args));
    }
    assert.equal(board.calls.length, before, 'a bad call never reaches the board');
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});
