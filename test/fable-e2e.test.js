// test/fable-e2e.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createHandler } from '../src/http.js';
import { streamRun } from '../src/runner/sse.js';
import { setSetting } from '../src/settings.js';
import { all, get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';

const REASON = 'I tried three joins and Sonnet keeps dropping the late rows; Fable could reason through the fan-out in one pass.';

async function serve({ api, runner, db, token = '' }) {
  const server = http.createServer(createHandler({ api, token, onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }), delegateAuth: (t) => runner.callerFor(t) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  runner.baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { base: runner.baseUrl, close: () => new Promise((r) => server.close(r)) };
}
const reviewer = (db) => get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;

test('request_fable end to end: a root run asks, the ticket parks in In Review with a pending request, a comment and a notice', async () => {
  const { api, db, runner } = testApp();
  const notes = [];
  runner.notify = (n) => notes.push(n);
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Hard grain problem', area: 'work', agent_id: reviewer(db), status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `REQUEST_FABLE ${REASON}` });
    await ended(runner, r.id);
    const root = get(db, 'SELECT status, result FROM runs WHERE id = ?', r.id);
    assert.equal(root.status, 'done');
    assert.match(root.result, /^ASKED\. Request recorded\. End your turn now with an UPDATE saying you are waiting for Chris to approve Fable\./);
    const row = get(db, 'SELECT * FROM model_requests WHERE ticket_id = ?', t.id);
    assert.deepEqual([row.status, row.run_id, row.agent_id, row.from_model, row.reason], ['pending', r.id, reviewer(db), 'sonnet', REASON]);
    assert.equal(get(db, 'SELECT status FROM tickets WHERE id = ?', t.id).status, 'in_review');
    const thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
    assert.ok(thread.comments.some((c) => c.author === 'system' && c.body === `Fable requested by PR Reviewer (running on sonnet). Reason: ${REASON}`));
    assert.deepEqual(notes.filter((n) => n.title === 'Fable request').map((n) => [n.body, n.ticket_id]), [['Hard grain problem: PR Reviewer asks to use Fable', t.id]]);
    // the tool is a run-token route: the board token does not open it
    const res = await fetch(`${s.base}/api/delegate/fable`, { method: 'POST', headers: { authorization: 'Bearer boardtok', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
  } finally { await s.close(); }
});

test('a delegated run is not offered the tool, so a manager owns the decision to ask', async () => {
  const { api, db, runner } = testApp();
  const top = reviewer(db);
  run(db, "INSERT INTO agents (name, role, reports_to) VALUES ('Engineer', 'Builds it', ?)", top);
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Delegated', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `DELEGATE Engineer: REQUEST_FABLE ${REASON}` });
    await ended(runner, r.id);
    assert.equal(get(db, 'SELECT result FROM runs WHERE parent_run_id = ?', r.id).result, 'no request_fable tool');
    assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 0);
  } finally { await s.close(); }
});

test('request_fable is refused when switched off, then recorded once, then refused while that one is pending', async () => {
  const { api, db, runner } = testApp();
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Gate', area: 'work', agent_id: reviewer(db) });
    const ask = async () => { const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `REQUEST_FABLE ${REASON}` }); await ended(runner, r.id); return get(db, 'SELECT result FROM runs WHERE id = ?', r.id).result; };
    setSetting(db, 'fable_requests', '0');
    assert.match(await ask(), /^Could not ask\. request_fable refused: Fable requests are switched off in Settings/);
    assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 0);
    setSetting(db, 'fable_requests', '1');
    assert.match(await ask(), /^ASKED\. Request recorded\./);
    assert.match(await ask(), /^Could not ask\. request_fable refused: this ticket already has a pending Fable request/);
    assert.equal(get(db, 'SELECT count(*) n FROM model_requests').n, 1);
  } finally { await s.close(); }
});
const waitEnd = (runner, pick) => new Promise((res) => { const h = (ev) => { if (ev.kind === 'end' && pick(ev)) { runner.off('event', h); res(ev); } }; runner.on('event', h); });
const argvOf = (file) => JSON.parse(fs.readFileSync(file, 'utf8')).argv;
const modelOf = (argv) => argv[argv.indexOf('--model') + 1];
const askRaw = (db, ticketId) => Number(run(db, "INSERT INTO model_requests (ticket_id, reason, status) VALUES (?, 'a reason that is long enough', 'pending')", ticketId).lastInsertRowid);

