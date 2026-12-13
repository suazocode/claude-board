import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, all, get, run } from '../src/db.js';
import { SlackInbox } from '../src/slack/inbox.js';
import { SlackError } from '../src/slack/client.js';

const ME = 'U_ME';
const fresh = () => { const db = new DatabaseSync(':memory:'); initDb(db); return db; };
const fakeSecrets = (token) => ({ available: true, store: new Map(token ? [['slack_token', token]] : []), async get(k) { return this.store.get(k) || ''; }, async set(k, v) { this.store.set(k, v); }, async del(k) { this.store.delete(k); } });
const match = (o) => ({ ts: '1700000000.000100', text: 'hi', user: 'U_X', username: 'natalie', channel: { id: 'C1', name: 'general' }, permalink: 'https://acme.slack.com/archives/C1/p1700000000000100', ...o });

// Routes each Slack method to a canned body; records the calls. `responses` maps method -> body or function(params).
function fakeFetch(responses, log = []) {
  return async (url, init) => {
    const method = new URL(url).pathname.replace('/api/', '');
    const params = Object.fromEntries(new URLSearchParams(init.body));
    log.push({ method, params, auth: init.headers.authorization });
    const r = responses[method];
    if (r === undefined) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: `unstubbed ${method}` }) };
    const body = typeof r === 'function' ? r(params) : r;
    if (body && body.__status) return { ok: false, status: body.__status, headers: { get: (k) => body.__headers?.[k] ?? null }, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, ...body }) };
  };
}
const base = () => ({
  'auth.test': { user_id: ME, user: 'chris' },
  'search.messages': { messages: { matches: [] } },
  'conversations.replies': { messages: [] },
  'users.info': (p) => ({ user: { id: p.user, name: 'someone', real_name: 'Some One', profile: { display_name: '' } } }),
});

test('a mention without a reply is listed; one answered later by me is not; my own messages are ignored; only the mention search runs', async () => {
  const db = fresh();
  const responses = base();
  responses['search.messages'] = { messages: { matches: [
    match({ ts: '1700000300.000000', channel: { id: 'C_ANSWERED', name: 'a' }, text: `<@${ME}> ping?` }),
    match({ ts: '1700000200.000000', channel: { id: 'C_OPEN', name: 'open-channel' }, text: `<@${ME}> still waiting` }),
    match({ ts: '1700000100.000000', channel: { id: 'C_MINE', name: 'm' }, user: ME, username: 'chris', text: 'my own' }),
  ] } };
  responses['conversations.replies'] = (p) => ({ messages: p.channel === 'C_ANSWERED' ? [{ ts: '1700000400.000000', user: ME, text: 'pong' }] : [] });
  const log = [];
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(responses, log), now: () => 1700000500000 });
  const s = await inbox.poll();
  assert.equal(s.configured, true);
  assert.deepEqual(s.user, { id: ME, name: 'chris' });
  assert.deepEqual(s.items.map((i) => [i.channel, i.kind, i.author_name, i.channel_name]), [['C_OPEN', 'mention', 'natalie', 'open-channel']]);
  assert.equal(get(db, "SELECT replied_at FROM slack_inbox WHERE channel = 'C_ANSWERED'").replied_at !== null, true);
  assert.equal(get(db, "SELECT COUNT(*) n FROM slack_inbox WHERE channel = 'C_MINE'").n, 0);
  assert.ok(log.every((l) => l.auth === 'Bearer xoxp-test-token'));
  const searches = log.filter((l) => l.method === 'search.messages');
  assert.equal(searches.length, 1);
  assert.match(searches[0].params.query, new RegExp(`^<@${ME}> after:\\d{4}-\\d\\d-\\d\\d$`));
  assert.ok(log.every((l) => !String(l.params.query || '').includes('is:dm')), 'no DM search is ever issued');
  assert.equal(log.filter((l) => l.method === 'conversations.history').length, 0);
  assert.equal(log.filter((l) => l.method === 'conversations.replies').length, 2); // not for my own message
});

