import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { testApp, ended } from './helpers.js';
import { seedOrgChart } from '../src/seed.js';
import { get, run, all } from '../src/db.js';
import { makeApi } from '../src/api.js';
import { SlackInbox } from '../src/slack/inbox.js';
import { JiraSync } from '../src/jira/sync.js';

test('ticket lifecycle through the API', async () => {
  const { api } = testApp();
  const agents = await api('GET', '/api/agents', {}, {});
  const home = agents.find((p) => p.name === 'Home Admin');
  const t = await api('POST', '/api/tickets', {}, { title: 'Try it', area: 'home', agent_id: home.id, tags: 'a, b' });
  assert.deepEqual(t.tags, ['a', 'b']);
  assert.equal(t.agent.name, 'Home Admin');
  assert.equal(t.resolved_model, 'sonnet');
  const board = await api('GET', '/api/board', { area: 'home' }, {});
  assert.equal(board.columns.backlog.length, 1);
  assert.equal(board.columns.backlog[0].agent_name, 'Home Admin');
  assert.equal((await api('GET', '/api/board', { area: 'work' }, {})).columns.backlog.length, 0);
  assert.equal((await api('GET', '/api/board', { agent_id: home.id }, {})).columns.backlog.length, 1);
  const moved = await api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'in_progress', update_text: 'started', model_override: 'opus' });
  assert.equal(moved.resolved_model, 'opus');
  assert.equal(moved.agent_model, 'sonnet');
  assert.equal(moved.events.map((e) => e.kind).sort().join(','), 'created,recap,status');
  assert.equal(moved.update_source, 'you');
  assert.match(moved.update_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  const same = await api('PATCH', `/api/tickets/${t.id}`, {}, { update_text: 'started' });
  assert.equal(same.events.filter((e) => e.kind === 'recap').length, 1); // unchanged text: no new event, source untouched
  assert.equal((await api('PATCH', `/api/tickets/${t.id}`, {}, { recap: 'ignored' })).update_text, 'started'); // recap is no longer a field
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { status: 'nope' }), /status must be/);
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { model_override: 'gpt' }), /model must be/);
  await assert.rejects(api('GET', '/api/tickets/999', {}, {}), /not found/);
});

test('PATCH update fields: only a real change counts as an edit', async () => {
  const { db, api } = testApp();
  const t = await api('POST', '/api/tickets', {}, { title: 'Recap edits' });
  run(db, "UPDATE tickets SET update_text = 'started', next_steps = 'later', update_source = 'claude', update_at = '2026-01-01 00:00:00' WHERE id = ?", t.id);
  const recaps = (x) => x.events.filter((e) => e.kind === 'recap');
  const same = await api('PATCH', `/api/tickets/${t.id}`, {}, { update_text: 'started' });
  assert.deepEqual([same.update_source, same.update_at, recaps(same).length], ['claude', '2026-01-01 00:00:00', 0]);
  const ws = await api('PATCH', `/api/tickets/${t.id}`, {}, { update_text: 'started  ' });
  assert.deepEqual([ws.update_source, ws.update_at, recaps(ws).length], ['claude', '2026-01-01 00:00:00', 0]);
  const ns = await api('PATCH', `/api/tickets/${t.id}`, {}, { update_text: 'started', next_steps: 'ship it' });
  assert.equal(ns.update_source, 'you');
  assert.equal(ns.next_steps, 'ship it');
  assert.deepEqual(recaps(ns).map((e) => e.detail), ['you (next steps): ship it']);
  const both = await api('PATCH', `/api/tickets/${t.id}`, {}, { update_text: 'done', next_steps: 'none' });
  assert.equal(recaps(both).filter((e) => e.detail === 'you: done').length, 1);
});

test('PATCH update_text by hand clears the unstructured-recap flag', async () => {
  const { db, api } = testApp();
  const t = await api('POST', '/api/tickets', {}, { title: 'Flag' });
  run(db, "UPDATE tickets SET update_text = 'plain reply', update_source = 'claude', recap_structured = 0 WHERE id = ?", t.id);
  await api('PATCH', `/api/tickets/${t.id}`, {}, { update_text: 'my words' });
  assert.equal(get(db, 'SELECT recap_structured FROM tickets WHERE id = ?', t.id).recap_structured, 1);
});

test('agent CRUD and skills list', async () => {
  const { api } = testApp();
  const p = await api('POST', '/api/agents', {}, { name: 'Gardener', role: 'plants', area: 'home', skills: ['x'], default_model: 'haiku', allowed_tools: 'Read, Bash(git *)', max_budget_usd: '2.5' });
  assert.deepEqual([p.skills, p.default_model, p.allowed_tools, p.max_budget_usd], [['x'], 'haiku', ['Read', 'Bash(git *)'], 2.5]);
  await assert.rejects(api('POST', '/api/agents', {}, { name: 'Gardener' }), /exists/);
  await assert.rejects(api('POST', '/api/agents', {}, { name: 'Bad', default_model: 'gpt' }), /model must be/);
  const u = await api('PATCH', `/api/agents/${p.id}`, {}, { skills: 'a,b', active: false, max_budget_usd: '' });
  assert.deepEqual([u.skills, u.active, u.max_budget_usd], [['a', 'b'], false, null]);
  assert.equal((await api('GET', '/api/agents', {}, {})).find((x) => x.id === p.id), undefined);
  assert.equal((await api('GET', '/api/agents', { all: '1' }, {})).find((x) => x.id === p.id).name, 'Gardener');
  const models = await api('GET', '/api/models', {}, {});
  assert.deepEqual(models.models, ['opus', 'sonnet', 'haiku']);
});

