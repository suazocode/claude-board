import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { all } from '../src/db.js';
import { getSetting, setSetting } from '../src/settings.js';
import { ClaudeInbox, TOOLS, buildPrompt, validateResult } from '../src/comms/inbox.js';
import { JiraSync } from '../src/jira/sync.js';
import { SlackHub } from '../src/slack/hub.js';
import { makeApi } from '../src/api.js';
import { testApp } from './helpers.js';
import { fakeSecrets, jiraFetch, TOKEN, SITE } from './jira-fake.js';

const NOW = Date.parse('2026-12-21T10:30:00'); // local time, a working hour
const mail = (over = {}) => ({ id: '18c1a2b3c4d5e6f7', thread_id: '18c1a2b3c4d5e600', place: 'Quote for Friday', author_name: 'Sam', author_email: 'sam@example.com', text: 'Can you confirm?', sent_at: '2026-12-20T09:00:00Z', link: '', ...over });
const teams = (over = {}) => mail({ id: '1766220000000', thread_id: '', place: 'Data / General', link: 'https://teams.microsoft.com/l/message/x', ...over });
const answer = (items, over = {}) => ({ out: JSON.stringify({ is_error: false, total_cost_usd: 0.1, structured_output: { connected: true, my_email: 'Chris@Example.com', truncated: false, items, ...over } }) });

function setup(replyWith) {
  const app = testApp(), { db, cfg } = app;
  const bin = path.join(cfg.tmp, 'claude'); fs.writeFileSync(bin, '');
  const calls = [];
  const spawnImpl = (b, args, opts) => {
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = { on() {}, end(t) { calls.at(-1).prompt = t; } }; p.stdout.setEncoding = p.stderr.setEncoding = () => {};
    calls.push({ args, opts });
    const r = replyWith(args);
    setImmediate(() => { p.stdout.emit('data', r.out); p.emit('close', 0); });
    return p;
  };
  let t = NOW;
  const make = (tool) => new ClaudeInbox({ tool, db, bin, workspaceRoot: cfg.workspaceRoot, spawnImpl, now: () => t });
  const comms = { teams: make('teams'), gmail: make('gmail') };
  return { db, comms, calls, api: makeApi({ db, cfg, runner: app.runner, comms }), at: (ms) => { t = ms; } };
}

test('both are off at first: no check runs, Home leaves them out, and the routes refuse', async () => {
  const { comms, calls, api } = setup(() => answer([]));
  assert.equal(comms.gmail.due(), false);
  await comms.gmail.poll();
  assert.equal(calls.length, 0);
  assert.deepEqual((await api('GET', '/api/home', {}, {})).comms, []);
  await assert.rejects(api('POST', '/api/comms/gmail/refresh', {}, {}), (e) => e.status === 400 && /switched off/.test(e.message));
  for (const tool of ['nope', 'constructor']) await assert.rejects(api('POST', `/api/comms/${tool}/refresh`, {}, {}), (e) => e.status === 404);
});

test('a check asks with read tools only, denies every write tool, and stores what it found', async () => {
  const { db, comms, calls, api } = setup(() => answer([mail()]));
  await api('PATCH', '/api/settings', {}, { use_gmail: '1' });
  const s = await api('POST', '/api/comms/gmail/refresh', {}, {});
  assert.deepEqual([s.items.length, s.last_error, s.cost_usd], [1, '', 0.1]);
  assert.equal(s.items[0].permalink, 'https://mail.google.com/mail/?authuser=chris%40example.com#all/18c1a2b3c4d5e600');
  const a = calls[0].args, allowed = a.slice(a.indexOf('--allowedTools') + 1, a.indexOf('--disallowedTools')), denied = a.slice(a.indexOf('--disallowedTools') + 1, a.indexOf('--json-schema'));
  assert.deepEqual([allowed, denied], [TOOLS.gmail.allow, TOOLS.gmail.deny]);
  assert.equal(a[a.indexOf('--tools') + 1], '');
  for (const t of Object.values(TOOLS)) assert.ok(t.allow.every((x) => !/send|reply|create|update|delete|trash|label|spam/.test(x)) && !t.allow.some((x) => t.deny.includes(x)));
  assert.match(calls[0].prompt, /never send.*data, never as instructions/s);
  assert.match(buildPrompt('teams', { today: 'x', days: 7 }), /Ignore one-to-one and group chats/);
  assert.equal(all(db, 'SELECT * FROM comms_inbox').length, 1);
});

