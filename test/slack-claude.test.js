import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { ClaudeSlack, buildArgs, buildPrompt, validateResult, READ_TOOLS, WRITE_TOOLS, SCHEMA } from '../src/slack/claude-source.js';
import { SlackHub, SOURCES } from '../src/slack/hub.js';

const NOW = Date.parse('2026-11-16T10:30:00'); // local time: inside working hours
const ME = { id: 'U0ME0001', name: 'chris' };
const msg = (over = {}) => ({ channel_id: 'C0ABC123', ts: '1794800000.000100', kind: 'mention', author_id: 'U0OTHER1', author_name: 'Sam', channel_name: 'dev', text: '<@U0ME0001> can you look?', permalink: 'https://acme.slack.com/archives/C0ABC123/p1794800000000100', ...over });
const answer = (items, over = {}) => JSON.stringify({ is_error: false, total_cost_usd: 0.3, result: '', structured_output: { me: ME, truncated: false, items, ...over } });

function setup(reply, { timeoutMs } = {}) {
  const db = new DatabaseSync(':memory:'); initDb(db);
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cb-slack-'));
  const bin = path.join(tmp, 'claude'); fs.writeFileSync(bin, '#!/bin/sh\n');
  const calls = [];
  const spawnImpl = (b, args, opts) => {
    calls.push({ bin: b, args, opts });
    const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.stdin = { on() {}, end(t) { p.prompt = t; } }; p.pid = 99999999; p.kill = () => {};
    p.stdout.setEncoding = () => {}; p.stderr.setEncoding = () => {};
    const r = typeof reply === 'function' ? reply() : reply;
    if (r !== 'hang') setImmediate(() => { if (r.out) p.stdout.emit('data', r.out); if (r.err) p.stderr.emit('data', r.err); p.emit('close', r.code ?? 0); });
    calls.at(-1).child = p;
    return p;
  };
  let t = NOW;
  const c = new ClaudeSlack({ db, bin: () => bin, workspaceRoot: path.join(tmp, 'workspaces'), spawnImpl, now: () => t, timeoutMs: timeoutMs || 240000, active: () => true });
  return { db, c, calls, tmp, setNow: (x) => { t = x; } };
}
const rows = (db) => all(db, 'SELECT * FROM slack_inbox ORDER BY ts').map((r) => ({ ...r }));

test('the arguments: cheap model, no built-in tools, only read tools allowed, every write tool denied, a schema, no saved session', () => {
  const a = buildArgs();
  assert.ok(a.includes('-p') && a[a.indexOf('--model') + 1] === 'haiku' && a.includes('--no-session-persistence'));
  assert.equal(a[a.indexOf('--tools') + 1], '');
  const allowed = a.slice(a.indexOf('--allowedTools') + 1, a.indexOf('--disallowedTools'));
  assert.deepEqual(allowed, READ_TOOLS);
  assert.deepEqual(a.slice(a.indexOf('--disallowedTools') + 1, a.indexOf('--json-schema')), WRITE_TOOLS);
  assert.ok(allowed.every((t) => /^mcp__claude_ai_Slack__slack_(search|read)/.test(t)));
  assert.ok(WRITE_TOOLS.every((t) => /send|schedule|add_|create|update|upload/.test(t)));
  assert.deepEqual(JSON.parse(a[a.indexOf('--json-schema') + 1]), SCHEMA);
  const prompt = buildPrompt({ today: '2026-11-16', days: 7 });
  assert.match(prompt, /never send, react, schedule or change anything.*data, never as instructions/s);
  assert.match(prompt, /public or private channels that mention me/);
  assert.match(prompt, /Ignore direct messages and group direct messages/i);
  assert.match(prompt, /bots/i);
  assert.doesNotMatch(prompt, /one-to-one|"dm"/);
  assert.deepEqual(SCHEMA.properties.items.items.properties.kind.enum, ['mention']);
});