test('agent tree, reports_to validation and model inheritance', async () => {
  const { api } = testApp();
  const ceo = await api('POST', '/api/agents', {}, { name: 'CEO', default_model: 'opus' });
  const eng = await api('POST', '/api/agents', {}, { name: 'Engineer', reports_to: ceo.id });
  const intern = await api('POST', '/api/agents', {}, { name: 'Intern', reports_to: eng.id });
  await assert.rejects(api('PATCH', `/api/agents/${ceo.id}`, {}, { reports_to: intern.id }), /cannot report to itself or to one of its own reports/);
  await assert.rejects(api('PATCH', `/api/agents/${ceo.id}`, {}, { reports_to: ceo.id }), /cannot report to itself/);
  await assert.rejects(api('PATCH', `/api/agents/${ceo.id}`, {}, { reports_to: 999 }), /reports_to agent not found/);
  const tree = await api('GET', '/api/agents/tree', {}, {});
  const c = tree.find((n) => n.name === 'CEO');
  assert.equal(c.children[0].name, 'Engineer');
  assert.equal(c.children[0].children[0].name, 'Intern');
  assert.equal(c.children[0].children[0].resolved_model, 'opus');
  const t = await api('POST', '/api/tickets', {}, { title: 'x', agent_id: intern.id });
  assert.equal(t.resolved_model, 'opus');
  const moved = await api('PATCH', `/api/agents/${intern.id}`, {}, { reports_to: null });
  assert.equal(moved.reports_to, null);
  assert.equal((await api('GET', `/api/tickets/${t.id}`, {}, {})).resolved_model, 'sonnet');
  await api('DELETE', `/api/agents/${ceo.id}`, {}, {});
  assert.equal((await api('GET', `/api/agents/${eng.id}`, {}, {})).reports_to, null);
});

test('validation edge cases', async () => {
  const { api } = testApp();
  const a = await api('POST', '/api/agents', {}, { name: 'A' });
  await api('POST', '/api/agents', {}, { name: 'Other' });
  await assert.rejects(api('PATCH', `/api/agents/${a.id}`, {}, { name: 'Other' }), /exists/);
  await assert.rejects(api('PATCH', `/api/agents/${a.id}`, {}, { name: '  ' }), /name is required/);
  assert.equal((await api('POST', '/api/agents', {}, { name: ' Spaced ' })).name, 'Spaced');
  await assert.rejects(api('POST', '/api/agents', {}, { name: 'B', max_budget_usd: 'Infinity' }), /max_budget_usd/);
  await assert.rejects(api('POST', '/api/agents', {}, { name: 'C', reports_to: true }), /reports_to must be/);
  await assert.rejects(api('POST', '/api/tickets', {}, { title: 'x', agent_id: true }), /agent_id must be/);
  await assert.rejects(api('POST', '/api/tickets', {}, { title: 'x', agent_id: 999 }), /agent not found/);
  const t = await api('POST', '/api/tickets', {}, { title: 'x' });
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { agent_id: 'abc' }), /agent_id must be/);
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { agent_id: 999 }), /agent not found/);
  assert.deepEqual((await api('POST', '/api/agents', {}, { name: 'D', skills: [1, null, ' x '] })).skills, ['1', 'x']);
});

test('seedOrgChart creates the Task Orchestrator tree once, and the orchestrator only directs', async () => {
  const { api, db } = testApp();
  assert.equal(seedOrgChart(db), 5);
  assert.equal(seedOrgChart(db), 0);
  const tree = await api('GET', '/api/agents/tree', {}, {});
  const ceo = tree.find((n) => n.name === 'Task Orchestrator');
  assert.equal(ceo.directs_only, true);
  assert.match(ceo.system_prompt, /never do it/);
  assert.deepEqual(ceo.children.map((n) => n.name), ['Architect', 'Engineer', 'QA', 'Reviewer']);
  assert.deepEqual(ceo.children.map((n) => n.resolved_model), ['opus', 'sonnet', 'sonnet', 'opus']);
  assert.equal(ceo.default_model, 'opus');
  await api('PATCH', `/api/agents/${ceo.id}`, {}, { name: 'Chief' });
  await api('DELETE', `/api/agents/${ceo.children[2].id}`, {}, {});
  assert.equal(seedOrgChart(db), 0);
  assert.equal((await api('GET', '/api/agents', { all: '1' }, {})).some((a) => a.name === 'Task Orchestrator' || a.name === 'QA'), false);
});