test('a mention replied to in its thread is not listed; permalink thread_ts is used; names fall back to users.info', async () => {
  const db = fresh();
  const responses = base();
  responses['search.messages'] = { messages: { matches: [
    match({ ts: '1700000200.000000', channel: { id: 'C1', name: 'exposure-squad' }, username: undefined, user: 'U_BEN', text: `<@${ME}> ready?`, permalink: 'https://acme.slack.com/archives/C1/p1700000200000000?thread_ts=1700000100.000000&cid=C1' }),
    match({ ts: '1700000050.000000', channel: { id: 'C2', name: 'general' }, user: 'U_DSP', username: 'dsp', text: `<@${ME}> thoughts?` }),
  ] } };
  responses['conversations.replies'] = (p) => ({ messages: p.channel === 'C1' && p.ts === '1700000100.000000' ? [{ ts: '1700000250.000000', user: ME, text: 'yes' }] : [] });
  const log = [];
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(responses, log), now: () => 1700000500000 });
  const s = await inbox.poll();
  assert.deepEqual(s.items.map((i) => [i.channel, i.kind, i.author_name, i.channel_name, i.thread_ts]), [['C2', 'mention', 'dsp', 'general', '1700000050.000000']]);
  assert.equal(get(db, "SELECT thread_ts FROM slack_inbox WHERE channel = 'C1'").thread_ts, '1700000100.000000');
  assert.equal(log.filter((l) => l.method === 'users.info').length, 1);
  await inbox.poll(); // the name is cached and the answered row is not re-checked
  assert.equal(log.filter((l) => l.method === 'users.info').length, 1);
  assert.equal(log.filter((l) => l.method === 'conversations.replies').length, 3); // C1 and C2 on the first poll, only the still-open C2 on the second
});

test('dismiss hides a message; replied or dismissed rows older than the window are deleted', async () => {
  const db = fresh();
  const responses = base();
  responses['search.messages'] = { messages: { matches: [match({ ts: '1700000200.000000', channel: { id: 'C1', name: 'general' } })] } };
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(responses), now: () => 1700000500000 });
  await inbox.poll();
  assert.equal(inbox.dismiss('C1', '1700000200.000000'), true);
  assert.equal(inbox.dismiss('C1', 'nope'), false);
  assert.deepEqual(inbox.summary().items, []);
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('OLD', '1.0', 'mention', '2000-01-01 00:00:00', '2000-01-01 00:00:00')");
  await inbox.poll();
  assert.equal(get(db, "SELECT COUNT(*) n FROM slack_inbox WHERE channel = 'OLD'").n, 0);
});

test('a 429 ends the poll, keeps the rows and reports; a bad token sets last_error; no token means not configured', async () => {
  const db = fresh();
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('C9', '1700000400.000000', 'mention', '2023-11-14 22:20:00', '2023-11-14 22:20:00')");
  const r429 = base(); r429['search.messages'] = { __status: 429, __headers: { 'retry-after': '12' } };
  let s = await new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(r429), now: () => 1700000500000 }).poll();
  assert.match(s.last_error, /rate limit.*12/);
  assert.equal(s.items.length, 1);
  const bad = base(); bad['auth.test'] = { ok: false, error: 'invalid_auth' };
  s = await new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(bad) }).poll();
  assert.match(s.last_error, /invalid_auth/);
  s = await new SlackInbox({ db, secrets: fakeSecrets(''), fetchImpl: fakeFetch(base()) }).poll();
  assert.deepEqual([s.configured, s.user, s.last_error], [false, null, '']);
});

test('setToken checks the token first and stores only a good one; clearToken wipes the cache', async () => {
  const db = fresh();
  const secrets = fakeSecrets('');
  const good = base();
  const inbox = new SlackInbox({ db, secrets, fetchImpl: fakeFetch(good) });
  const bad = base(); bad['auth.test'] = { ok: false, error: 'invalid_auth' };
  inbox.fetchImpl = fakeFetch(bad);
  await assert.rejects(inbox.setToken('xoxp-bad'), /invalid_auth/);
  assert.equal(secrets.store.has('slack_token'), false);
  inbox.fetchImpl = fakeFetch(good);
  assert.deepEqual(await inbox.setToken('xoxp-good'), { ok: true, user: { id: ME, name: 'chris' } });
  assert.equal(secrets.store.get('slack_token'), 'xoxp-good');
  assert.equal(inbox.secretsInfo().slack_token.set, true);
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES ('C1', '1.0', 'mention', '2026-01-01 00:00:00', '2026-01-01 00:00:00')");
  await inbox.clearToken();
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 0);
  assert.deepEqual(inbox.secretsInfo(), { slack_token: { set: false, user: null, checked_at: null } });
  await assert.rejects(inbox.setToken(''), /token/);
});

