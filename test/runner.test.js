import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all } from '../src/db.js';
import { Runner, RunRefused } from '../src/runner/runner.js';
import { DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL, SUBTASKS_TOOL } from '../src/runner/mcp-config.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-claude');

function setup() {
  process.env.CLAUDE_BOARD_TOKEN = 'secret'; process.env.ELECTRON_RUN_AS_NODE = '1';
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cb-run-'));
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db);
  const gitRoot = path.join(tmp, 'git'); fs.mkdirSync(path.join(gitRoot, 'repo-a'), { recursive: true });
  const cfg = { gitRoot, workspaceRoot: path.join(tmp, 'workspaces'), mcpDir: path.join(tmp, 'mcp'), delegatePollMs: 30 };
  run(db, "INSERT INTO agents (name, role, system_prompt, skills, allowed_tools, default_model, permission_mode, max_budget_usd) VALUES ('Engineer', 'Builds it', 'You are the Engineer.', '[\"tdd\"]', '[\"Read\",\"Bash(git *)\"]', 'opus', 'acceptEdits', 1.5)");
  run(db, "INSERT INTO agents (name) VALUES ('CEO')");
  run(db, "INSERT INTO agents (name, role, default_model, reports_to, max_budget_usd) VALUES ('Tester', 'Runs tests', 'haiku', 1, 0.5)");
  run(db, "INSERT INTO tickets (title, body, repo, agent_id) VALUES ('Fix the mart', 'Rows double.', 'repo-a', 1)");
  run(db, "INSERT INTO tickets (title) VALUES ('No repo, no agent')");
  const notes = [];
  const runner = new Runner({ db, cfg, bin: FAKE, notify: (n) => notes.push(n) });
  const record = path.join(tmp, 'record.json');
  process.env.FAKE_CLAUDE_RECORD = record;
  return { db, cfg, runner, notes, record, tmp };
}
const ended = (runner, id) => new Promise((res) => runner.on('event', (ev) => { if (ev.run_id === id && ev.kind === 'end') res(ev); }));
const events = (runner) => { const list = []; runner.on('event', (ev) => list.push(ev)); return list; };