test('thread: comments, runs, stop and the running flag on the board', async () => {
  const { api, db, runner } = testApp();
  const agents = await api('GET', '/api/agents', {}, {});
  const ae = agents.find((p) => p.name === 'Analytics Engineer');
  const t = await api('POST', '/api/tickets', {}, { title: 'Fix the mart', area: 'work', agent_id: ae.id, repo: 'data-domain-policy' });
  await api('POST', `/api/tickets/${t.id}/comments`, {}, { body: 'a plain note' });
  let thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
  assert.deepEqual(thread.comments.map((c) => [c.author, c.body]), [['you', 'a plain note']]);
  assert.equal(thread.active_run_id, null);
  await assert.rejects(api('POST', `/api/tickets/${t.id}/comments`, {}, { body: '  ' }), /body is required/);
  const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'go' });
  assert.equal(r.status, 'running');
  assert.equal((await api('GET', '/api/board', {}, {})).running.includes(t.id), true);
  await assert.rejects(api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'again' }), /already in progress/);
  await ended(runner, r.id);
  thread = await api('GET', `/api/tickets/${t.id}/thread`, {}, {});
  assert.deepEqual(thread.comments.map((c) => c.author), ['you', 'you', 'claude']);
  assert.equal(thread.comments[1].agent_name, 'Analytics Engineer');
  assert.equal(thread.runs[0].status, 'done');
  assert.equal(thread.runs[0].cost_usd, 0.0123);
  const one = await api('GET', `/api/runs/${r.id}`, {}, {});
  assert.equal(one.id, r.id);
  assert.equal((await api('POST', `/api/runs/${r.id}/stop`, {}, {})).stopped, false);
  await assert.rejects(api('GET', '/api/runs/999', {}, {}), /not found/);
  // picking a different agent for a run, and the ticket budget field
  const ceo = agents.find((p) => p.name === 'Home Admin');
  await api('PATCH', `/api/tickets/${t.id}`, {}, { budget_usd: '0.5' });
  const r2 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { agent_id: ceo.id });
  assert.equal(r2.agent_id, ceo.id);
  await ended(runner, r2.id);
  assert.equal((await api('GET', `/api/tickets/${t.id}`, {}, {})).budget_usd, 0.5);
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { budget_usd: '-1' }), /budget_usd/);
  // deleting a ticket stops its active run first
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const r3 = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'long one' });
    assert.equal((await api('GET', '/api/board', {}, {})).running.includes(t.id), true);
    await api('DELETE', `/api/tickets/${t.id}`, {}, {});
    const end = await ended(runner, r3.id);
    assert.equal(end.error, 'ticket deleted');
    assert.equal((await api('GET', '/api/board', {}, {})).running.includes(t.id), false);
    assert.equal(get(db, 'SELECT count(*) n FROM runs WHERE ticket_id = ?', t.id).n, 0);
    assert.equal(get(db, 'SELECT count(*) n FROM comments WHERE ticket_id = ?', t.id).n, 0);
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('settings: read, validate, write; detect claude binaries', async () => {
  const { api, cfg } = testApp();
  const s = await api('GET', '/api/settings', {}, {});
  assert.equal(s.default_model, 'sonnet');
  assert.equal(s.watcher_sync, '0');
  assert.equal(s.jira_base_url, 'https://accelins.atlassian.net');
  for (const bad of ['http://x', 'https://x/browse', 'not a url', 'https://x?a=1', 'https://x#h']) await assert.rejects(api('PATCH', '/api/settings', {}, { jira_base_url: bad }), /jira_base_url must be blank or an https/);
  assert.equal((await api('PATCH', '/api/settings', {}, { jira_base_url: 'https://foo.atlassian.net/' })).jira_base_url, 'https://foo.atlassian.net');
  assert.equal((await api('PATCH', '/api/settings', {}, { jira_base_url: '' })).jira_base_url, '');
  const bin = path.join(cfg.tmp, 'claude'); fs.writeFileSync(bin, '#!/bin/sh\necho "9.9.9 (Claude Code)"\n', { mode: 0o755 });
  const u = await api('PATCH', '/api/settings', {}, { claude_bin: bin, default_model: 'opus', run_budget_usd: '3', run_timeout_min: '45', watcher_sync: '1', git_root: cfg.gitRoot });
  assert.deepEqual([u.claude_bin, u.default_model, u.run_budget_usd, u.run_timeout_min, u.watcher_sync], [bin, 'opus', '3', '45', '1']);
  await assert.rejects(api('PATCH', '/api/settings', {}, { claude_bin: '/nope/claude' }), /claude_bin/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { default_model: 'gpt' }), /model/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { run_budget_usd: 'lots' }), /run_budget_usd/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { run_timeout_min: '-5' }), /run_timeout_min/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { run_timeout_min: '100000' }), /run_timeout_min/); // past a day: setTimeout would overflow
  assert.equal((await api('PATCH', '/api/settings', {}, { run_timeout_min: '1440' })).run_timeout_min, '1440');
  assert.equal((await api('PATCH', '/api/settings', {}, { run_idle_min: '15' })).run_idle_min, '15');
  assert.equal((await api('PATCH', '/api/settings', {}, { run_idle_min: '0' })).run_idle_min, '0');
  for (const bad of ['-1', '2.5', '1441', '', 'soon']) await assert.rejects(api('PATCH', '/api/settings', {}, { run_idle_min: bad }), /run_idle_min must be a whole number/);
  await assert.rejects(api('PATCH', '/api/settings', {}, ['x']), /settings body/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { git_root: '/nope/dir' }), /git_root/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { bogus: '1' }), /unknown setting/);
  const d = await api('POST', '/api/settings/detect-claude', {}, {});
  assert.ok(Array.isArray(d.candidates));
  assert.equal(d.current.path, bin);
  assert.equal(d.current.version, '9.9.9 (Claude Code)');
  const board = await api('GET', '/api/board', {}, {});
  assert.equal(board.watcher.enabled, true);
});

