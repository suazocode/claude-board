import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHandler } from '../src/http.js';
import { streamRun } from '../src/runner/sse.js';
import { all, get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';

async function serve({ api, runner, db, token = '' }) {
  const server = http.createServer(createHandler({ api, token, onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }), delegateAuth: (t) => runner.callerFor(t) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  runner.baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { base: runner.baseUrl, close: () => new Promise((r) => server.close(r)) };
}

test('two-level delegation over HTTP: CEO -> Engineer -> Tester; thread and stream show the chain; delegate routes need a run token', async () => {
  const { api, db, runner } = testApp();
  // Org: CEO -> Engineer -> Tester (seedAgents has no reporting lines; build a small one)
  const ceo = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id; // any seed agent as the top
  run(db, "INSERT INTO agents (name, role, reports_to, default_model) VALUES ('Engineer', 'Builds it', ?, 'sonnet')", ceo);
  const eng = get(db, 'SELECT id FROM agents WHERE name = ?', 'Engineer').id;
  run(db, "INSERT INTO agents (name, role, reports_to, default_model) VALUES ('Tester', 'Runs tests', ?, 'haiku')", eng);
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Chain', area: 'work', agent_id: ceo });
    // the delegate routes refuse the board token and no token
    for (const auth of ['', 'Bearer boardtok']) {
      const res = await fetch(`${s.base}/api/delegate/reports`, { headers: auth ? { authorization: auth } : {} });
      assert.equal(res.status, 401);
    }
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'DELEGATE Engineer: DELEGATE Tester: run it' });
    const finished = ended(runner, r.id); // register before the stream drains, or the end event is missed
    // the root stream carries child events while it runs
    const sse = await fetch(`${s.base}/api/runs/${r.id}/stream?token=boardtok`).then((x) => x.text());
    const childEvents = sse.split('\n\n').filter((b) => b.startsWith('event: child')).map((b) => JSON.parse(b.split('\n')[1].slice(6)).child);
    await finished;
    const runs = all(db, 'SELECT id, agent_id, parent_run_id, root_run_id, depth, task, status FROM runs ORDER BY id');
    assert.equal(runs.length, 3);
    const [root, child, grand] = runs;
    assert.deepEqual([root.depth, child.depth, grand.depth], [0, 1, 2]);
    assert.deepEqual([child.parent_run_id, grand.parent_run_id], [root.id, child.id]);
    assert.ok(runs.every((x) => x.root_run_id === root.id && x.status === 'done'));
    assert.deepEqual([child.task, grand.task], ['DELEGATE Tester: run it', 'run it']);
    assert.ok(childEvents.length >= 2 && childEvents.some((c) => c.id === child.id && c.status === 'done'), JSON.stringify(childEvents));
    assert.ok(childEvents.some((c) => c.id === grand.id), 'grandchild events reach the root stream too');
    // the thread exposes the chain fields
    const thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
    const byId = Object.fromEntries(thread.runs.map((x) => [x.id, x]));
    assert.deepEqual([byId[grand.id].parent_run_id, byId[grand.id].depth, byId[grand.id].agent_name, byId[grand.id].task], [child.id, 2, 'Tester', 'run it']);
    assert.deepEqual(thread.comments.filter((c) => c.author === 'claude').map((c) => c.run_id), [grand.id, child.id, root.id]);
    assert.match(thread.comments.find((c) => c.run_id === root.id && c.author === 'claude').body, /Delegated to Engineer\. Reply: Delegated to Tester\. Reply: Hello world/);
    // a child's status route is only readable by its own parent (the token for a finished run is gone anyway)
    assert.equal(runner.tokens.size, 0);
    // only the root run writes the recap into the ticket; the child runs' replies go to their parents
    assert.equal(get(db, 'SELECT update_source FROM tickets WHERE id = ?', t.id).update_source, 'claude');
    assert.equal(all(db, "SELECT detail FROM ticket_events WHERE kind = 'recap'").length, 1);
  } finally { await s.close(); }
});