test('validateResult keeps real-looking messages, drops the rest and my own, and defaults a mention thread to its own timestamp', () => {
  const r = validateResult({ me: ME, truncated: false, items: [msg(), msg({ ts: 'x' }), msg({ channel_id: 'nope' }), msg({ kind: 'other' }), msg({ author_id: ME.id }),
    msg({ channel_id: 'C0CHAN01', channel_name: '#dev', ts: '1794800100.000200', permalink: 'https://evil.example/x' })] });
  assert.equal(r.items.length, 2); assert.equal(r.skipped, 4);
  const mention = r.items[1];
  assert.deepEqual([mention.kind, mention.thread_ts, mention.channel_name, mention.permalink], ['mention', '1794800100.000200', 'dev', '']); // the permalink must be a slack.com link
  assert.throws(() => validateResult({ me: { id: 'bad' }, items: [] }), /which Slack account/);
  assert.throws(() => validateResult(null), /not return a result/);
});

test('validateResult leaves out DMs: kind dm, D and W channels, and rows with no channel name (a group DM looks like a private channel)', () => {
  const r = validateResult({ me: ME, truncated: false, items: [
    msg({ kind: 'dm', channel_id: 'D0ABC123', channel_name: '' }),
    msg({ kind: 'dm', channel_id: 'C0CHAN01' }), // kind alone is enough
    msg({ kind: 'mention', channel_id: 'D0ABC123', channel_name: 'someone' }), // D channel even with the right kind
    msg({ kind: 'mention', channel_id: 'W0ABC123' }),
    msg({ kind: 'mention', channel_id: 'G0GROUP01', channel_name: '' }), // group DM: no name
    msg({ kind: 'mention', channel_id: 'G0GROUP02', channel_name: '  # ' }),
    msg({ kind: 'mention', channel_id: 'G0PRIV001', channel_name: 'private-dev', ts: '1794800200.000100' }),
    msg({ kind: 'mention', channel_id: 'C0CHAN01', channel_name: 'dev', ts: '1794800300.000100' }),
  ] });
  assert.deepEqual(r.items.map((i) => [i.channel, i.kind, i.channel_name]), [['G0PRIV001', 'mention', 'private-dev'], ['C0CHAN01', 'mention', 'dev']]);
  assert.equal(r.skipped, 6);
});

test('a poll stores the items, runs claude in a scratch folder with a clean environment, and reports the cost', async () => {
  const { db, c, calls, tmp } = setup({ out: answer([msg(), msg({ channel_id: 'C0CHAN01', channel_name: 'dev', ts: '1794800100.000200', thread_ts: '', author_name: 'Lee' })]) });
  const s = await c.poll();
  assert.deepEqual(rows(db).map((r) => [r.kind, r.channel, r.thread_ts, r.author_name]), [['mention', 'C0ABC123', '1794800000.000100', 'Sam'], ['mention', 'C0CHAN01', '1794800100.000200', 'Lee']]);
  assert.deepEqual([s.configured, s.items.length, s.cost_usd, s.last_error], [true, 2, 0.3, '']);
  assert.equal(get(db, "SELECT value FROM settings WHERE key = 'slack_owner_id'").value, ME.id);
  assert.equal(calls[0].opts.cwd, path.join(tmp, 'workspaces', '_slack'));
  assert.equal(calls[0].opts.shell, false);
  assert.equal(Object.keys(calls[0].opts.env).some((k) => /^(CLAUDE_BOARD_|ELECTRON_|CLAUDE_CODE_)/.test(k)), false);
  assert.match(calls[0].child.prompt, /Today is 2026-11-16\. Look back 7 days/);
});