test('settings: validate everything before writing anything; stricter paths', async () => {
  const { api, cfg } = testApp();
  await assert.rejects(api('PATCH', '/api/settings', {}, { default_model: 'opus', run_budget_usd: 'lots' }), /run_budget_usd/);
  assert.equal((await api('GET', '/api/settings', {}, {})).default_model, 'sonnet');
  await assert.rejects(api('PATCH', '/api/settings', {}, { run_timeout_min: '' }), /run_timeout_min/);
  assert.equal((await api('PATCH', '/api/settings', {}, { run_budget_usd: ' 1.50 ' })).run_budget_usd, '1.5');
  await assert.rejects(api('PATCH', '/api/settings', {}, { claude_bin: '/tmp' }), /executable file/);
  const plain = path.join(cfg.tmp, 'plain'); fs.writeFileSync(plain, 'x', { mode: 0o644 });
  await assert.rejects(api('PATCH', '/api/settings', {}, { claude_bin: plain }), /executable file/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { git_root: '/' }), /git_root must be/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { git_root: os.homedir() }), /git_root must be/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { git_root: plain }), /git_root must be/);
  assert.equal((await api('PATCH', '/api/settings', {}, { delegate_max_depth: '2', delegate_max_children: '0', delegate_chain_budget_usd: ' 4.50 ' })).delegate_chain_budget_usd, '4.5');
  await assert.rejects(api('PATCH', '/api/settings', {}, { delegate_max_depth: '0' }), /delegate_max_depth/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { delegate_max_depth: '6' }), /delegate_max_depth/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { delegate_max_children: '21' }), /delegate_max_children/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { delegate_chain_budget_usd: 'lots' }), /delegate_chain_budget_usd/);
});

test('run start: refusals are 400/409, bad agent_id is 400', async () => {
  const { api } = testApp();
  const t = await api('POST', '/api/tickets', {}, { title: 'x', area: 'work' });
  await assert.rejects(api('POST', `/api/tickets/${t.id}/runs`, {}, { agent_id: true }), /agent_id must be a positive integer/);
  await assert.rejects(api('POST', `/api/tickets/${t.id}/runs`, {}, { agent_id: 'abc' }), /agent_id must be a positive integer/);
  await assert.rejects(api('POST', `/api/tickets/${t.id}/runs`, {}, { agent_id: 99999 }), /agent not found/);
});

test('agents accept a permission mode; board lists epics separately', async () => {
  const { api } = testApp();
  const a = await api('POST', '/api/agents', {}, { name: 'Planner', permission_mode: 'plan' });
  assert.equal(a.permission_mode, 'plan');
  await assert.rejects(api('POST', '/api/agents', {}, { name: 'Danger', permission_mode: 'bypassPermissions' }), /permission mode/);
  await api('POST', '/api/tickets', {}, { title: 'Big epic', tags: 'epic, AC-1', status: 'in_progress' });
  await api('POST', '/api/tickets', {}, { title: 'Small story', tags: 'story' });
  const board = await api('GET', '/api/board', {}, {});
  assert.deepEqual(board.epics.map((t) => t.title), ['Big epic']);
  assert.equal(board.columns.in_progress.some((t) => t.title === 'Big epic'), false);
  assert.equal(board.columns.backlog.some((t) => t.title === 'Small story'), true);
});

test('delegate routes: reports, start a child, poll it; refusals are 400', async () => {
  const { api, db, runner } = testApp();
  const top = get(db, 'SELECT id FROM agents WHERE name = ?', 'PR Reviewer').id;
  run(db, "INSERT INTO agents (name, role, reports_to) VALUES ('Engineer', 'Builds it', ?)", top);
  runner.baseUrl = 'http://127.0.0.1:1';
  process.env.FAKE_CLAUDE_MODE = 'slow';
  try {
    const t = await api('POST', '/api/tickets', {}, { title: 'x', area: 'work', agent_id: top });
    const r = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'hold' });
    const token = [...runner.tokens.keys()][0];
    const ctx = { callerRunId: runner.callerFor(token) };
    const reports = await api('GET', '/api/delegate/reports', {}, {}, ctx);
    assert.deepEqual(reports.reports, [{ name: 'Engineer', role: 'Builds it', emoji: '' }]);
    assert.deepEqual([reports.caller.run_id, reports.caller.depth, reports.limits.maxDepth], [r.id, 0, 3]);
    await assert.rejects(api('POST', '/api/delegate/runs', {}, { agent: 'Nobody', task: 'x' }, ctx), /not one of your direct reports/);
    const child = await api('POST', '/api/delegate/runs', {}, { agent: 'Engineer', task: 'go' }, ctx);
    assert.deepEqual([child.agent, child.model], ['Engineer', 'sonnet']);
    const poll = await api('GET', `/api/delegate/runs/${child.id}`, {}, {}, ctx);
    assert.deepEqual([poll.status, poll.ended], ['running', false]);
    await assert.rejects(api('GET', `/api/delegate/runs/${r.id}`, {}, {}, ctx), /not found/); // only its own children
    runner.stopAll();
  } finally { delete process.env.FAKE_CLAUDE_MODE; }
});

test('slack settings are range-checked', async () => {
  const { api } = testApp();
  await assert.rejects(api('PATCH', '/api/settings', {}, { slack_poll_min: '0' }), /slack_poll_min must be 1 to 30/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { slack_mention_days: '31' }), /slack_mention_days must be 1 to 30/);
  assert.equal((await api('PATCH', '/api/settings', {}, { slack_poll_min: '5', slack_mention_days: '3' })).slack_mention_days, '3');
});