test('rejects a permalink that is not on slack.com', async () => {
  const db = fresh();
  const responses = base();
  responses['search.messages'] = { messages: { matches: [match({ permalink: 'https://evil.example/x' })] } };
  const s = await new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(responses), now: () => 1700000500000 }).poll();
  assert.equal(s.items[0].permalink, '');
});

test('start polls on a timer read from settings and stop clears it', async () => {
  const db = fresh();
  run(db, "INSERT INTO settings (key, value) VALUES ('slack_poll_min', '1')");
  const log = [];
  const searches = () => log.filter((l) => l.method === 'search.messages').length;
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(base(), log), minuteMs: 5 });
  inbox.start();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(searches() >= 2, 'the timer fired at least once after the first poll'); // one search per poll
  inbox.stop();
  await inbox.polling;
  const n = searches();
  await new Promise((r) => setTimeout(r, 20)); // 4 intervals
  assert.equal(searches(), n, 'no polls after stop');
});

test('stop while a poll is in flight does not re-arm the timer', async () => {
  const db = fresh();
  run(db, "INSERT INTO settings (key, value) VALUES ('slack_poll_min', '1')");
  const log = [];
  const inner = fakeFetch(base(), log);
  let release; const gate = new Promise((r) => { release = r; });
  let first = true;
  const fetchImpl = async (url, init) => { if (first) { first = false; await gate; } return inner(url, init); };
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl, minuteMs: 5 });
  inbox.start();
  inbox.stop();
  setTimeout(release, 0); // the poll is really in flight when stop() runs
  await inbox.polling;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(log.filter((l) => l.method === 'search.messages').length, 1, 'only the poll that was already running');
});

test('start, stop and start again while a poll is in flight leaves one timer chain', async () => {
  const db = fresh();
  run(db, "INSERT INTO settings (key, value) VALUES ('slack_poll_min', '1')");
  const log = [];
  const inner = fakeFetch(base(), log);
  let release; const gate = new Promise((r) => { release = r; });
  let first = true;
  const fetchImpl = async (url, init) => { if (first) { first = false; await gate; } return inner(url, init); };
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl, minuteMs: 20 });
  inbox.start(); // poll 1 is stuck on the gate
  inbox.stop();
  inbox.start(); // joins the same in-flight poll
  setTimeout(release, 0); // the poll is really in flight across stop() and start()
  await new Promise((r) => setTimeout(r, 70)); // ~3 intervals
  inbox.stop();
  await inbox.polling;
  // One chain: about one auth.test-free poll (1 search) per 20 ms. Two chains would roughly double it.
  const polls = log.filter((l) => l.method === 'search.messages').length;
  assert.ok(polls >= 2 && polls <= 5, `polls ${polls}`);
});

// A search that returns `matches()` for the mention query; `replies` maps channel -> conversations.replies messages.
const mentionRun = (matches, replies = {}) => {
  const r = base();
  r['search.messages'] = () => ({ messages: { matches: matches() } });
  r['conversations.replies'] = (p) => ({ messages: replies[p.channel] || [] });
  return r;
};

test('one failing lookup stores the row unchecked and the poll still counts as fetched', async () => {
  const db = fresh();
  const r = mentionRun(() => [match({ ts: '1700000300.000000', channel: { id: 'C_GONE', name: 'gone' } }), match({ ts: '1700000200.000000', channel: { id: 'C_OK', name: 'ok' } })]);
  r['conversations.replies'] = (p) => (p.channel === 'C_GONE' ? { ok: false, error: 'channel_not_found' } : { messages: [] });
  const s = await new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(r), now: () => 1700000500000 }).poll();
  assert.deepEqual(s.items.map((i) => i.channel), ['C_GONE', 'C_OK']);
  assert.match(s.last_error, /channel_not_found/);
  assert.equal(s.fetched_at, '2023-11-14 22:21:40');
});

test('a token for a different person wipes the inbox; the same person re-entering a token keeps it', async () => {
  const db = fresh();
  const as = (id) => { const r = base(); r['auth.test'] = { user_id: id, user: id.toLowerCase() }; return fakeFetch(r); };
  const inbox = new SlackInbox({ db, secrets: fakeSecrets(''), fetchImpl: as(ME) });
  await inbox.setToken('xoxp-first');
  run(db, "INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at, dismissed_at) VALUES ('C1', '1.0', 'mention', '2026-01-01 00:00:00', '2026-01-01 00:00:00', '2026-01-01 00:00:00')");
  inbox.names.set('U_X', 'natalie');
  await inbox.setToken('xoxp-rotated');
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 1);
  assert.equal(inbox.names.size, 1);
  inbox.fetchImpl = as('U_OTHER');
  assert.deepEqual(await inbox.setToken('xoxp-someone-else'), { ok: true, user: { id: 'U_OTHER', name: 'u_other' } });
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 0);
  assert.equal(inbox.names.size, 0);
});