test('delete ticket stops the whole chain; agents report running; stop route stops children', async () => {
  const { api, db, runner } = testApp();
  const top = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  run(db, "INSERT INTO agents (name, reports_to) VALUES ('Engineer', ?)", top);
  const s = await serve({ api, runner, db });
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Chain', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const c = runner.startChild({ parentRunId: r.id, agent: 'Engineer', task: 'hold too' });
    const agents = await api('GET', '/api/agents', {}, {});
    assert.deepEqual(agents.filter((a) => a.running).map((a) => a.name).sort(), ['Engineer', 'PR Reviewer']);
    const tree = await api('GET', '/api/agents/tree', {}, {});
    const find = (nodes, name) => { for (const n of nodes) { if (n.name === name) return n; const hit = find(n.children, name); if (hit) return hit; } return null; };
    assert.equal(find(tree, 'Engineer').running, true);
    assert.equal((await api('POST', `/api/runs/${r.id}/stop`, {}, {})).stopped, true);
    await Promise.all([ended(runner, r.id), ended(runner, c.id)]);
    assert.deepEqual(all(db, 'SELECT status FROM runs ORDER BY id').map((x) => x.status), ['stopped', 'stopped']);
    const r2 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const c2 = runner.startChild({ parentRunId: r2.id, agent: 'Engineer', task: 'hold too' });
    await api('DELETE', `/api/tickets/${t.id}`, {}, {});
    const ends = await Promise.all([ended(runner, r2.id), ended(runner, c2.id)]);
    assert.ok(ends.every((e) => e.error === 'ticket deleted'));
    assert.deepEqual(runner.runningTicketIds(), []);
    assert.equal((await api('GET', '/api/agents', {}, {})).some((a) => a.running), false);
  } finally { delete process.env.FAKE_CLAUDE_MODE; await s.close(); }
});

test('run tokens open only the delegate routes, only for their own children, and only as a Bearer', async () => {
  const { api, db, runner } = testApp();
  const top = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  run(db, "INSERT INTO agents (name, reports_to) VALUES ('Engineer', ?)", top);
  const eng = get(db, 'SELECT id FROM agents WHERE name = ?', 'Engineer').id;
  run(db, "INSERT INTO agents (name, reports_to) VALUES ('Tester', ?)", eng);
  const s = await serve({ api, runner, db, token: 'boardtok' });
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Tokens', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const c = runner.startChild({ parentRunId: r.id, agent: 'Engineer', task: 'hold too' });
    const g = runner.startChild({ parentRunId: c.id, agent: 'Tester', task: 'hold three' });
    const tokenOf = (id) => [...runner.tokens].find(([, rid]) => rid === id)[0];
    const [rootTok, childTok] = [tokenOf(r.id), tokenOf(c.id)];
    const get_ = (path, auth) => fetch(`${s.base}${path}`, { headers: { authorization: auth } }).then((x) => x.status);
    assert.equal(await get_('/api/tickets', `Bearer ${rootTok}`), 401); // a run token is not the board token
    assert.equal(await get_(`/api/delegate/runs/${g.id}`, `Bearer ${rootTok}`), 404); // a grandchild is not the root's direct child
    assert.equal(await get_(`/api/delegate/runs/${r.id}`, `Bearer ${childTok}`), 404); // nor can a child read its parent
    assert.equal(await get_(`/api/delegate/runs/${c.id}`, `Bearer ${rootTok}`), 200);
    assert.equal(await get_('/api/delegate/reports', rootTok), 401); // no Bearer prefix
    runner.stopAll();
  } finally { delete process.env.FAKE_CLAUDE_MODE; await s.close(); }
});