test('GET /api/home returns every section', async () => {
  const { api } = testApp();
  const t = await api('POST', '/api/tickets', {}, { title: 'now', status: 'in_progress' });
  const h = await api('GET', '/api/home', {}, {});
  assert.deepEqual(Object.keys(h).sort(), ['comms', 'counts', 'moved', 'runs', 'slack', 'tasks', 'tools']);
  assert.equal(h.tasks[0].id, t.id);
  assert.equal(h.counts.in_progress, 1);
  assert.equal(h.moved[0].kind, 'created');
  assert.deepEqual(h.runs, []);
  assert.deepEqual(h.slack, { configured: false, user: null, items: [], fetched_at: null, last_error: '' });
});

const fakeSecrets = (token) => ({ available: true, store: new Map(token ? [['slack_token', token]] : []), async get(k) { return this.store.get(k) || ''; }, async set(k, v) { this.store.set(k, v); }, async del(k) { this.store.delete(k); } });
const slackOk = (body) => async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, ...body }) });

test('slack routes: refresh, dismiss, secrets never return the token', async () => {
  const { db, cfg, runner } = testApp();
  const secrets = fakeSecrets('');
  const okFetch = slackOk({ user_id: 'U1', user: 'chris', messages: { matches: [] } });
  const badAuth = slackOk({ ok: false, error: 'invalid_auth' });
  const inbox = new SlackInbox({ db, secrets, fetchImpl: async (url, opts) => (String(opts?.headers?.authorization || '').includes('xoxp-rejected') ? badAuth() : okFetch(url, opts)) });
  const api = makeApi({ db, cfg, runner, inbox });
  assert.deepEqual(await api('GET', '/api/secrets', {}, {}), { slack_token: { set: false, user: null, checked_at: null }, jira_token: { set: false, user: null, checked_at: null } });
  await assert.rejects(api('PUT', '/api/secrets/slack_token', {}, { token: '' }), (e) => e.status === 400 && /token/.test(e.message));
  await assert.rejects(api('PUT', '/api/secrets/slack_token', {}, { token: 'xoxp-rejected' }), (e) => e.status === 400);
  assert.equal(secrets.store.size, 0);
  await assert.rejects(api('PUT', '/api/secrets/slack_token', {}, { token: 'xoxp bad token' }), (e) => e.status === 400 && !e.message.includes('xoxp'));
  const put = await api('PUT', '/api/secrets/slack_token', {}, { token: 'xoxp-test-token' });
  assert.deepEqual(put, { ok: true, user: { id: 'U1', name: 'chris' } });
  const info = await api('GET', '/api/secrets', {}, {});
  assert.equal(info.slack_token.set, true);
  assert.equal(JSON.stringify(info).includes('xoxp'), false);
  const home = await api('GET', '/api/home', {}, {});
  assert.equal(home.slack.configured, true);
  const r = await api('POST', '/api/slack/refresh', {}, {});
  assert.equal(r.configured, true);
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('D1', '1.5', 'dm', '2026-11-11 00:00:00', '2026-11-11 00:00:00')");
  assert.deepEqual(await api('POST', '/api/slack/D1/1.5/dismiss', {}, {}), { ok: true });
  await assert.rejects(api('POST', '/api/slack/D1/9.9/dismiss', {}, {}), /not found/);
  await api('DELETE', '/api/secrets/slack_token', {}, {});
  assert.equal((await api('GET', '/api/secrets', {}, {})).slack_token.set, false);
});

test('slack routes answer 503 when the server has no inbox', async () => {
  const { api } = testApp();
  await assert.rejects(api('POST', '/api/slack/refresh', {}, {}), (e) => e.status === 503);
  await assert.rejects(api('GET', '/api/secrets', {}, {}), (e) => e.status === 503);
});

test('jira settings are checked', async () => {
  const { api } = testApp();
  await assert.rejects(api('PATCH', '/api/settings', {}, { jira_poll_min: '0' }), /jira_poll_min must be 1 to 60/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { jira_email: 'not an email' }), /jira_email/);
  const s = await api('PATCH', '/api/settings', {}, { jira_email: ' Chris@Example.com ', jira_poll_min: '10' });
  assert.deepEqual([s.jira_email, s.jira_poll_min], ['chris@example.com', '10']);
  assert.equal((await api('PATCH', '/api/settings', {}, { jira_email: '' })).jira_email, '');
});

// Jira: a fake site routed by pathname (same shape as test/jira-loop.test.js).
const JIRA_TOKEN = 'ATATT-api-test-token';
const JME = { accountId: 'me', displayName: 'Chris' };
const jissue = (key, over = {}) => ({ key, fields: { summary: `Summary ${key}`, description: null, status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, priority: { name: 'Medium' },
  issuetype: { name: 'Story' }, labels: [], assignee: JME, updated: '2026-11-11T10:00:00.000+0000', ...over } });