test('setToken for another person waits for a poll still running on the old token before wiping', async () => {
  const db = fresh();
  const users = { 'Bearer xoxp-person-a': 'U_A', 'Bearer xoxp-person-b': 'U_B' };
  const r = mentionRun(() => [match({ ts: '1700000200.000000', channel: { id: 'C_A', name: 'a' } })]);
  r['auth.test'] = undefined;
  const inner = fakeFetch(r);
  let release; const gate = new Promise((res) => { release = res; });
  const fetchImpl = async (url, init) => {
    const method = new URL(url).pathname.replace('/api/', '');
    const id = users[init.headers.authorization];
    if (method === 'auth.test') return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, user_id: id, user: id.toLowerCase() }) };
    if (method === 'search.messages' && id === 'U_A') await gate;
    return inner(url, init);
  };
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-person-a'), fetchImpl, now: () => 1700000500000 });
  const polled = inbox.poll(); // A's poll is stuck on search.messages
  await new Promise((res) => setTimeout(res, 5));
  assert.deepEqual(inbox.user, { id: 'U_A', name: 'u_a' });
  const switched = inbox.setToken('xoxp-person-b');
  await new Promise((res) => setTimeout(res, 5));
  release();
  await Promise.all([polled, switched]);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 0);
  assert.deepEqual(inbox.user, { id: 'U_B', name: 'u_b' });
});

test('app and bot messages are not stored', async () => {
  const db = fresh();
  const r = base();
  r['search.messages'] = { messages: { matches: [
    match({ ts: '1700000300.000000', channel: { id: 'C_BOT', name: 'b' }, user: undefined, bot_id: 'B1' }),
    match({ ts: '1700000290.000000', channel: { id: 'C_SUB', name: 's' }, subtype: 'bot_message' }),
    match({ ts: '1700000280.000000', channel: { id: 'C1', name: 'general' }, bot_id: 'B2' }),
    match({ ts: '1700000250.000000', channel: { id: 'C2', name: 'dev' }, text: `<@${ME}> look` }),
  ] } };
  const log = [];
  const s = await new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(r, log), now: () => 1700000500000 }).poll();
  assert.deepEqual(s.items.map((i) => [i.channel, i.kind]), [['C2', 'mention']]);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 1);
  assert.deepEqual(log.filter((l) => l.method.startsWith('conversations.')).map((l) => [l.method, l.params.channel]), [['conversations.replies', 'C2']]);
});

test('a mention that lands in a 1:1 DM or a group DM is not stored and never looked up', async () => {
  const db = fresh();
  const r = base();
  r['search.messages'] = { messages: { matches: [
    match({ ts: '1700000400.000000', channel: { id: 'D2', is_im: true, name: 'U_X' }, text: `<@${ME}> in a DM` }),
    match({ ts: '1700000390.000000', channel: { id: 'G9', is_mpim: true, name: 'mpdm-natalie--ben--chris-1' }, text: `<@${ME}> in a group DM` }),
    match({ ts: '1700000380.000000', channel: { id: 'D3', name: 'U_Y' }, text: `<@${ME}> D id, no flags` }),
    match({ ts: '1700000370.000000', channel: { id: 'C7', is_im: true, name: 'odd' }, text: `<@${ME}> is_im flag on a C id` }),
    match({ ts: '1700000360.000000', channel: { id: 'C7', is_mpim: true, name: 'odd' }, text: `<@${ME}> is_mpim flag on a C id` }),
    match({ ts: '1700000250.000000', channel: { id: 'C1', name: 'general' }, text: `<@${ME}> in a channel` }),
  ] } };
  const log = [];
  const s = await new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(r, log), now: () => 1700000500000 }).poll();
  assert.deepEqual(s.items.map((i) => [i.channel, i.kind, i.channel_name]), [['C1', 'mention', 'general']]);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 1);
  assert.deepEqual(log.filter((l) => l.method.startsWith('conversations.')).map((l) => l.params.channel), ['C1']);
});