test('a stream opened mid-chain replays the children already started', async () => {
  const { api, db, runner } = testApp();
  const top = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  run(db, "INSERT INTO agents (name, reports_to) VALUES ('Engineer', ?)", top);
  const s = await serve({ api, runner, db });
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Chain', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const c = runner.startChild({ parentRunId: r.id, agent: 'Engineer', task: 'hold too' });
    const resp = await fetch(`${s.base}/api/runs/${r.id}/stream`);
    const reader = resp.body.getReader(); const dec = new TextDecoder();
    let buf = '';
    while (!/event: child/.test(buf)) { const { done, value } = await reader.read(); if (done) break; buf += dec.decode(value); }
    const ev = JSON.parse(buf.split('\n\n').find((b) => b.startsWith('event: child')).split('\n')[1].slice(6));
    assert.deepEqual([ev.replay, ev.child.id, ev.child.agent_name, ev.child.status, ev.child.task], [true, c.id, 'Engineer', 'running', 'hold too']);
    runner.stopAll();
    await reader.cancel();
  } finally { delete process.env.FAKE_CLAUDE_MODE; await s.close(); }
});

test('wait_for end to end: a root parks its ticket, the UI sees the watch, Check now passes it and the session resumes', async () => {
  const { api, db, runner, cfg, watch } = testApp();
  const agent = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id; // no reports: wait_for only
  const s = await serve({ api, runner, db, token: 'boardtok' });
  const flag = path.join(cfg.tmp, 'build.done');
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Long build', area: 'work', agent_id: agent });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: `WAIT_FOR the build :: file-exists ${flag}` });
    await ended(runner, r.id);
    const root = get(db, 'SELECT status, result FROM runs WHERE id = ?', r.id);
    assert.equal(root.status, 'done');
    assert.match(root.result, /^PARKED: waiting\. Watching "the build" \(watch #1\): the board runs `file-exists .*build\.done` every 30 s/);
    assert.match(root.result, /End your turn now/);
    const [w] = await api('GET', `/api/tickets/${t.id}/watches`, {}, {});
    assert.deepEqual([w.state, w.run_id, w.agent_id, w.every_s, w.description], ['waiting', r.id, agent, 30, 'the build']);
    const board = await api('GET', '/api/board', {}, {});
    assert.equal(Object.values(board.columns).flat().find((x) => x.id === t.id).watching, 1);
    const thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
    assert.equal(thread.watches.length, 1);
    assert.ok(thread.comments.some((c) => c.author === 'system' && c.body === 'Parked: waiting for the build. The board checks every 30 s.'));
    // not done yet: stays waiting
    let row = await api('POST', `/api/watches/${w.id}/check`, {}, {});
    assert.deepEqual([row.state, row.checks], ['waiting', 1]);
    fs.writeFileSync(flag, '');
    const resumed = new Promise((res) => runner.on('event', (ev) => { if (ev.kind === 'end' && ev.ticket_id === t.id && ev.run_id !== r.id) res(ev); }));
    row = await api('POST', `/api/watches/${w.id}/check`, {}, {});
    assert.equal(row.state, 'passed');
    await resumed;
    const next = get(db, 'SELECT session_id, prompt FROM runs WHERE id > ? AND parent_run_id IS NULL', r.id);
    assert.equal(next.session_id, get(db, 'SELECT session_id FROM runs WHERE id = ?', r.id).session_id, 'the same session resumes');
    assert.match(next.prompt, /^The board's check passed: the build\. It took 2 checks over \d+ s\./);
    assert.equal(Object.values((await api('GET', '/api/board', {}, {})).columns).flat().find((x) => x.id === t.id).watching, 0);
    await assert.rejects(api('POST', `/api/watches/${w.id}/cancel`, {}, {}), /passed, not waiting/);
    // the watch route needs a run token: the board token does not open it
    const res = await fetch(`${s.base}/api/delegate/watch`, { method: 'POST', headers: { authorization: 'Bearer boardtok', 'content-type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 401);
  } finally { await s.close(); }
});

test('wait_for from a delegated child parks the root; refused checks come back as tool errors', async () => {
  const { api, db, runner } = testApp();
  const top = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  run(db, "INSERT INTO agents (name, role, reports_to) VALUES ('QA', 'Tests it', ?)", top);
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Parked by QA', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'DELEGATE QA: WAIT_FOR ci :: gh-pr-checks 934 accelins/data-domain-policy' });
    await ended(runner, r.id);
    const child = get(db, 'SELECT id, result FROM runs WHERE parent_run_id = ?', r.id);
    assert.match(child.result, /^PARKED: waiting\. .*Parked\. Finish now with a short status that starts with "PARKED:"/s);
    assert.match(get(db, 'SELECT result FROM runs WHERE id = ?', r.id).result, /Reply: PARKED: waiting/);
    const w = get(db, 'SELECT run_id, agent_id, ticket_id FROM watches');
    assert.deepEqual({ ...w }, { run_id: r.id, agent_id: top, ticket_id: t.id }, 'the root run is the one that resumes');
    const r2 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'WAIT_FOR cleanup :: ls; rm -rf /' });
    await ended(runner, r2.id);
    assert.match(get(db, 'SELECT result FROM runs WHERE id = ?', r2.id).result, /^Could not park\. wait_for refused: check refused: "ls;" is not a check type/);
    assert.equal(get(db, 'SELECT count(*) n FROM watches').n, 1);
  } finally { await s.close(); }
});

const tool = (res) => get(res.db, 'SELECT result FROM runs WHERE id = ?', res.id).result;

test('link tool: a root run records a test result and a PR (state ignored) on its ticket, source claude', async () => {
  const { api, db, runner } = testApp();
  const agent = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Links', area: 'work', agent_id: agent });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK test :: dbt build :: 12 unit tests :: pass' });
    await ended(runner, r.id);
    assert.match(tool({ db, id: r.id }), /^LINKED\. Recorded: test link dbt build \(12 unit tests\), state pass\./);
    const r2 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK pr :: https://github.com/a/b/pull/1/files :: Fix :: pass' });
    await ended(runner, r2.id);
    const links = (await api('GET', `/api/tickets/${t.id}/links`, {}, {})).map((l) => [l.kind, l.ref, l.label, l.state, l.source]);
    assert.deepEqual(links, [['test', 'dbt build', '12 unit tests', 'pass', 'claude'], ['pr', 'https://github.com/a/b/pull/1', 'Fix', '', 'claude']]);
    // the same link again is returned, not duplicated
    const r3 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK test :: dbt build' });
    await ended(runner, r3.id);
    assert.match(tool({ db, id: r3.id }), /Already on the ticket/);
    assert.equal((await api('GET', `/api/tickets/${t.id}/links`, {}, {})).length, 2);
    // ...but an agent's own test link takes the new outcome, so pending can become pass or fail
    const r4 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK test :: dbt build :: 12 unit tests :: fail' });
    await ended(runner, r4.id);
    const after = await api('GET', `/api/tickets/${t.id}/links`, {}, {});
    assert.equal(after.length, 2);
    assert.equal(after.find((l) => l.kind === 'test').state, 'fail');
  } finally { await s.close(); }
});