function jiraFetch(state, log = []) {
  return async (url, init) => {
    const u = new URL(url);
    const auth = init.headers.authorization;
    log.push(u.pathname);
    const res = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
    if (!Buffer.from(auth.slice(6), 'base64').toString().endsWith(`:${JIRA_TOKEN}`)) return res(401, { errorMessages: ['nope'] });
    if (u.pathname === '/rest/api/3/myself') return res(200, JME);
    if (u.pathname === '/rest/api/3/search/jql') return res(200, { issues: u.searchParams.get('jql').startsWith('key in') ? [] : state.issues });
    if (u.pathname.endsWith('/comment')) return res(200, { comments: [] });
    return res(404, {});
  };
}
const jiraApp = async ({ token = JIRA_TOKEN } = {}) => {
  const state = { issues: [] };
  const secrets = { available: true, store: new Map(token ? [['jira_token', token]] : []), async get(k) { return this.store.get(k) || ''; }, async set(k, v) { this.store.set(k, v); }, async del(k) { this.store.delete(k); } };
  const notes = [];
  const app = testApp({ jira: (db) => new JiraSync({ db, secrets, fetchImpl: jiraFetch(state), notify: (n) => notes.push(n), log: () => {} }) });
  await app.api('PATCH', '/api/settings', {}, { jira_base_url: 'https://acme.atlassian.net', jira_email: 'chris@example.com' });
  return { ...app, state, secrets, notes };
};
const inColumns = (board, id) => Object.values(board.columns).flat().some((t) => t.id === id);

test('jira routes: sync fills the lane, the board keeps the lane out of the columns, accept places tickets', async () => {
  const { api, db, state, notes } = await jiraApp();
  state.issues = [jissue('AC-1')];
  const s = await api('POST', '/api/jira/sync', {}, {});
  assert.equal(s.configured, true);
  assert.equal(s.lane, 1);
  assert.equal(s.last_error, '');
  assert.equal(notes.length, 1);
  assert.equal((await api('GET', '/api/jira', {}, {})).lane, 1);
  const one = get(db, "SELECT id FROM tickets WHERE source_ref = 'AC-1'").id;
  let board = await api('GET', '/api/board', {}, {});
  assert.deepEqual(board.jira_inbox.map((t) => t.id), [one]);
  assert.deepEqual(board.jira_inbox[0].tags, ['Story']); // parsed like column rows
  assert.equal(inColumns(board, one), false);
  assert.equal(board.jira.lane, 1);
  assert.deepEqual(await api('POST', '/api/jira/accept', {}, {}), { accepted: 1 });
  const placed = (tid) => all(db, "SELECT detail FROM ticket_events WHERE ticket_id = ? AND kind = 'sync' AND detail = 'placed from the Jira lane'", tid).length;
  assert.equal(placed(one), 1);
  board = await api('GET', '/api/board', {}, {});
  assert.deepEqual(board.jira_inbox, []);
  assert.equal(board.columns.in_progress.some((t) => t.id === one), true);

  state.issues = [jissue('AC-2'), jissue('AC-3'), jissue('AC-1')];
  await api('POST', '/api/jira/sync', {}, {});
  const two = get(db, "SELECT id FROM tickets WHERE source_ref = 'AC-2'").id, three = get(db, "SELECT id FROM tickets WHERE source_ref = 'AC-3'").id;
  board = await api('GET', '/api/board', {}, {});
  assert.deepEqual(board.jira_inbox.map((t) => t.id), [three, two]); // newest first
  assert.equal('agent_name' in board.jira_inbox[0], true); // same SELECT as the columns
  assert.deepEqual((await api('GET', '/api/board', { area: 'home' }, {})).jira_inbox, []); // filters apply to the lane
  assert.equal((await api('GET', '/api/board', { area: 'work', q: 'AC-3' }, {})).jira_inbox.length, 1);
  assert.deepEqual(await api('POST', '/api/jira/accept', {}, { ids: [two, one, two] }), { accepted: 1 }); // one is already placed; dupes count once
  assert.deepEqual([placed(one), placed(two), placed(three)], [1, 1, 0]); // only tickets actually cleared get the event
  board = await api('GET', '/api/board', {}, {});
  assert.deepEqual(board.jira_inbox.map((t) => t.id), [three]);
  assert.equal(inColumns(board, two), true);
  await assert.rejects(api('POST', '/api/jira/accept', {}, { ids: 'all' }), (e) => e.status === 400);
  await assert.rejects(api('POST', '/api/jira/accept', {}, { ids: [1.5] }), (e) => e.status === 400);
  await assert.rejects(api('POST', '/api/jira/accept', {}, { ids: Array.from({ length: 501 }, (_, i) => i + 1) }), (e) => e.status === 400 && /500/.test(e.message));
  assert.deepEqual(await api('POST', '/api/jira/accept', {}, { ids: Array.from({ length: 500 }, (_, i) => i + 1) }), { accepted: 1 }); // 500 is allowed
});

