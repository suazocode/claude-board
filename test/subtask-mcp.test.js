// test/subtask-mcp.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'runner', 'mcp-server.js');
const OK = 'Proposal recorded. End your turn with an UPDATE saying you are waiting for Chris to approve the split.';

// A stand-in board: says how deep the caller is, and answers the subtasks route.
async function fakeBoard({ depth, refuse = '' } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      const send = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/delegate/reports') return send(200, { caller: { run_id: 1, agent: 'CEO', ...(depth === undefined ? {} : { depth }) }, reports: [] });
      if (req.url === '/api/delegate/subtasks' && req.method === 'POST') return refuse ? send(400, { error: refuse }) : send(200, { id: 3, message: OK });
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
const ITEMS = [{ title: 'Write the loader', body: 'Load it.', agent: 'QA', reason: 'Independent.' }];

test('a root run (depth 0) is offered propose_subtasks after request_fable; its description says Chris approves and to end the turn', async () => {
  const board = await fakeBoard({ depth: 0 });
  const mcp = startMcp(board.url);
  try {
    const tools = (await mcp.call(1, 'tools/list', {})).result.tools;
    assert.deepEqual(tools.map((t) => t.name), ['wait_for', 'link', 'request_fable', 'propose_subtasks']);
    const t = tools[3];
    assert.deepEqual(t.inputSchema.required, ['items']);
    assert.deepEqual(t.inputSchema.properties.items.items.required, ['title', 'reason']);
    for (const re of [/Chris approves/, /nothing is created until he does/, /1 to 8 items/, /END YOUR TURN/, /cannot be split again/]) assert.match(t.description, re);
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
});

test('a delegated run (depth 1), or a caller the board did not describe, is not offered the tool', async () => {
  for (const depth of [1, undefined]) {
    const board = await fakeBoard({ depth });
    const mcp = startMcp(board.url);
    try { assert.deepEqual(await names(mcp), ['wait_for', 'link']); } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
  }
});

test('a call sends the items to the board and returns its message; a refusal and an empty call come back as error results', async () => {
  const board = await fakeBoard({ depth: 0 });
  const mcp = startMcp(board.url);
  try {
    const r = await mcp.call(2, 'tools/call', { name: 'propose_subtasks', arguments: { items: ITEMS } });
    assert.deepEqual(r.result, { content: [{ type: 'text', text: OK }], isError: false });
    assert.deepEqual(board.calls.filter((c) => c.url === '/api/delegate/subtasks').map((c) => [c.method, c.auth, c.body]), [['POST', 'Bearer tok', { items: ITEMS }]]);
    for (const args of [{}, { items: [] }, { items: 'x' }]) {
      const blank = await mcp.call(3, 'tools/call', { name: 'propose_subtasks', arguments: args });
      assert.equal(blank.result.isError, true);
      assert.match(blank.result.content[0].text, /propose_subtasks needs items/);
    }
    assert.equal(board.calls.filter((c) => c.url === '/api/delegate/subtasks').length, 1, 'an empty call never reaches the board');
  } finally { mcp.child.stdin.end(); await mcp.exited; await board.close(); }
  const refusing = await fakeBoard({ depth: 0, refuse: 'Subtask proposals are switched off in Settings.' });
  const mcp2 = startMcp(refusing.url);
  try {
    const r = await mcp2.call(2, 'tools/call', { name: 'propose_subtasks', arguments: { items: ITEMS } });
    assert.equal(r.result.isError, true);
    assert.equal(r.result.content[0].text, 'propose_subtasks refused: Subtask proposals are switched off in Settings.');
  } finally { mcp2.child.stdin.end(); await mcp2.exited; await refusing.close(); }
});