test('approve: the same session resumes on fable for that run only, the next run is back on sonnet, and an approval is used once', async () => {
  const { api, db, runner, cfg } = testApp();
  setSetting(db, 'run_budget_usd', '2'); // a cap set by Chris: the card shows it
  const record = path.join(cfg.tmp, 'record.json');
  process.env.FAKE_CLAUDE_RECORD = record;
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Needs Fable', area: 'work', agent_id: reviewer(db), status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `REQUEST_FABLE ${REASON}` });
    await ended(runner, r.id);
    const [pending] = await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {});
    assert.deepEqual([pending.status, pending.can_decide, pending.cap_usd, pending.from_model, pending.agent_name], ['pending', true, 2, 'sonnet', 'PR Reviewer']);

    const resumed = waitEnd(runner, (ev) => ev.ticket_id === t.id);
    const res = await fetch(`${s.base}/api/model-requests/${pending.id}/decide`, { method: 'POST', headers: { authorization: 'Bearer boardtok', 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve', note: 'go on' }) });
    assert.equal(res.status, 200);
    const out = await res.json();
    await resumed;
    const [first, second] = all(db, 'SELECT * FROM runs WHERE ticket_id = ? ORDER BY id', t.id);
    assert.equal(second.id, out.resumed_run_id);
    assert.deepEqual([first.model, second.model], ['sonnet', 'fable']);
    assert.equal(second.session_id, first.session_id, 'the same session resumes');
    assert.match(second.prompt, new RegExp(`^Chris approved Fable for this run\\. Reason you gave: ${REASON}\\nChris adds: go on\\nCarry on\\.`));
    const rec = argvOf(record);
    assert.equal(modelOf(rec), 'fable');
    assert.ok(rec.includes('--resume'));
    assert.match(get(db, "SELECT body FROM comments WHERE run_id = ? AND author = 'system'", second.id).body, /^Chris approved Fable for this run\./);
    assert.equal(get(db, 'SELECT status FROM tickets WHERE id = ?', t.id).status, 'in_progress');
    const after = (await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {}))[0];
    assert.deepEqual([after.status, after.resumed_run_id, after.can_decide], ['approved', second.id, false]);

    // used once: the same click again is refused, and the next run is on the normal model
    await assert.rejects(api('POST', `/api/model-requests/${pending.id}/decide`, {}, { decision: 'approve' }), (e) => e.status === 409 && /already approved/.test(e.message));
    const third = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'carry on' });
    await ended(runner, third.id);
    assert.equal(get(db, 'SELECT model FROM runs WHERE id = ?', third.id).model, 'sonnet');
    assert.equal(modelOf(argvOf(record)), 'sonnet');
  } finally { delete process.env.FAKE_CLAUDE_RECORD; await s.close(); }
});

test('deny: the session resumes on the normal model and the note reaches the agent', async () => {
  const { api, db, runner, cfg } = testApp();
  const record = path.join(cfg.tmp, 'record.json');
  process.env.FAKE_CLAUDE_RECORD = record;
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Not worth it', area: 'work', agent_id: reviewer(db), status: 'in_progress' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `REQUEST_FABLE ${REASON}` });
    await ended(runner, r.id);
    const [pending] = await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {});
    const resumed = waitEnd(runner, (ev) => ev.ticket_id === t.id);
    const out = await api('POST', `/api/model-requests/${pending.id}/decide`, {}, { decision: 'deny', note: 'not worth the money' });
    await resumed;
    assert.equal(out.status, 'denied');
    const second = get(db, 'SELECT model, session_id, prompt FROM runs WHERE id = ?', out.resumed_run_id);
    assert.equal(second.model, 'sonnet');
    assert.equal(second.session_id, get(db, 'SELECT session_id FROM runs WHERE id = ?', r.id).session_id);
    assert.match(second.prompt, /^Chris denied the Fable request: not worth the money\. Carry on without it, or stop and say what blocks you\./);
    assert.equal(modelOf(argvOf(record)), 'sonnet');
  } finally { delete process.env.FAKE_CLAUDE_RECORD; await s.close(); }
});