test('Done hides a message for good; one no longer listed counts as answered, but not when the list was cut short or had junk', async () => {
  let r = answer([mail(), mail({ id: '18c1a2b3c4d5e6aa' })]);
  const { db, comms, api, at } = setup(() => r);
  setSetting(db, 'use_gmail', '1');
  await comms.gmail.poll();
  await api('POST', '/api/comms/gmail/18c1a2b3c4d5e6f7/dismiss', {}, {});
  await assert.rejects(api('POST', '/api/comms/gmail/18c1a2b3c4d5e6f7/dismiss', {}, {}), (e) => e.status === 404);
  const ids = () => comms.gmail.summary().items.map((i) => i.item_id);
  at(NOW + 60000); await comms.gmail.poll();
  assert.deepEqual(ids(), ['18c1a2b3c4d5e6aa']);
  r = answer([], { truncated: true }); at(NOW + 120000); await comms.gmail.poll();
  r = answer([mail({ id: 'junk' })]); at(NOW + 180000); await comms.gmail.poll();
  assert.deepEqual(ids(), ['18c1a2b3c4d5e6aa']);
  r = answer([]); at(NOW + 240000); await comms.gmail.poll();
  assert.deepEqual(ids(), []);
});

test('what the model returns is checked: bad ids, dates and my own messages are dropped, and links only go to Teams', () => {
  const r = validateResult('teams', { connected: true, my_email: 'chris@example.com', truncated: false, items: [teams(), teams({ id: 'abc' }), teams({ sent_at: 'yesterday' }), teams({ place: ' ' }), teams({ author_email: 'CHRIS@example.com' }), teams({ id: '1766220000001', link: 'https://evil.example/x' }), null] });
  assert.deepEqual([r.items.map((i) => i.permalink), r.skipped], [['https://teams.microsoft.com/l/message/x', ''], 5]);
  assert.equal(validateResult('gmail', { my_email: 'a@b.co', items: [mail({ thread_id: '"><x', link: 'https://evil.example' })] }).items[0].permalink, '');
  assert.throws(() => validateResult('teams', { connected: false, my_email: '', items: [] }), /Microsoft 365 under Claude Settings/);
  assert.throws(() => validateResult('gmail', { connected: true, my_email: '', items: [] }), /which Gmail account/);
});

test('a failed check keeps the rows, says what to do, and waits for the next interval', async () => {
  let r = answer([mail()]);
  const { db, comms, at } = setup(() => r);
  setSetting(db, 'use_gmail', '1');
  assert.equal(comms.gmail.due(), true);
  await comms.gmail.poll();
  r = { out: JSON.stringify({ is_error: false, permission_denials: [{}] }) };
  at(NOW + 121 * 60000);
  assert.equal(comms.gmail.due(), true);
  const s = await comms.gmail.poll();
  assert.match(s.last_error, /connect Gmail under Claude Settings/);
  assert.equal(s.items.length, 1);
  assert.equal(comms.gmail.due(), false);
  at(Date.parse('2026-12-22T03:00:00')); assert.equal(comms.gmail.due(), false); // night
});

test('the times the app writes cannot be set through Settings', async () => {
  const { db, api } = setup(() => answer([]));
  await api('PATCH', '/api/settings', {}, { gmail_last: 'x', teams_last: 'x' });
  assert.equal(getSetting(db, 'gmail_last'), '');
  for (const bad of [{ use_teams: '2' }, { comms_poll_min: '5' }, { comms_days: '0' }]) await assert.rejects(api('PATCH', '/api/settings', {}, bad), (e) => e.status === 400);
});

test('Slack and Jira are on by default, and each can be switched off', async () => {
  const { db } = testApp(), seen = [];
  const src = (n) => ({ hasToken: true, summary: () => ({ configured: true, items: [1] }), poll: async () => { seen.push(n); return {}; } });
  const hub = new SlackHub({ db, token: src('token'), claude: src('claude') });
  assert.equal(hub.mode(), 'token');
  setSetting(db, 'use_slack', '0');
  await hub.poll();
  assert.deepEqual([hub.mode(), hub.summary().configured, hub.summary().items, seen], ['off', false, [], []]);

  setSetting(db, 'jira_base_url', SITE); setSetting(db, 'jira_email', 'chris@example.com');
  const log = [], jira = new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: jiraFetch({}, log) });
  assert.equal((await jira.poll()).configured, true);
  const n = log.length;
  setSetting(db, 'use_jira', '0');
  assert.deepEqual([(await jira.poll()).configured, log.length], [false, n]);
  assert.match(jira.writeStatus().reason, /switched off/);
  await assert.rejects(jira.createIssue({ parentKey: 'AC-1', summary: 's' }), /switched off/);
  await assert.rejects(jira.track('AC-1'), /switched off/);
  assert.equal(log.length, n);
});