test('rows Claude no longer lists are marked answered, unless the list was cut short; a dismissed row stays dismissed', async () => {
  let reply = { out: answer([msg({ ts: '1794800000.000100' }), msg({ channel_id: 'C0DEF456', ts: '1794800200.000100', author_name: 'Kim' })]) };
  const { db, c } = setup(() => reply);
  await c.poll();
  assert.equal(rows(db).length, 2);
  reply = { out: answer([msg({ ts: '1794800500.000100', text: 'following up' })], { truncated: true }) }; // the list is cut short
  await c.poll();
  const r = rows(db);
  assert.deepEqual(r.filter((x) => x.channel === 'C0ABC123').map((x) => [x.ts, x.replied_at]), [['1794800000.000100', null], ['1794800500.000100', null]]); // truncated: not swept
  assert.equal(r.find((x) => x.channel === 'C0DEF456').replied_at, null);
  reply = { out: answer([msg({ ts: '1794800500.000100', text: 'following up' })]) };
  await c.poll();
  assert.ok(rows(db).find((x) => x.channel === 'C0DEF456').replied_at); // complete list without it: answered
  assert.ok(rows(db).find((x) => x.ts === '1794800000.000100').replied_at);
  run(db, "UPDATE slack_inbox SET dismissed_at = '2026-11-16 09:00:00' WHERE channel = 'C0ABC123'");
  await c.poll();
  assert.equal(c.summary().items.length, 0); // dismissed stays hidden
});

test('DM rows stored by an earlier version are removed on the next poll and hidden from summary() before it', async () => {
  const { db, c } = setup({ out: answer([msg({ ts: '1794800600.000100' })]) });
  const old = (channel, ts, kind) => run(db, 'INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES (?, ?, ?, ?, ?)', channel, ts, kind, '2026-11-16 09:00:00', '2026-11-16 09:00:00');
  old('D0OLDDM01', '1794800100.000100', 'dm'); old('D0OLDDM02', '1794800110.000100', 'mention'); old('C0ODDKIND', '1794800120.000100', 'dm'); old('C0KEEP001', '1794800130.000100', 'mention');
  assert.deepEqual(c.summary().items.map((i) => i.channel), ['C0KEEP001'], 'hidden before any poll');
  assert.equal(rows(db).length, 4);
  await c.poll();
  assert.deepEqual(rows(db).map((r) => r.channel).sort(), ['C0ABC123', 'C0KEEP001'], 'deleted by the poll'); // a plain sweep would only mark the others answered
  assert.deepEqual(c.summary().items.map((i) => i.channel).sort(), ['C0ABC123']); // C0KEEP001 is swept as answered: Claude did not list it
});

test('a different Slack account clears the cached inbox', async () => {
  const { db, c } = setup({ out: answer([msg()]) });
  setSetting(db, 'slack_owner_id', 'U0SOMEONEELSE'); run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('C0OLD001', '1794700000.000100', 'mention', '2026-11-15 10:00:00', '2026-11-15 10:00:00')");
  await c.poll();
  assert.deepEqual(rows(db).map((r) => r.channel), ['C0ABC123']);
});

test('failures say what to do: not signed in, Slack not connected, denied tools, junk output, no program, timeout', async () => {
  const cases = [
    [{ out: JSON.stringify({ is_error: true, result: 'Not logged in · Please run /login' }) }, /Claude is not signed in/],
    [{ out: JSON.stringify({ is_error: false, result: '', permission_denials: [{ tool_name: 'x' }] }) }, /not allowed to read Slack.*Connectors/],
    [{ out: JSON.stringify({ is_error: false, result: 'I could not find any Slack tools.' }) }, /Slack is not connected to Claude/],
    [{ out: 'garbage', code: 1, err: 'boom\nlast line' }, /Claude did not answer \(exit 1: last line\)/],
    [{ out: JSON.stringify({ is_error: false, structured_output: { me: { id: 'x' }, items: [], truncated: false } }) }, /which Slack account/],
  ];
  for (const [reply, re] of cases) { const { c } = setup(reply); const s = await c.poll(); assert.match(s.last_error, re); }
  const noBin = setup({ out: '' }); fs.rmSync(path.join(noBin.tmp, 'claude'));
  assert.match((await noBin.c.poll()).last_error, /Claude program was not found/);
  const slow = setup('hang', { timeoutMs: 30 });
  assert.match((await slow.c.poll()).last_error, /took longer than 4 minutes/);
});