test('DM rows stored by an earlier version are removed on the next poll and hidden from summary() before it', async () => {
  const db = fresh();
  const dmRow = (channel, ts, kind) => run(db, 'INSERT INTO slack_inbox (channel, ts, kind, posted_at, fetched_at) VALUES (?, ?, ?, ?, ?)', channel, ts, kind, '2023-11-14 22:00:00', '2023-11-14 22:00:00');
  dmRow('D1', '1700000100.000000', 'dm'); dmRow('D2', '1700000110.000000', 'mention'); dmRow('C5', '1700000120.000000', 'dm'); dmRow('C6', '1700000130.000000', 'mention');
  const r = mentionRun(() => []);
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(r), now: () => 1700000500000 });
  inbox.hasToken = true;
  assert.deepEqual(inbox.summary().items.map((i) => i.channel), ['C6'], 'hidden before any poll');
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 4);
  await inbox.poll();
  assert.deepEqual(all(db, 'SELECT channel FROM slack_inbox ORDER BY channel').map((x) => x.channel), ['C6'], 'deleted by the poll');
});

test('a revoked token forgets the cached user', async () => {
  const db = fresh();
  let revoked = false;
  const r = base();
  r['search.messages'] = () => (revoked ? { ok: false, error: 'token_revoked' } : { messages: { matches: [] } });
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(r), now: () => 1700000500000 });
  assert.deepEqual((await inbox.poll()).user, { id: ME, name: 'chris' });
  revoked = true;
  const s = await inbox.poll();
  assert.match(s.last_error, /token_revoked/);
  assert.equal(s.user, null);
});

test('a Keychain failure never echoes the token', async () => {
  const secrets = fakeSecrets('');
  secrets.set = async () => { throw new Error('security: could not add xoxp-leaky-token to login keychain'); };
  const inbox = new SlackInbox({ db: fresh(), secrets, fetchImpl: fakeFetch(base()) });
  await assert.rejects(inbox.setToken('xoxp-leaky-token'), (e) => e.message.includes('[redacted]') && !e.message.includes('xoxp-leaky-token'));
});

test('a 429 from users.info ends the poll like any other rate limit', async () => {
  const db = fresh();
  const r = mentionRun(() => [match({ ts: '1700000200.000000', channel: { id: 'C1', name: 'general' }, username: undefined, user: 'U_BEN' })]);
  r['users.info'] = { __status: 429, __headers: { 'retry-after': '7' } };
  const s = await new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(r), now: () => 1700000500000 }).poll();
  assert.match(s.last_error, /rate limit.*7/);
  assert.equal(s.fetched_at, null);
});

test('the inbox owner survives a revoked token: same person keeps rows and dismissals, another person wipes them', async () => {
  const db = fresh();
  let revoked = false;
  const people = { 'Bearer xoxp-test-token': ME, 'Bearer xoxp-rotated': ME, 'Bearer xoxp-someone-else': 'U_OTHER' };
  const r = mentionRun(() => [match({ ts: '1700000200.000000', channel: { id: 'C1', name: 'one' } }), match({ ts: '1700000100.000000', channel: { id: 'C2', name: 'two' } })]);
  const inner = fakeFetch(r);
  const fetchImpl = async (url, init) => {
    const method = new URL(url).pathname.replace('/api/', '');
    const id = people[init.headers.authorization];
    if (method === 'auth.test') return { ok: true, status: 200, headers: { get: () => null }, json: async () => (revoked && init.headers.authorization === 'Bearer xoxp-test-token' ? { ok: false, error: 'token_revoked' } : { ok: true, user_id: id, user: id.toLowerCase() }) };
    if (revoked && init.headers.authorization === 'Bearer xoxp-test-token') return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: false, error: 'token_revoked' }) };
    return inner(url, init);
  };
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl, now: () => 1700000500000 });
  await inbox.poll();
  assert.equal(get(db, "SELECT value FROM settings WHERE key = 'slack_owner_id'").value, ME);
  inbox.dismiss('C2', '1700000100.000000');
  revoked = true;
  const s = await inbox.poll();
  assert.match(s.last_error, /token_revoked/);
  assert.equal(inbox.user, null);
  await inbox.setToken('xoxp-rotated');
  assert.deepEqual(all(db, 'SELECT channel, dismissed_at IS NOT NULL d FROM slack_inbox ORDER BY channel').map((x) => [x.channel, x.d]), [['C1', 0], ['C2', 1]]);
  await inbox.setToken('xoxp-someone-else');
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 0);
  assert.equal(get(db, "SELECT value FROM settings WHERE key = 'slack_owner_id'").value, 'U_OTHER');
  await inbox.clearToken();
  assert.equal(get(db, "SELECT value FROM settings WHERE key = 'slack_owner_id'").value, '');
});