test('link tool: a test link made by hand keeps the state you set when an agent records it again', async () => {
  const { api, db, runner } = testApp();
  const agent = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Links', area: 'work', agent_id: agent });
    await api('POST', `/api/tickets/${t.id}/links`, {}, { kind: 'test', ref: 'dbt build', state: 'pass' });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK test :: dbt build :: x :: fail' });
    await ended(runner, r.id);
    assert.equal((await api('GET', `/api/tickets/${t.id}/links`, {}, {}))[0].state, 'pass');
  } finally { await s.close(); }
});

test('link tool: a child run records on the ROOT ticket; a bad test state is a tool error and stores nothing', async () => {
  const { api, db, runner } = testApp();
  const top = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  run(db, "INSERT INTO agents (name, role, reports_to) VALUES ('QA', 'Tests it', ?)", top);
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Child links', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'DELEGATE QA: LINK pr :: https://github.com/a/b/pull/9' });
    await ended(runner, r.id);
    assert.deepEqual((await api('GET', `/api/tickets/${t.id}/links`, {}, {})).map((l) => [l.kind, l.ref, l.source]), [['pr', 'https://github.com/a/b/pull/9', 'claude']]);
    const bad = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK test :: x :: y :: maybe' });
    await ended(runner, bad.id);
    assert.match(tool({ db, id: bad.id }), /^Could not link\. link refused: state for a test link must be one of pass, fail, pending/);
    const worse = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK url :: javascript:alert(1)' });
    await ended(runner, worse.id);
    assert.match(tool({ db, id: worse.id }), /^Could not link\. link refused: .*http/);
    assert.equal((await api('GET', `/api/tickets/${t.id}/links`, {}, {})).length, 1);
  } finally { await s.close(); }
});