test('a first run spawns claude with the agent settings, streams, and saves the result', async () => {
  const { db, runner, notes, record } = setup();
  const seen = events(runner);
  delete process.env.FAKE_CLAUDE_MODE;
  const r = runner.start({ ticketId: 1, text: 'Start with the unit test.' });
  assert.equal(r.resume, false);
  assert.match(r.session_id, /^[0-9a-f-]{36}$/);
  assert.equal(r.model, 'opus');
  assert.ok(r.cwd.endsWith('/git/repo-a'));
  assert.deepEqual(runner.runningTicketIds(), [1]);
  const end = await ended(runner, r.id);
  assert.equal(end.status, 'done');
  const rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.ok(rec.argv.includes('--session-id') && rec.argv.includes(r.session_id));
  assert.ok(rec.argv.includes('--append-system-prompt=You are the Engineer.'));
  assert.ok(rec.argv.includes('--max-budget-usd') && rec.argv[rec.argv.indexOf('--max-budget-usd') + 1] === '1.5');
  assert.ok(rec.argv.includes('--permission-mode') && rec.argv[rec.argv.indexOf('--permission-mode') + 1] === 'acceptEdits');
  assert.deepEqual(rec.argv.slice(rec.argv.indexOf('--allowedTools') + 1), ['Read', 'Bash(git *)']);
  assert.match(rec.prompt, /^# Ticket #1: Fix the mart/);
  assert.match(rec.prompt, /Chris says:\nStart with the unit test\./);
  assert.equal(rec.cwd, r.cwd);
  assert.ok(rec.env.PATH.split(':').includes('/opt/homebrew/bin'));
  assert.equal(Object.keys(rec.env).some((k) => /^(CLAUDECODE$|CLAUDE_CODE_|CLAUDE_BOARD_|ELECTRON_)/.test(k)), false);
  const kinds = seen.filter((e) => e.run_id === r.id).map((e) => e.kind);
  assert.deepEqual(kinds, ['init', 'tool', 'text', 'text', 'result', 'end']);
  const row = get(db, 'SELECT * FROM runs WHERE id = ?', r.id);
  assert.deepEqual([row.status, row.cost_usd, row.exit_code, row.session_id === r.session_id], ['done', 0.0123, 0, true]);
  assert.match(row.result, /UPDATE:/);
  const comments = all(db, 'SELECT author, body, run_id FROM comments WHERE ticket_id = 1 ORDER BY id');
  assert.deepEqual(comments.map((c) => c.author), ['you', 'claude']);
  assert.equal(comments[0].body, 'Start with the unit test.');
  assert.match(comments[1].body, /^Hello world/);
  assert.equal(comments[1].run_id, r.id);
  assert.equal(all(db, "SELECT kind FROM ticket_events WHERE ticket_id = 1 AND kind = 'run'").length, 2);
  assert.deepEqual(notes.map((n) => n.title), ['Run finished']);
  assert.deepEqual(runner.runningTicketIds(), []);
});

test('a second run for the same ticket and agent resumes the session with a short prompt', async () => {
  const { runner, record } = setup();
  const first = runner.start({ ticketId: 1, text: 'one' });
  await ended(runner, first.id);
  const second = runner.start({ ticketId: 1, text: 'two' });
  assert.equal(second.resume, true);
  assert.equal(second.session_id, first.session_id);
  await ended(runner, second.id);
  const rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.ok(rec.argv.includes('--resume') && rec.argv[rec.argv.indexOf('--resume') + 1] === first.session_id);
  assert.equal(rec.argv.includes('--session-id'), false);
  assert.match(rec.prompt, /^two\nPublishing is allowed on this task now/);
  assert.equal(rec.prompt.includes('# Ticket'), false);
});

test('a resumed run includes comments added by hand between runs, not the earlier run messages', async () => {
  const { db, runner, record } = setup();
  const first = runner.start({ ticketId: 1, text: 'one' });
  await ended(runner, first.id);
  run(db, "INSERT INTO comments (ticket_id, author, body) VALUES (1, 'you', 'typed between runs')");
  const second = runner.start({ ticketId: 1, text: 'two' });
  await ended(runner, second.id);
  const rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.match(rec.prompt, /^Added to the thread since your last run:\n- you: typed between runs\n\ntwo\nPublishing is allowed/);
  assert.equal(rec.prompt.includes('- you: one'), false);
  // nothing new: back to the short prompt
  const third = runner.start({ ticketId: 1, text: 'three' });
  await ended(runner, third.id);
  assert.match(JSON.parse(fs.readFileSync(record, 'utf8')).prompt, /^three\nPublishing is allowed/);
});

test('stop takes the child\'s own children with it (process group)', async () => {
  const { runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'tree';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    const pid = await new Promise((res) => runner.on('event', (ev) => { const m = ev.run_id === r.id && ev.kind === 'text' && /grandchild (\d+)/.exec(ev.text); if (m) res(Number(m[1])); }));
    assert.doesNotThrow(() => process.kill(pid, 0), 'grandchild should be alive before stop');
    runner.stop(r.id);
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'stopped');
    const gone = async () => { for (let i = 0; i < 50; i++) { try { process.kill(pid, 0); } catch { return true; } await new Promise((s) => setTimeout(s, 20)); } return false; };
    assert.equal(await gone(), true, 'grandchild should be dead after stop');
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('no agent on the ticket means the CEO runs it; no repo means a workspace folder is created', async () => {
  const { runner, cfg } = setup();
  const r = runner.start({ ticketId: 2 });
  assert.equal(r.agent_id, 2);
  assert.equal(r.cwd, path.join(cfg.workspaceRoot, 'ticket-2'));
  assert.ok(fs.existsSync(r.cwd));
  await ended(runner, r.id);
});

test('a failed run is recorded with the CLI error and a system comment', async () => {
  const { db, runner, notes } = setup();
  process.env.FAKE_CLAUDE_MODE = 'fail';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'failed');
    const row = get(db, 'SELECT * FROM runs WHERE id = ?', r.id);
    assert.deepEqual([row.status, row.error, row.exit_code], ['failed', 'budget exceeded', 1]);
    assert.equal(row.result, 'Hello world'); // streamed text kept for the record
    const last = get(db, 'SELECT author, body FROM comments WHERE ticket_id = 1 ORDER BY id DESC LIMIT 1');
    assert.equal(last.author, 'system');
    assert.match(last.body, /^Run failed: budget exceeded/);
    assert.equal(notes[0].title, 'Run failed');
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('stop kills the process and records stopped; a second run on a busy ticket is refused', async () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    assert.throws(() => runner.start({ ticketId: 1, text: 'again' }), /already in progress/);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(runner.stop(r.id), true);
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'stopped');
    assert.equal(get(db, 'SELECT status FROM runs WHERE id = ?', r.id).status, 'stopped');
    assert.equal(runner.stop(r.id), false);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('policy failures are refused before any row or process exists', () => {
  const { db, runner } = setup();
  run(db, "UPDATE tickets SET cwd = '/etc' WHERE id = 1");
  assert.throws(() => runner.start({ ticketId: 1 }), /must be under/);
  run(db, "UPDATE tickets SET cwd = '' WHERE id = 1");
  run(db, "UPDATE agents SET allowed_tools = '[\"--dangerously-skip-permissions\"]' WHERE id = 1");
  assert.throws(() => runner.start({ ticketId: 1 }), /not accepted/);
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0);
  assert.throws(() => runner.start({ ticketId: 999 }), /ticket not found/);
  const noBin = new Runner({ db, cfg: { gitRoot: '/tmp', workspaceRoot: '/tmp' }, bin: '/nope/claude' });
  assert.throws(() => noBin.start({ ticketId: 2 }), /claude binary/);
});

test('a run that overruns the ceiling is killed and marked failed, keeping its streamed text', async () => {
  const { db, runner } = setup();
  runner.cfg.ceilingMs = 300;
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r = runner.start({ ticketId: 1, text: 'DRIP' }); // busy all along: only the ceiling can stop it
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'failed');
    const row = get(db, 'SELECT error, result FROM runs WHERE id = ?', r.id);
    assert.match(row.error, /^ran past the 0\.01 min ceiling$/);
    assert.match(row.result, /^\.+$/);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('the ceiling comes from run_timeout_min in minutes and says so', async () => {
  const { db, runner } = setup();
  run(db, "INSERT INTO settings (key, value) VALUES ('run_timeout_min', '0.005')"); // 0.3 s
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    await ended(runner, r.id);
    assert.equal(get(db, 'SELECT error FROM runs WHERE id = ?', r.id).error, 'ran past the 0.01 min ceiling');
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('a run with no output for the idle limit is killed; output keeps a busy run alive', async () => {
  const { db, runner } = setup();
  runner.cfg.idleMs = 250;
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const quiet = runner.start({ ticketId: 1, text: 'go' });
    const t0 = Date.now();
    const end = await ended(runner, quiet.id);
    assert.equal(end.status, 'failed');
    assert.ok(Date.now() - t0 >= 240);
    assert.equal(get(db, 'SELECT error FROM runs WHERE id = ?', quiet.id).error, 'no output for 0 min (idle limit)');
    const busy = runner.start({ ticketId: 1, text: 'DRIP' });
    await new Promise((res) => setTimeout(res, 600));
    assert.equal(runner.active.has(busy.id), true, 'still running after more than twice the idle limit');
    runner.stop(busy.id);
    assert.equal((await ended(runner, busy.id)).status, 'stopped');
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('the idle limit reads run_idle_min, and 0 turns it off', async () => {
  const { db, runner } = setup();
  run(db, "INSERT INTO settings (key, value) VALUES ('run_idle_min', '0.004')"); // 0.24 s
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    await ended(runner, r.id);
    assert.match(get(db, 'SELECT error FROM runs WHERE id = ?', r.id).error, /^no output for 0 min \(idle limit\)$/);
    run(db, "UPDATE settings SET value = '0' WHERE key = 'run_idle_min'");
    const off = runner.start({ ticketId: 1, text: 'go' });
    await new Promise((res) => setTimeout(res, 400));
    assert.equal(runner.active.has(off.id), true);
    runner.stop(off.id);
    await ended(runner, off.id);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('a silent root waiting on a busy child is not idle; once the child is gone the root goes idle', async () => {
  const { db, runner } = setup();
  runner.cfg.idleMs = 250;
  runner.baseUrl = 'http://127.0.0.1:1'; // never called: no run here delegates through MCP
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const root = runner.start({ ticketId: 1, text: 'hold' });
    const child = runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'DRIP' });
    await new Promise((res) => setTimeout(res, 600));
    assert.equal(runner.active.has(root.id), true, 'the child\'s output counts for the root');
    runner.stop(child.id);
    await ended(runner, child.id);
    const end = await ended(runner, root.id);
    assert.equal(end.status, 'failed');
    assert.match(get(db, 'SELECT error FROM runs WHERE id = ?', root.id).error, /idle limit/);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('deleting the ticket mid-run does not crash the runner', async () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    await new Promise((res) => setTimeout(res, 100));
    run(db, 'DELETE FROM tickets WHERE id = 1');
    runner.stop(r.id);
    const end = await ended(runner, r.id);
    assert.equal(end.error, 'ticket deleted');
    assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('a synchronous spawn failure closes the run row and rethrows', () => {
  const { db, cfg } = setup();
  const runner = new Runner({ db, cfg, bin: FAKE, spawnImpl: () => { throw new Error('boom'); } });
  assert.throws(() => runner.start({ ticketId: 1, text: 'go' }), /boom/);
  const row = get(db, 'SELECT status, error FROM runs ORDER BY id DESC LIMIT 1');
  assert.deepEqual([row.status, row.error], ['failed', 'boom']);
  assert.ok(get(db, "SELECT id FROM comments WHERE author = 'system'"));
});

test('the last stdout line is flushed even without a trailing newline', async () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'nonl';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'done');
    assert.equal(get(db, 'SELECT cost_usd FROM runs WHERE id = ?', r.id).cost_usd, 0.0123);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('pressing Run after a run limit continues the session; any other failure starts afresh', async () => {
  const { db, runner, record } = setup();
  runner.cfg.idleMs = 200;
  process.env.FAKE_CLAUDE_MODE = 'slow';
  let first;
  try {
    first = runner.start({ ticketId: 1, text: 'one' });
    await ended(runner, first.id);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
  assert.match(get(db, 'SELECT error FROM runs WHERE id = ?', first.id).error, /idle limit/);
  const second = runner.start({ ticketId: 1, text: 'two' });
  assert.equal(second.resume, true);
  assert.equal(second.session_id, first.session_id);
  await ended(runner, second.id);
  assert.equal(JSON.parse(fs.readFileSync(record, 'utf8')).argv[JSON.parse(fs.readFileSync(record, 'utf8')).argv.indexOf('--resume') + 1], first.session_id);
  // the ceiling counts too
  run(db, "UPDATE runs SET status = 'failed', error = 'ran past the 240 min ceiling' WHERE id = ?", second.id);
  assert.equal(runner.start({ ticketId: 1, text: 'three' }).resume, true);
  await new Promise((res) => runner.on('event', (ev) => { if (ev.kind === 'end' && ev.ticket_id === 1) res(); }));
  // ordinary failures never resume
  run(db, "UPDATE runs SET status = 'failed', error = 'budget exceeded'");
  assert.equal(runner.start({ ticketId: 1, text: 'four' }).resume, false);
  await new Promise((res) => runner.on('event', (ev) => { if (ev.kind === 'end' && ev.ticket_id === 1) res(); }));
});

test('a changed repo folder starts a fresh session instead of resuming', async () => {
  const { db, cfg, runner } = setup();
  const first = runner.start({ ticketId: 1, text: 'one' });
  await ended(runner, first.id);
  fs.mkdirSync(path.join(cfg.gitRoot, 'repo-b'));
  run(db, "UPDATE tickets SET repo = 'repo-b' WHERE id = 1");
  const second = runner.start({ ticketId: 1, text: 'two' });
  assert.equal(second.resume, false);
  assert.notEqual(second.session_id, first.session_id);
  await ended(runner, second.id);
});

test('a stored session id that is not a uuid is ignored; refusals are RunRefused', async () => {
  const { db, runner } = setup();
  const first = runner.start({ ticketId: 1, text: 'one' });
  await ended(runner, first.id);
  run(db, "UPDATE runs SET session_id = 'garbage' WHERE id = ?", first.id);
  const second = runner.start({ ticketId: 1, text: 'two' });
  assert.equal(second.resume, false);
  await ended(runner, second.id);
  assert.throws(() => runner.start({ ticketId: 999 }), RunRefused);
  run(db, "UPDATE tickets SET cwd = '/etc' WHERE id = 1");
  assert.throws(() => runner.start({ ticketId: 1 }), RunRefused);
});

test('a missing repo folder is refused and not created', () => {
  const { db, cfg, runner } = setup();
  run(db, "UPDATE tickets SET repo = 'missing-repo' WHERE id = 1");
  assert.throws(() => runner.start({ ticketId: 1 }), /repo folder not found/);
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0);
  assert.equal(fs.existsSync(path.join(cfg.gitRoot, 'missing-repo')), false);
});

test('budget: NULL inherits, 0 means no cap', async () => {
  const { db, runner, record } = setup();
  run(db, 'UPDATE agents SET max_budget_usd = 0 WHERE id = 1');
  run(db, "INSERT INTO settings (key, value) VALUES ('run_budget_usd', '5')");
  const a = runner.start({ ticketId: 1, text: 'x' });
  await ended(runner, a.id);
  assert.equal(JSON.parse(fs.readFileSync(record, 'utf8')).argv.includes('--max-budget-usd'), false);
  run(db, 'UPDATE agents SET max_budget_usd = NULL WHERE id = 1');
  const b = runner.start({ ticketId: 1, text: 'y' });
  await ended(runner, b.id);
  const argv = JSON.parse(fs.readFileSync(record, 'utf8')).argv;
  assert.equal(argv[argv.indexOf('--max-budget-usd') + 1], '5');
});

test('stopAll closes running rows immediately without notifying', () => {
  const { db, runner, notes } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    runner.stopAll();
    const row = get(db, 'SELECT status, error FROM runs WHERE id = ?', r.id);
    assert.deepEqual([row.status, row.error], ['stopped', 'board shut down']);
    assert.deepEqual(notes, []);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('a new Runner fails runs left running by a crash', () => {
  const { db, cfg } = setup();
  run(db, "INSERT INTO runs (ticket_id, agent_id, session_id, model, status, prompt, cwd) VALUES (1, 1, 's', 'opus', 'running', 'p', '/x')");
  new Runner({ db, cfg, bin: FAKE });
  const row = get(db, 'SELECT status, error, ended_at FROM runs WHERE id = 1');
  assert.deepEqual([row.status, row.error], ['failed', 'the board stopped while this run was in progress']);
  assert.ok(row.ended_at);
  assert.ok(get(db, "SELECT id FROM comments WHERE author = 'system' AND ticket_id = 1"));
});

// A loopback board for the MCP server to call: the runner's delegate routes in miniature.
function delegateBoard(runner) {
  const h = (req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const send = (s, o) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      const caller = runner.callerFor((req.headers.authorization || '').replace(/^Bearer /, ''));
      if (caller == null) return send(401, { error: 'unauthorized' });
      if (req.url === '/api/delegate/reports') return send(200, { caller: { run_id: caller }, reports: runner.reportsFor(caller).map(({ name, role }) => ({ name, role })) });
      if (req.url === '/api/delegate/runs' && req.method === 'POST') {
        try { const b = JSON.parse(body); const r = runner.startChild({ parentRunId: caller, agent: b.agent, task: b.task }); return send(200, { id: r.id }); }
        catch (e) { return send(e instanceof RunRefused ? 400 : 502, { error: e.message }); }
      }
      const m = req.url.match(/^\/api\/delegate\/runs\/(\d+)$/);
      if (m) { const r = get(runner.db, 'SELECT id, status, result, error, cost_usd, parent_run_id FROM runs WHERE id = ?', Number(m[1])); if (!r || r.parent_run_id !== caller) return send(404, { error: 'run not found' }); return send(200, { ...r, ended: r.status !== 'running' }); }
      send(404, { error: 'no route' });
    });
  };
  return new Promise((res) => { const s = http.createServer(h); s.listen(0, '127.0.0.1', () => { runner.baseUrl = `http://127.0.0.1:${s.address().port}`; res(() => new Promise((r) => s.close(r))); }); });
}

test('a run whose agent has reports gets both board tools; neither it nor a leaf run is strict, so both keep the user MCP servers', async () => {
  const { runner, record, cfg } = setup();
  const close = await delegateBoard(runner);
  try {
    const r = runner.start({ ticketId: 1, text: 'plain' }); // Engineer has one report (Tester)
    await ended(runner, r.id);
    const rec = JSON.parse(fs.readFileSync(record, 'utf8'));
    const i = rec.argv.indexOf('--mcp-config');
    assert.ok(i > 0 && rec.argv[i + 1].endsWith('.json'));
    assert.equal(rec.argv.includes('--strict-mcp-config'), false, 'a delegating run keeps the user-level connectors too');
    assert.ok(fs.existsSync(path.dirname(rec.argv[i + 1])) && !fs.existsSync(rec.argv[i + 1]), 'config file removed when the run ended');
    const cf = rec.argv[i + 1];
    assert.ok(!cf.startsWith(path.resolve(cfg.workspaceRoot) + path.sep) && !cf.startsWith(path.resolve(cfg.gitRoot) + path.sep), 'config is outside the run roots');
    assert.deepEqual(rec.argv.slice(rec.argv.indexOf('--allowedTools') + 1).slice(-5), [DELEGATE_TOOL, WAIT_TOOL, LINK_TOOL, FABLE_TOOL, SUBTASKS_TOOL]); // a root run may also ask for Fable and propose subtasks
    assert.match(rec.prompt, /delegate tool to: Tester \(Runs tests\)/);
    assert.equal(Object.keys(rec.env).some((k) => k.startsWith('DELEGATE_')), false, 'the token never reaches claude itself');
    assert.match(rec.env.MCP_TOOL_TIMEOUT, /^\d+$/, 'tool calls may last as long as the run');
    const leaf = runner.start({ ticketId: 2 }); // CEO has no reports
    await ended(runner, leaf.id);
    const rec2 = JSON.parse(fs.readFileSync(record, 'utf8'));
    const j = rec2.argv.indexOf('--mcp-config');
    assert.ok(j > 0 && rec2.argv[j + 1].endsWith('.json'), 'every run gets a config');
    assert.equal(rec2.argv.includes('--strict-mcp-config'), false, 'user-level MCP servers stay available');
    assert.deepEqual(rec2.argv.slice(rec2.argv.indexOf('--allowedTools') + 1), [WAIT_TOOL, LINK_TOOL, FABLE_TOOL, SUBTASKS_TOOL]);
    assert.match(rec2.env.MCP_TOOL_TIMEOUT, /^\d+$/);
    assert.equal(rec2.prompt.includes('delegate tool'), false);
    assert.match(rec2.prompt, /call the wait_for tool, then finish your turn/);
    assert.match(rec2.prompt, /record it with the link tool/);
    assert.equal(runner.tokens.size, 0);
  } finally { await close(); }
});

test('delegation end to end: parent asks, child runs on the same ticket and folder, reply returns, chain fields and events are recorded', async () => {
  const { db, runner, record, notes } = setup();
  const seen = events(runner);
  const close = await delegateBoard(runner);
  try {
    const r = runner.start({ ticketId: 1, text: 'DELEGATE Tester: run the suite' });
    const end = await ended(runner, r.id);
    assert.equal(end.status, 'done');
    const root = get(db, 'SELECT * FROM runs WHERE id = ?', r.id);
    assert.match(root.result, /^Delegated to Tester\. Reply: Hello world/);
    assert.deepEqual([root.root_run_id, root.depth, root.parent_run_id], [r.id, 0, null]);
    const child = get(db, 'SELECT * FROM runs WHERE parent_run_id = ?', r.id);
    assert.ok(child, 'child run row');
    assert.deepEqual([child.ticket_id, child.agent_id, child.root_run_id, child.depth, child.task, child.status, child.cwd, child.model], [1, 3, r.id, 1, 'run the suite', 'done', root.cwd, 'haiku']);
    assert.notEqual(child.session_id, root.session_id);
    const rec = JSON.parse(fs.readFileSync(record, 'utf8')); // the child wrote last
    assert.match(rec.prompt, /^# Task from Engineer on ticket #1: Fix the mart\nrun the suite/);
    const { MESSAGE_RULES, CHILD_MESSAGE_RULES } = await import('../src/runner/prompt.js');
    assert.ok(rec.prompt.includes(CHILD_MESSAGE_RULES('Engineer')), 'the delegated message carries the child rules, naming the manager');
    assert.equal(rec.prompt.includes(MESSAGE_RULES), false);
    assert.equal(rec.prompt.includes('UPDATE'), false);
    assert.equal(rec.argv.includes('--resume'), false);
    assert.equal(rec.argv[rec.argv.indexOf('--max-budget-usd') + 1], '0.5'); // the child's own cap, under the chain cap
    const mcp = JSON.parse(fs.readFileSync(`${record}.mcp`, 'utf8'));
    assert.deepEqual(mcp.tools[0].inputSchema.properties.agent.enum, ['Tester']);
    assert.equal(mcp.isError, false);
    // comments: Chris's message, the child's reply (run_id child), the parent's result (run_id root)
    const comments = all(db, 'SELECT author, run_id, body FROM comments WHERE ticket_id = 1 ORDER BY id');
    assert.deepEqual(comments.map((c) => [c.author, c.run_id]), [['you', r.id], ['claude', child.id], ['claude', r.id]]);
    // child events on the root stream: started, then done
    const kids = seen.filter((e) => e.kind === 'child');
    assert.deepEqual(kids.map((e) => [e.run_id, e.child.id, e.child.status, e.child.agent_name]), [[r.id, child.id, 'running', 'Tester'], [r.id, child.id, 'done', 'Tester']]);
    assert.equal(kids[1].child.cost_usd, 0.0123);
    assert.deepEqual(notes.map((n) => n.title), ['Run finished']); // one notification, for the root only
    assert.match(all(db, "SELECT detail FROM ticket_events WHERE ticket_id = 1 AND kind = 'run'").map((e) => e.detail).join('\n'), /Engineer delegated to Tester \(haiku\)/);
    assert.equal(runner.tokens.size, 0, 'tokens dropped when runs end');
  } finally { await close(); }
});

test('refusals: not a report, limits, delegation off; each comes back to the parent as a tool error, not a crash', async () => {
  const { db, runner, record } = setup();
  const close = await delegateBoard(runner);
  try {
    const r = runner.start({ ticketId: 1, text: 'DELEGATE CEO: do it' }); // CEO is not Engineer's report
    await ended(runner, r.id);
    let mcp = JSON.parse(fs.readFileSync(`${record}.mcp`, 'utf8'));
    assert.equal(mcp.isError, true);
    assert.match(mcp.reply, /CEO is not one of your direct reports/);
    assert.equal(get(db, 'SELECT count(*) n FROM runs WHERE parent_run_id = ?', r.id).n, 0);
    // chain budget already used up by the root's own reserved cap (1.5) + nothing: set the cap below it
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_chain_budget_usd', '1')");
    const r2 = runner.start({ ticketId: 1, text: 'DELEGATE Tester: x' });
    await ended(runner, r2.id);
    mcp = JSON.parse(fs.readFileSync(`${record}.mcp`, 'utf8'));
    assert.match(mcp.reply, /chain budget of \$1 is used up/);
    run(db, "UPDATE settings SET value = '0' WHERE key = 'delegate_chain_budget_usd'");
    // depth: with max depth 1 the root cannot delegate at all, so no tool is attached and the prompt says so
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_max_depth', '1')");
    const r3 = runner.start({ ticketId: 1, text: 'DELEGATE Tester: x' });
    await ended(runner, r3.id);
    assert.match(get(db, 'SELECT result FROM runs WHERE id = ?', r3.id).result, /no delegate tool/);
    run(db, "UPDATE settings SET value = '3' WHERE key = 'delegate_max_depth'");
    // delegation off
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_max_children', '0')");
    const r4 = runner.start({ ticketId: 1, text: 'DELEGATE Tester: x' });
    await ended(runner, r4.id);
    assert.match(get(db, 'SELECT result FROM runs WHERE id = ?', r4.id).result, /no delegate tool/);
  } finally { await close(); }
});

test('startChild directly: limits are checked with the parent\'s depth and children; the child budget is capped by the chain', () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    runner.baseUrl = 'http://127.0.0.1:1'; // never called: the fake in slow mode does not delegate
    const root = runner.start({ ticketId: 1, text: 'hold' });
    assert.throws(() => runner.startChild({ parentRunId: root.id, agent: 'tester', task: '' }), /task is empty/);
    assert.throws(() => runner.startChild({ parentRunId: 999, agent: 'Tester', task: 'x' }), /no longer active/);
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_chain_budget_usd', '2')");
    const c1 = runner.startChild({ parentRunId: root.id, agent: 'tester', task: 'first' }); // case-insensitive name
    assert.deepEqual([c1.agent_name, c1.depth, c1.parent_run_id], ['Tester', 1, root.id]);
    // root reserves 1.5 of the chain's 2, so the child gets min(own 0.5, left 0.5) = 0.5; the next child finds the chain spent
    assert.equal(runner.active.get(c1.id).budget, 0.5);
    assert.throws(() => runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'second' }), /chain budget/);
    run(db, "UPDATE settings SET value = '0' WHERE key = 'delegate_chain_budget_usd'");
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_max_children', '2')");
    runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'second' });
    assert.throws(() => runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'third' }), /already started 2/);
    assert.deepEqual(runner.runningTicketIds(), [1]);
    assert.equal(runner.activeRunId(1), root.id); // the root, not a child
    assert.deepEqual(runner.runningAgentIds().sort(), [1, 3]);
    runner.stopAll();
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('Stop on the root stops every run in the chain; a parent ending stops its children', async () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    runner.baseUrl = 'http://127.0.0.1:1';
    const root = runner.start({ ticketId: 1, text: 'hold' });
    const c1 = runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'a' });
    assert.deepEqual(runner.descendants(root.id), [c1.id]);
    runner.stop(root.id);
    runner.stop(c1.id, 'parent run ended'); // what the root's finish does later: a run already stopping keeps its first reason
    const [e1, e2] = await Promise.all([ended(runner, root.id), ended(runner, c1.id)]);
    assert.deepEqual([e1.status, e2.status], ['stopped', 'stopped']);
    assert.equal(get(db, 'SELECT error FROM runs WHERE id = ?', c1.id).error, 'stopped by Chris');
    // parent killed from outside (timeout, crash): the child follows
    const root2 = runner.start({ ticketId: 1, text: 'hold' });
    const c2 = runner.startChild({ parentRunId: root2.id, agent: 'Tester', task: 'b' });
    runner.active.get(root2.id).child.kill('SIGKILL');
    const [f1, f2] = await Promise.all([ended(runner, root2.id), ended(runner, c2.id)]);
    assert.equal(f1.status, 'failed');
    assert.deepEqual([f2.status, get(db, 'SELECT error FROM runs WHERE id = ?', c2.id).error], ['stopped', 'parent run ended']);
    assert.deepEqual(runner.runningTicketIds(), []);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('a run that ends without a cost still counts its cap in the chain spend', async () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    runner.baseUrl = 'http://127.0.0.1:1';
    run(db, "INSERT INTO settings (key, value) VALUES ('delegate_chain_budget_usd', '3')");
    const root = runner.start({ ticketId: 1, text: 'hold' }); // Engineer cap 1.5
    const c = runner.startChild({ parentRunId: root.id, agent: 'Tester', task: 'a' }); // min(0.5, 3 - 1.5) = 0.5
    assert.equal(runner.chainCost(root.id), 2);
    runner.active.get(root.id).child.kill('SIGKILL'); // no result line, so no cost_usd
    await Promise.all([ended(runner, root.id), ended(runner, c.id)]);
    assert.deepEqual(all(db, 'SELECT cost_usd, budget_usd FROM runs WHERE root_run_id = ? ORDER BY id', root.id).map((r) => [r.cost_usd, r.budget_usd]), [[null, 1.5], [null, 0.5]]);
    // both ended, nothing reserved: the chain still counts root 1.5 + child 0.5
    assert.equal(runner.chainCost(root.id), 2);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('a config file left by a crash is removed when the runner starts', () => {
  const { cfg, db } = setup();
  fs.mkdirSync(cfg.mcpDir, { recursive: true });
  const stray = path.join(cfg.mcpDir, 'x.json'); fs.writeFileSync(stray, '{}');
  new Runner({ db, cfg, bin: FAKE });
  assert.ok(!fs.existsSync(stray));
});

test('a done root run writes the recap into the ticket; failed runs and child runs do not', async () => {
  const { db, runner } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  run(db, "UPDATE tickets SET next_steps = 'from chris', update_source = 'you' WHERE id = 1");
  const r = runner.start({ ticketId: 1, text: 'go' });
  await ended(runner, r.id);
  const t = get(db, 'SELECT update_text, next_steps, update_source, recap_structured FROM tickets WHERE id = 1');
  assert.equal(t.update_source, 'claude');
  assert.ok(t.update_text.length > 0);
  assert.equal(t.recap_structured, 1);
  assert.notEqual(t.next_steps, 'from chris');
  // a failed run leaves the fields alone
  run(db, "UPDATE tickets SET update_text = 'keep', next_steps = 'keep', update_source = 'you' WHERE id = 2");
  process.env.FAKE_CLAUDE_MODE = 'fail';
  const f = runner.start({ ticketId: 2, agentId: 1, text: 'go' });
  await ended(runner, f.id);
  delete process.env.FAKE_CLAUDE_MODE;
  assert.deepEqual({ ...get(db, 'SELECT update_text, update_source FROM tickets WHERE id = 2') }, { update_text: 'keep', update_source: 'you' });
});

test('a stopped run leaves the ticket update fields alone', async () => {
  const { db, runner } = setup();
  run(db, "UPDATE tickets SET update_text = 'keep', next_steps = 'keep', update_source = 'you', update_at = '2026-01-01 00:00:00' WHERE id = 1");
  const fields = () => ({ ...get(db, 'SELECT update_text, next_steps, update_source, update_at FROM tickets WHERE id = 1') });
  const before = fields();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    await new Promise((res) => setTimeout(res, 100));
    runner.stop(r.id);
    assert.equal((await ended(runner, r.id)).status, 'stopped');
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
  assert.deepEqual(fields(), before);
  assert.equal(get(db, "SELECT count(*) n FROM ticket_events WHERE ticket_id = 1 AND kind = 'recap'").n, 0);
});

test('activeRoots lists only root runs', async () => {
  const { runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'slow';
  const r = runner.start({ ticketId: 1, text: 'go' });
  assert.deepEqual(runner.activeRoots().map((x) => [x.run_id, x.ticket_id]), [[r.id, 1]]);
  runner.stop(r.id);
  await ended(runner, r.id);
  delete process.env.FAKE_CLAUDE_MODE;
  assert.deepEqual(runner.activeRoots(), []);
});

// "Not logged in" from claude -p is usually momentary, so the runner tries again before it reports a failure.
function loginSetup(fails) {
  const ctx = setup();
  ctx.runner.cfg.authRetryMs = [20, 20, 20];
  ctx.count = path.join(ctx.tmp, 'count');
  process.env.FAKE_CLAUDE_MODE = 'login'; process.env.FAKE_CLAUDE_LOGIN_FAILS = String(fails); process.env.FAKE_CLAUDE_COUNT = ctx.count;
  ctx.tries = () => Number(fs.readFileSync(ctx.count, 'utf8'));
  return ctx;
}
const loginDone = () => { delete process.env.FAKE_CLAUDE_MODE; delete process.env.FAKE_CLAUDE_LOGIN_FAILS; delete process.env.FAKE_CLAUDE_COUNT; };

test('a momentary "Not logged in" is retried inside the same run and the run still finishes', async () => {
  const ctx = loginSetup(2);
  try {
    const r = ctx.runner.start({ ticketId: 1, text: 'go' });
    const end = await ended(ctx.runner, r.id);
    assert.equal(end.status, 'done');
    assert.equal(ctx.tries(), 3); // two failed logins, then the run
    assert.equal(all(ctx.db, 'SELECT id FROM runs').length, 1); // one run row, not one per try
    assert.equal(all(ctx.db, "SELECT id FROM comments WHERE author = 'system'").length, 0); // no failure comment
    assert.deepEqual(ctx.notes.map((n) => n.title), ['Run finished']); // one notification, for the outcome
  } finally { loginDone(); }
});

test('a login that never comes back fails after the retries with a message that says what to do', async () => {
  const ctx = loginSetup(99);
  try {
    const r = ctx.runner.start({ ticketId: 1, text: 'go' });
    const end = await ended(ctx.runner, r.id);
    assert.equal(end.status, 'failed');
    assert.equal(ctx.tries(), 4); // the first try and three retries
    const row = get(ctx.db, 'SELECT error FROM runs WHERE id = ?', r.id);
    assert.match(row.error, /^Claude is not logged in/);
    assert.match(row.error, /type \/login/);
    assert.match(row.error, /Not logged in · Please run \/login/); // the CLI's own words stay in the record
  } finally { loginDone(); }
});

test('Stop while a login retry is waiting ends the run as stopped and no more tries happen', async () => {
  const ctx = loginSetup(99);
  ctx.runner.cfg.authRetryMs = [60000];
  try {
    const r = ctx.runner.start({ ticketId: 1, text: 'go' });
    await new Promise((res) => ctx.runner.on('event', (ev) => { if (ev.run_id === r.id && ev.kind === 'text' && /not logged in/.test(ev.text)) res(); }));
    assert.equal(ctx.runner.stop(r.id), true);
    const row = get(ctx.db, 'SELECT status FROM runs WHERE id = ?', r.id);
    assert.equal(row.status, 'stopped');
    assert.deepEqual(ctx.runner.runningTicketIds(), []);
    assert.equal(ctx.tries(), 1);
  } finally { loginDone(); }
});

test('an ordinary failure is not retried', async () => {
  const ctx = setup();
  ctx.runner.cfg.authRetryMs = [20, 20, 20];
  process.env.FAKE_CLAUDE_MODE = 'fail';
  try {
    const r = ctx.runner.start({ ticketId: 1, text: 'go' });
    const end = await ended(ctx.runner, r.id);
    assert.equal(end.status, 'failed');
    assert.equal(get(ctx.db, 'SELECT error FROM runs WHERE id = ?', r.id).error, 'budget exceeded');
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('agents may publish by default (run_publish), and the setting set to 0 brings the ban back', async () => {
  const { db, runner, record } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  const first = runner.start({ ticketId: 1, text: 'go' });
  await ended(runner, first.id);
  let rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.match(rec.prompt, /You may publish what the ticket calls for/);
  assert.equal(rec.prompt.includes('Never push a branch'), false);
  run(db, "INSERT INTO settings (key, value) VALUES ('run_publish', '0')");
  const second = runner.start({ ticketId: 2, agentId: 1, text: 'go' });
  await ended(runner, second.id);
  rec = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.match(rec.prompt, /Never push a branch, open a pull request or publish anything else/);
});

test('the runner puts the message rules on the first message and on a resumed message', async () => {
  const { MESSAGE_RULES } = await import('../src/runner/prompt.js');
  const { runner, record } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  const first = runner.start({ ticketId: 1, text: 'one' });
  await ended(runner, first.id);
  assert.ok(JSON.parse(fs.readFileSync(record, 'utf8')).prompt.includes(MESSAGE_RULES), 'first message');
  const second = runner.start({ ticketId: 1, text: 'two' });
  assert.equal(second.resume, true);
  await ended(runner, second.id);
  assert.ok(JSON.parse(fs.readFileSync(record, 'utf8')).prompt.includes(MESSAGE_RULES), 'resumed message');
});

test('a directs-only agent runs with every built-in tool off', async () => {
  const { db, runner, record } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  run(db, 'UPDATE agents SET directs_only = 1 WHERE id = 1');
  const r = runner.start({ ticketId: 1, text: 'go' });
  await ended(runner, r.id);
  const argv = JSON.parse(fs.readFileSync(record, 'utf8')).argv;
  assert.equal(argv[argv.indexOf('--tools') + 1], '');
  run(db, 'UPDATE agents SET directs_only = 0 WHERE id = 1');
  const r2 = runner.start({ ticketId: 1, text: 'again' });
  await ended(runner, r2.id);
  assert.equal(JSON.parse(fs.readFileSync(record, 'utf8')).argv.includes('--tools'), false);
});

test('a ticket with no repo runs in its own scratch folder, which is a git repository of its own (so claude never scans the repo above it)', async () => {
  const { runner, record, cfg } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  const r = runner.start({ ticketId: 2, agentId: 1, text: 'go' });
  assert.ok(r.cwd.startsWith(path.join(cfg.workspaceRoot, 'ticket-2')));
  await ended(runner, r.id);
  const gitAround = ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app/Contents/Developer/usr/bin/git'].some((g) => fs.existsSync(g));
  if (gitAround) assert.ok(fs.existsSync(path.join(r.cwd, '.git')), 'the scratch folder has its own .git');
  const prompt = JSON.parse(fs.readFileSync(record, 'utf8')).prompt;
  assert.match(prompt, /scratch folder for this ticket/);
  assert.equal(prompt.includes('work in a git worktree'), false);
});

test('a ticket with a repo keeps the worktree guidance and gets no repo created', async () => {
  const { runner, record } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  const r = runner.start({ ticketId: 1, text: 'go' });
  await ended(runner, r.id);
  assert.match(JSON.parse(fs.readFileSync(record, 'utf8')).prompt, /work in a git worktree on a branch/);
  assert.equal(fs.existsSync(path.join(r.cwd, '.git')), false);
});

test('a finished root run adds the PR URLs in its result to the ticket as auto links', async () => {
  const { db, runner } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  const r = runner.start({ ticketId: 1, text: 'Open it. RESULT=https://github.com/accelins/data-domain-policy/pull/934' });
  assert.equal((await ended(runner, r.id)).status, 'done');
  const links = all(db, 'SELECT kind, ref, source FROM links WHERE ticket_id = 1').map((l) => ({ ...l }));
  assert.deepEqual(links, [{ kind: 'pr', ref: 'https://github.com/accelins/data-domain-policy/pull/934', source: 'auto' }]);
});

test('a failed run adds no links', async () => {
  const { db, runner } = setup();
  process.env.FAKE_CLAUDE_MODE = 'fail';
  try {
    const r = runner.start({ ticketId: 1, text: 'RESULT=https://github.com/a/b/pull/7' });
    assert.equal((await ended(runner, r.id)).status, 'failed');
    assert.equal(all(db, 'SELECT * FROM links').length, 0);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('a delegated child run does not scan its result: only the root run does', async () => {
  const { db, runner } = setup();
  const calls = [];
  runner.detectLinks = (d, ticketId, text) => calls.push([ticketId, text]);
  const close = await delegateBoard(runner);
  try {
    const r = runner.start({ ticketId: 1, text: 'DELEGATE Tester: run the suite RESULT=https://github.com/a/b/pull/8' });
    assert.equal((await ended(runner, r.id)).status, 'done');
    assert.equal(get(db, 'SELECT COUNT(*) n FROM runs WHERE parent_run_id = ?', r.id).n, 1); // the child did run
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 1);
    assert.match(calls[0][1], /^Delegated to Tester/);
  } finally { await close(); }
});

test('a detector that throws never fails the run or skips the recap', async () => {
  const { db, runner } = setup();
  delete process.env.FAKE_CLAUDE_MODE;
  runner.detectLinks = () => { throw new Error('boom'); };
  const log = console.error; console.error = () => {};
  try {
    const r = runner.start({ ticketId: 1, text: 'go' });
    assert.equal((await ended(runner, r.id)).status, 'done');
    assert.equal(get(db, 'SELECT status FROM runs WHERE id = ?', r.id).status, 'done');
    assert.equal(get(db, 'SELECT update_text FROM tickets WHERE id = 1').update_text, 'Did the thing.'); // applyRecap ran before it
  } finally { console.error = log; }
});