test('Approve and Deny are refused while a run is active on the ticket, and the request stays pending', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Still running', area: 'work', agent_id: reviewer(db) });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const id = askRaw(db, t.id);
    assert.equal((await api('GET', '/api/model-requests', { ticket_id: String(t.id) }, {}))[0].can_decide, false);
    for (const decision of ['approve', 'deny']) await assert.rejects(api('POST', `/api/model-requests/${id}/decide`, {}, { decision }), (e) => e.status === 409 && /still finishing its turn/.test(e.message));
    assert.equal(get(db, 'SELECT status FROM model_requests WHERE id = ?', id).status, 'pending');
    const stopped = ended(runner, r.id);
    await api('POST', `/api/runs/${r.id}/stop`, {}, {});
    await stopped;
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('the decide route: unknown id is 404, a bad decision or ticket_id is 400, and a run token is refused with or without a board token', async () => {
  const { api, db, runner } = testApp();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  let open; let guarded;
  try {
    open = await serve({ api, runner, db, token: '' }); // standalone: no board token to hold back a run token. Served first so the held run gets a token (runs get one once the board is listening)
    const held = await api('POST', '/api/tickets', {}, { title: 'Held', area: 'work', agent_id: reviewer(db) });
    const r = await api('POST', `/api/tickets/${held.id}/runs`, {}, { text: 'hold' });
    const runToken = [...runner.tokens].find(([, rid]) => rid === r.id)[0];
    const other = await api('POST', '/api/tickets', {}, { title: 'Asked', area: 'work', agent_id: reviewer(db), status: 'in_review' });
    const id = askRaw(db, other.id);
    await assert.rejects(api('POST', '/api/model-requests/9999/decide', {}, { decision: 'deny' }), (e) => e.status === 404);
    await assert.rejects(api('POST', `/api/model-requests/${id}/decide`, {}, { decision: 'maybe' }), (e) => e.status === 400);
    await assert.rejects(api('GET', '/api/model-requests', { ticket_id: 'abc' }, {}), (e) => e.status === 400);
    await assert.rejects(api('POST', `/api/model-requests/${id}/decide`, {}, { decision: 'deny' }, { callerRunId: r.id }), (e) => e.status === 403);
    const post = (base, auth, rid = id) => fetch(`${base}/api/model-requests/${rid}/decide`, { method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) }, body: JSON.stringify({ decision: 'deny' }) });
    assert.equal((await post(open.base, `Bearer ${runToken}`)).status, 403); // with no board token set, the route itself refuses a run token by name
    await open.close(); open = null;
    guarded = await serve({ api, runner, db, token: 'boardtok' });
    assert.equal((await post(guarded.base, `Bearer ${runToken}`)).status, 403);
    assert.equal((await post(guarded.base, '')).status, 401);
    assert.equal((await post(guarded.base, 'Bearer boardtok', 9999)).status, 404, 'the board token passes the guard');
    assert.equal(get(db, 'SELECT status FROM model_requests WHERE id = ?', id).status, 'pending', 'nothing was decided');
    const stopped = ended(runner, r.id);
    await api('POST', `/api/runs/${r.id}/stop`, {}, {});
    await stopped;
  } finally { delete process.env.FAKE_CLAUDE_MODE; await open?.close(); await guarded?.close(); }
});