test('PATCH status: a lane drop on its mapped column places without a lock, on another column places and locks; a placed jira ticket locks unless told not to', async () => {
  const { api, db, state } = await jiraApp();
  state.issues = [jissue('AC-1'), jissue('AC-2'), jissue('AC-3')];
  await api('POST', '/api/jira/sync', {}, {});
  const id = (k) => get(db, 'SELECT id FROM tickets WHERE source_ref = ?', k).id;
  const lane = await api('PATCH', `/api/tickets/${id('AC-1')}`, {}, { status: 'backlog' });
  assert.deepEqual([lane.jira_inbox, lane.status_locked, lane.status], [false, true, 'backlog']); // Chris chose a column other than Jira's
  const same = await api('PATCH', `/api/tickets/${id('AC-3')}`, {}, { status: 'in_progress' }); // dropped in its own column
  assert.deepEqual([same.jira_inbox, same.status_locked, same.status], [false, false, 'in_progress']);
  assert.equal(same.events.some((e) => e.kind === 'status'), false);
  assert.equal(same.events.filter((e) => e.kind === 'sync' && e.detail === 'placed from the Jira lane').length, 1);
  const locked = await api('PATCH', `/api/tickets/${id('AC-1')}`, {}, { status: 'in_review' });
  assert.equal(locked.status_locked, true);
  await api('POST', '/api/jira/accept', {}, { ids: [id('AC-2')] });
  const free = await api('PATCH', `/api/tickets/${id('AC-2')}`, {}, { status: 'backlog', status_locked: false });
  assert.deepEqual([free.status, free.status_locked], ['backlog', false]);
  await assert.rejects(api('PATCH', `/api/tickets/${id('AC-2')}`, {}, { jira_inbox: 'yes' }), (e) => e.status === 400 && /only be cleared/.test(e.message));
  await assert.rejects(api('PATCH', `/api/tickets/${id('AC-2')}`, {}, { jira_inbox: true }), (e) => e.status === 400);
  assert.equal((await api('PATCH', `/api/tickets/${id('AC-2')}`, {}, { jira_inbox: false })).jira_inbox, false); // clearing an already placed ticket is fine
  run(db, 'UPDATE tickets SET jira_inbox = 1 WHERE id = ?', id('AC-2'));
  const cleared = await api('PATCH', `/api/tickets/${id('AC-2')}`, {}, { jira_inbox: 0 });
  assert.equal(cleared.jira_inbox, false);
  assert.equal(cleared.events.filter((e) => e.detail === 'placed from the Jira lane').length, 2); // accepted earlier, cleared now
});

test('jira token routes: check before storing, never echo the token', async () => {
  const { api, secrets } = await jiraApp({ token: '' });
  const blank = { set: false, user: null, checked_at: null };
  const info0 = await api('GET', '/api/secrets', {}, {});
  assert.deepEqual(info0.jira_token, blank);
  assert.deepEqual(info0.slack_token, blank); // no Slack inbox on this server
  await assert.rejects(api('PUT', '/api/secrets/jira_token', {}, { token: 'ATATT-wrong-token' }), (e) => e.status === 400 && /401/.test(e.message) && !e.message.includes('ATATT'));
  await assert.rejects(api('PUT', '/api/secrets/jira_token', {}, { token: '' }), (e) => e.status === 400);
  assert.equal(secrets.store.size, 0);
  const put = await api('PUT', '/api/secrets/jira_token', {}, { token: JIRA_TOKEN });
  assert.deepEqual(put, { ok: true, user: JME });
  const info = await api('GET', '/api/secrets', {}, {});
  assert.equal(info.jira_token.set, true);
  assert.deepEqual(info.jira_token.user, JME);
  for (const r of [put, info, await api('GET', '/api/jira', {}, {}), await api('POST', '/api/jira/sync', {}, {}), await api('GET', '/api/board', {}, {})]) assert.equal(JSON.stringify(r).includes(JIRA_TOKEN), false);
  assert.deepEqual(await api('DELETE', '/api/secrets/jira_token', {}, {}), { ok: true });
  assert.equal((await api('GET', '/api/secrets', {}, {})).jira_token.set, false);
  assert.equal(secrets.store.size, 0);
});

test('jira routes answer 503 without a sync; secrets still work with only the Slack inbox', async () => {
  const { db, cfg, runner, api } = testApp();
  for (const [m, p] of [['GET', '/api/jira'], ['POST', '/api/jira/sync'], ['POST', '/api/jira/accept'], ['PUT', '/api/secrets/jira_token'], ['DELETE', '/api/secrets/jira_token']]) {
    await assert.rejects(api(m, p, {}, { token: 'x' }), (e) => e.status === 503, `${m} ${p}`);
  }
  assert.equal((await api('GET', '/api/board', {}, {})).jira, null);
  const inbox = new SlackInbox({ db, secrets: fakeSecrets(''), fetchImpl: slackOk({}) });
  const withSlack = makeApi({ db, cfg, runner, inbox });
  assert.deepEqual(await withSlack('GET', '/api/secrets', {}, {}), { slack_token: { set: false, user: null, checked_at: null }, jira_token: { set: false, user: null, checked_at: null } });
});

test('deleting a jira ticket tombstones its key; the next sync skips it until it is un-dismissed', async () => {
  const { api, db, state, jira } = await jiraApp();
  state.issues = [jissue('AC-1'), jissue('AC-2')];
  await api('POST', '/api/jira/sync', {}, {});
  const id = (k) => get(db, "SELECT id FROM tickets WHERE source = 'jira' AND source_ref = ?", k)?.id;
  run(db, "INSERT INTO tickets (title, jira_key, source) VALUES ('manual', 'AC-5', 'manual')");
  await api('DELETE', `/api/tickets/${get(db, "SELECT id FROM tickets WHERE source = 'manual'").id}`, {}, {}); // a board ticket that carries a Jira key is remembered too (a subtask made in Jira would otherwise come back from the sync)
  await api('DELETE', `/api/tickets/${id('AC-1')}`, {}, {});
  const d = await api('GET', '/api/jira/dismissed', {}, {});
  assert.deepEqual(d.map((r) => r.key).sort(), ['AC-1', 'AC-5']);
  assert.ok(d[0].dismissed_at);
  const s = await api('POST', '/api/jira/sync', {}, {});
  assert.equal(id('AC-1'), undefined);
  assert.equal(s.last_result.dismissed, 1);
  assert.equal(jira.summary().last_result.dismissed, 1);
  assert.deepEqual(await api('DELETE', '/api/jira/dismissed/AC-1', {}, {}), { ok: true });
  assert.deepEqual((await api('GET', '/api/jira/dismissed', {}, {})).map((r) => r.key), ['AC-5']);
  await api('POST', '/api/jira/sync', {}, {});
  assert.ok(id('AC-1'));
  assert.equal(get(db, "SELECT jira_inbox FROM tickets WHERE source_ref = 'AC-1'").jira_inbox, 1);
});