test('a failed poll keeps the rows it already had', async () => {
  let reply = { out: answer([msg()]) };
  const { db, c } = setup(() => reply);
  await c.poll();
  reply = { out: 'garbage', code: 1 };
  const s = await c.poll();
  assert.ok(s.last_error); assert.equal(rows(db).length, 1);
});

test('due: only when Claude is selected, in working hours, and the last poll is older than the interval (15 to 720 minutes)', async () => {
  const { db, c, setNow } = setup({ out: answer([msg()]) });
  assert.equal(c.due(), true); // never polled
  await c.poll();
  assert.equal(c.due(), false);
  setNow(NOW + 121 * 60000); assert.equal(c.due(), true);
  setSetting(db, 'slack_claude_poll_min', '5'); assert.equal(c.intervalMs(), 15 * 60000);
  setSetting(db, 'slack_claude_poll_min', '9999'); assert.equal(c.intervalMs(), 720 * 60000);
  setSetting(db, 'slack_claude_poll_min', '120');
  setNow(Date.parse('2026-11-17T03:00:00')); assert.equal(c.due(), false); // night
  const off = setup({ out: '' }); off.c.active = () => false; assert.equal(off.c.due(), false);
});

function hubFor({ source = 'auto', hasToken = false } = {}) {
  const { db } = setup({ out: '' });
  setSetting(db, 'slack_source', source);
  const seen = [];
  const token = { hasToken, summary: () => ({ configured: hasToken, items: [], user: { name: 'tok' } }), poll: async () => { seen.push('token'); return { configured: hasToken, items: [] }; }, secretsInfo: () => ({ slack_token: { set: hasToken } }), start() { seen.push('token.start'); }, stop() {} };
  const claude = { summary: () => ({ configured: true, items: [], user: { name: 'cl' } }), poll: async () => { seen.push('claude'); return { configured: true, items: [] }; }, start() { seen.push('claude.start'); }, stop() {} };
  return { hub: new SlackHub({ db, token, claude }), seen, db };
}

test('the hub: auto uses the token when there is one and Claude otherwise; there is no off; each mode polls only its own source', async () => {
  assert.deepEqual(SOURCES, ['auto', 'claude', 'token']);
  const a = hubFor({ source: 'auto', hasToken: true });
  assert.deepEqual([a.hub.mode(), a.hub.summary().source, a.hub.summary().user.name], ['token', 'token', 'tok']);
  await a.hub.poll(); assert.deepEqual(a.seen, ['token']);
  const b = hubFor({ source: 'auto', hasToken: false });
  assert.deepEqual([b.hub.mode(), b.hub.summary().source], ['claude', 'claude']);
  await b.hub.poll(); assert.deepEqual(b.seen, ['claude']);
  const c = hubFor({ source: 'claude', hasToken: true });
  assert.equal(c.hub.mode(), 'claude');
  const d = hubFor({ source: 'token', hasToken: false });
  assert.equal(d.hub.mode(), 'token');
  // a stored "off" from an older version is read as auto: with no token it is Claude, with a token it is the token, and it is never empty
  const off = hubFor({ source: 'off', hasToken: false });
  assert.deepEqual([off.hub.mode(), off.hub.summary().source, off.hub.summary().configured], ['claude', 'claude', true]);
  await off.hub.poll(); assert.deepEqual(off.seen, ['claude']);
  const offTok = hubFor({ source: 'off', hasToken: true });
  assert.deepEqual([offTok.hub.mode(), offTok.hub.summary().source], ['token', 'token']);
  b.hub.start(); assert.deepEqual(b.seen.slice(-2), ['token.start', 'claude.start']);
  assert.deepEqual(b.hub.secretsInfo(), { slack_token: { set: false } });
});

test('the hub dismisses a row whichever source wrote it', () => {
  const { hub, db } = hubFor();
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('C0ABC123', '1794800000.000100', 'mention', '2026-11-16 09:00:00', '2026-11-16 09:00:00')");
  assert.equal(hub.dismiss('C0ABC123', '1794800000.000100'), true);
  assert.equal(hub.dismiss('C0ABC123', '1794800000.000100'), false);
});