test('a poll asked for while setToken is writing the Keychain waits and runs as the new person', async () => {
  const db = fresh();
  const people = { 'Bearer xoxp-person-a': 'U_A', 'Bearer xoxp-person-b': 'U_B' };
  const log = [];
  const fetchImpl = async (url, init) => {
    const method = new URL(url).pathname.replace('/api/', '');
    const id = people[init.headers.authorization];
    log.push({ method, id });
    const body = method === 'auth.test' ? { user_id: id, user: id.toLowerCase() }
      : method === 'search.messages' ? { messages: { matches: [match({ ts: '1700000200.000000', channel: { id: `C_${id}`, name: 'general' } })] } }
      : { messages: [] };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true, ...body }) };
  };
  const secrets = fakeSecrets('xoxp-person-a');
  let release; const gate = new Promise((res) => { release = res; });
  const plainSet = secrets.set;
  secrets.set = async function (k, v) { await gate; return plainSet.call(this, k, v); };
  const inbox = new SlackInbox({ db, secrets, fetchImpl, now: () => 1700000500000 });
  await inbox.poll(); // A's inbox: C_U_A
  const switched = inbox.setToken('xoxp-person-b');
  await new Promise((res) => setTimeout(res, 5)); // auth.test for B has run; the Keychain write is held
  assert.ok(inbox.switching, 'the switch is in progress');
  const refreshed = inbox.poll();
  setTimeout(release, 0);
  const [, s] = await Promise.all([switched, refreshed]);
  assert.deepEqual(s.user, { id: 'U_B', name: 'u_b' });
  assert.deepEqual(s.items.map((i) => i.channel), ['C_U_B']);
  assert.deepEqual(all(db, 'SELECT channel FROM slack_inbox').map((x) => x.channel), ['C_U_B']);
  assert.equal(log.filter((l) => l.method === 'search.messages' && l.id === 'U_A').length, 1, 'only the first poll searched as A');
});

test('clearToken waits for a poll in flight: the table ends empty and nothing is listed', async () => {
  const db = fresh();
  const inner = fakeFetch(mentionRun(() => [match({ ts: '1700000200.000000', channel: { id: 'C_OPEN', name: 'open' } })]));
  let release; const gate = new Promise((res) => { release = res; });
  const fetchImpl = async (url, init) => { if (new URL(url).pathname === '/api/search.messages') await gate; return inner(url, init); };
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl, now: () => 1700000500000 });
  const polled = inbox.poll(); // stuck on search.messages
  await new Promise((res) => setTimeout(res, 5));
  const cleared = inbox.clearToken();
  await new Promise((res) => setTimeout(res, 5));
  release();
  await Promise.all([polled, cleared]);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 0);
  assert.deepEqual(inbox.summary().items, []);
  assert.equal(inbox.summary().configured, false);
});

test('summary lists no rows while there is no token', async () => {
  const db = fresh();
  const inbox = new SlackInbox({ db, secrets: fakeSecrets('xoxp-test-token'), fetchImpl: fakeFetch(mentionRun(() => [match({ ts: '1700000200.000000', channel: { id: 'C_OPEN', name: 'open' } })])), now: () => 1700000500000 });
  assert.equal((await inbox.poll()).items.length, 1);
  inbox.hasToken = false; // e.g. the Keychain entry went away; the cached row is still in the table
  assert.equal(get(db, 'SELECT COUNT(*) n FROM slack_inbox').n, 1);
  assert.deepEqual(inbox.summary().items, []);
});

test('a malformed token in the Keychain lands in last_error instead of rejecting', async () => {
  const inbox = new SlackInbox({ db: fresh(), secrets: fakeSecrets('xoxp bad token with spaces'), fetchImpl: fakeFetch(base()) });
  const s = await inbox.poll();
  assert.match(s.last_error, /printable ASCII/);
  assert.deepEqual(s.items, []);
});

test('setToken on a host without a Keychain rejects with a SlackError', async () => {
  const secrets = { available: false, async get() { return ''; }, async set() { throw new Error('Keychain not available on this platform'); }, async del() {} };
  const inbox = new SlackInbox({ db: fresh(), secrets, fetchImpl: fakeFetch(base()) });
  await assert.rejects(inbox.setToken('xoxp-test-token'), (e) => e instanceof SlackError && /Keychain/.test(e.message));
});