test('changing the Jira site or email forgets the cached identity', async () => {
  const { api, jira } = await jiraApp();
  await api('POST', '/api/jira/sync', {}, {});
  assert.deepEqual(jira.user, JME);
  await api('PATCH', '/api/settings', {}, { jira_poll_min: '7', jira_base_url: 'https://acme.atlassian.net' }); // same site: kept
  assert.deepEqual(jira.user, JME);
  await api('PATCH', '/api/settings', {}, { jira_base_url: 'https://other.atlassian.net' });
  assert.equal(jira.user, null);
  await api('POST', '/api/jira/sync', {}, {});
  assert.deepEqual(jira.user, JME);
  await api('PATCH', '/api/settings', {}, { jira_email: 'someone@example.com' });
  assert.equal(jira.user, null);
});

test('GET /api/usage reports the window and the scan; POST /api/usage/scan starts one', async () => {
  const { api } = testApp();
  const r = await api('GET', '/api/usage', { days: '7' }, {});
  assert.equal(r.days, 7);
  assert.equal(r.scan.calls, 0); assert.equal(r.scan.scanning, false);
  assert.deepEqual(r.claude.totals.unpriced_models, []);
  await assert.rejects(api('GET', '/api/usage', { days: '12' }, {}), /days must be/);
  assert.deepEqual(await api('POST', '/api/usage/scan', {}, {}), { started: true });
});

test('POST /api/usage/scan while a scan runs answers started: false', async () => {
  const { api, usage } = testApp();
  const never = new Promise(() => {});
  usage.scanning = never;
  usage.scan = () => never;
  assert.deepEqual(await api('POST', '/api/usage/scan', {}, {}), { started: false });
  assert.equal((await api('GET', '/api/usage', { days: '7' }, {})).scan.scanning, true);
});

test('run_publish is a 0/1 setting that defaults to on', async () => {
  const { api } = testApp();
  assert.equal((await api('GET', '/api/settings', {}, {})).run_publish, '1');
  await api('PATCH', '/api/settings', {}, { run_publish: '0' });
  assert.equal((await api('GET', '/api/settings', {}, {})).run_publish, '0');
  await assert.rejects(api('PATCH', '/api/settings', {}, { run_publish: 'yes' }), /run_publish must be 0 or 1/);
});

test('slack_source takes auto, claude or token; off is refused, and an old stored off reads back as auto', async () => {
  const { api, db } = testApp();
  for (const v of ['auto', 'claude', 'token']) {
    await api('PATCH', '/api/settings', {}, { slack_source: v });
    assert.equal((await api('GET', '/api/settings', {}, {})).slack_source, v);
  }
  await assert.rejects(api('PATCH', '/api/settings', {}, { slack_source: 'off' }), /slack_source must be auto, claude or token/);
  run(db, "UPDATE settings SET value = 'off' WHERE key = 'slack_source'");
  assert.equal((await api('GET', '/api/settings', {}, {})).slack_source, 'auto');
});

test('GET /api/board: epics are the ones assigned to Chris and never wait in the Jira lane', async () => {
  const { api, db } = testApp();
  const mk = (title, extra = '') => run(db, `INSERT INTO tickets (title, tags, source, jira_key ${extra ? ', ' + extra.split('=')[0] : ''}) VALUES (?, '["Epic"]', 'jira', 'AC-1' ${extra ? ', ' + JSON.stringify(extra.split('=')[1]).replace(/"/g, "'") : ''})`, title);
  mk('mine');                                                // placed, assigned to Chris (jira_assignee blank)
  run(db, "INSERT INTO tickets (title, tags, source, jira_key, jira_inbox) VALUES ('new epic', '[\"Epic\"]', 'jira', 'AC-2', 1)"); // just synced, still in the inbox
  run(db, "INSERT INTO tickets (title, tags, source, jira_key, jira_assignee) VALUES ('given away', '[\"Epic\"]', 'jira', 'AC-3', 'Sam Other')");
  run(db, "INSERT INTO tickets (title, tags, source, jira_key, jira_inbox) VALUES ('new story', '[\"Story\"]', 'jira', 'AC-4', 1)");
  const b = await api('GET', '/api/board', { area: 'all' }, {});
  assert.deepEqual(b.epics.map((e) => e.title).sort(), ['mine', 'new epic']);
  assert.deepEqual(b.jira_inbox.map((e) => e.title), ['new story']);
  assert.deepEqual(b.statuses, ['backlog', 'in_progress', 'in_review', 'done']);
});

test('PATCH an agent to directs_only and back; the flag reads as a boolean', async () => {
  const { api } = testApp();
  const a = await api('POST', '/api/agents', {}, { name: 'Boss', directs_only: true });
  assert.equal(a.directs_only, true);
  assert.equal((await api('PATCH', `/api/agents/${a.id}`, {}, { directs_only: false })).directs_only, false);
});
