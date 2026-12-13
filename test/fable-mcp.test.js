// test/fable-mcp.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'runner', 'mcp-server.js');
const OK = 'Request recorded. End your turn now with an UPDATE saying you are waiting for Chris to approve Fable.';

// A stand-in board: says how deep the caller is, and answers the fable route.
async function fakeBoard({ depth, refuse = '' } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      const send = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/delegate/reports') return send(200, { caller: { run_id: 1, agent: 'CEO', ...(depth === undefined ? {} : { depth }) }, reports: [] });
      if (req.url === '/api/delegate/fable' && req.method === 'POST') return refuse ? send(400, { error: refuse }) : send(200, { id: 3, message: OK });
      send(404, { error: 'no route' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

function startMcp(url) {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, DELEGATE_URL: url, DELEGATE_TOKEN: 'tok', DELEGATE_POLL_MS: '20' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id); });
  const call = (id, method, params) => new Promise((res) => { waiting.set(id, res); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  return { child, call, exited: new Promise((res) => child.on('exit', res)) };
}
const names = async (mcp) => (await mcp.call(1, 'tools/list', {})).result.tools.map((t) => t.name);

test('a root run (depth 0) is offered request_fable after wait_for and link; its description says Chris decides and to end the turn', async () => {
  const board = await fakeBoard({ depth: 0 });
  const mcp = startMcp(board.url);
  try {
    const tools = (await mcp.call(1, 'tools/list', {})).result.tools;
    assert.deepEqual(tools.map((t) => t.name), ['wait_for', 'link', 'request_fable', 'propose_subtasks']);
    const t = tools[2];
    assert.deepEqual(t.inputSchema.required, ['reason']);
    assert.match(t.description, /Chris decides/);
    assert.match(t.description, /END YOUR TURN/);
    assert.match(t.description, /4 times/);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('a delegated run (depth 1), or a caller the board did not describe, is not offered the tool', async () => {
  for (const depth of [1, undefined]) {
    const board = await fakeBoard({ depth });
    const mcp = startMcp(board.url);
    try { assert.deepEqual(await names(mcp), ['wait_for', 'link']); } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
  }
});

test('a call sends the reason to the board and returns its message; a refusal comes back as an error result', async () => {
  const board = await fakeBoard({ depth: 0 });
  const mcp = startMcp(board.url);
  try {
    const r = await mcp.call(2, 'tools/call', { name: 'request_fable', arguments: { reason: 'Sonnet will not do: it keeps missing the fan-out.' } });
    assert.deepEqual(r.result, { content: [{ type: 'text', text: OK }], isError: false });
    assert.deepEqual(board.calls.filter((c) => c.url === '/api/delegate/fable').map((c) => [c.method, c.auth, c.body]), [['POST', 'Bearer tok', { reason: 'Sonnet will not do: it keeps missing the fan-out.' }]]);
    const blank = await mcp.call(3, 'tools/call', { name: 'request_fable', arguments: { reason: '   ' } });
    assert.equal(blank.result.isError, true);
    assert.match(blank.result.content[0].text, /request_fable needs a reason/);
    assert.equal(board.calls.filter((c) => c.url === '/api/delegate/fable').length, 1, 'a blank reason never reaches the board');
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
  const refusing = await fakeBoard({ depth: 0, refuse: 'Fable requests are switched off in Settings.' });
  const mcp2 = startMcp(refusing.url);
  try {
    const r = await mcp2.call(2, 'tools/call', { name: 'request_fable', arguments: { reason: 'long enough reason for the board to look at' } });
    assert.equal(r.result.isError, true);
    assert.equal(r.result.content[0].text, 'request_fable refused: Fable requests are switched off in Settings.');
  } finally { mcp2.child.stdin.end(); await mcp2.exited; await refusing.close(); }
});