test('link route: the board token is refused (401), and an agent may record at most 30 links per ticket', async () => {
  const { api, db, runner } = testApp();
  const agent = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  const s = await serve({ api, runner, db, token: 'boardtok' });
  try {
    const res = await fetch(`${s.base}/api/delegate/link`, { method: 'POST', headers: { authorization: 'Bearer boardtok', 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'url', ref: 'https://x.io' }) });
    assert.equal(res.status, 401);
    const t = await api('POST', '/api/tickets', {}, { title: 'Spam', area: 'work', agent_id: agent });
    for (let i = 1; i <= 30; i++) run(db, "INSERT INTO links (ticket_id, kind, ref, source) VALUES (?, 'url', ?, 'claude')", t.id, `https://example.com/${i}`);
    run(db, "INSERT INTO links (ticket_id, kind, ref, source) VALUES (?, 'url', 'https://example.com/mine', 'you')", t.id); // hand-added links do not count
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK url :: https://example.com/31' });
    await ended(runner, r.id);
    assert.match(tool({ db, id: r.id }), /^Could not link\. link refused: this ticket already has 30 links recorded by agents/);
    assert.equal(get(db, 'SELECT COUNT(*) n FROM links WHERE ticket_id = ?', t.id).n, 31);
    const r2 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK url :: https://example.com/7' }); // already there: returned, not refused
    await ended(runner, r2.id);
    assert.match(tool({ db, id: r2.id }), /^LINKED\. Already on the ticket/);
  } finally { await s.close(); }
});

test('link tool: a link you removed is not added again by an agent, and your hand edit of a test result is not overwritten', async () => {
  const { api, db, runner } = testApp();
  const agent = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  const s = await serve({ api, runner, db });
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'Hand edits', area: 'work', agent_id: agent });
    const a = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK test :: suite :: nightly :: pending' });
    await ended(runner, a.id);
    const [link] = await api('GET', `/api/tickets/${t.id}/links`, {}, {});
    assert.equal(link.state, 'pending');
    await api('PATCH', `/api/links/${link.id}`, {}, { state: 'fail' }); // you set it by hand
    const b = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK test :: suite :: nightly :: pass' });
    await ended(runner, b.id);
    assert.equal((await api('GET', `/api/tickets/${t.id}/links`, {}, {}))[0].state, 'fail');
    // delete it, and the agent may not record it again
    await api('DELETE', `/api/links/${link.id}`, {}, {});
    const c = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'LINK test :: suite :: nightly :: pass' });
    await ended(runner, c.id);
    assert.match(tool({ db, id: c.id }), /^Could not link\. link refused: you removed this link from the ticket; it is not added again/);
    assert.equal((await api('GET', `/api/tickets/${t.id}/links`, {}, {})).length, 0);
  } finally { await s.close(); }
});
