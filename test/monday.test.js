import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, get, all } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { makeMondayClient, API_VERSION } from '../src/monday/client.js';
import { itemToTicket, statusOf, priorityOf, mondayUrl } from '../src/monday/map.js';
import { MondaySync } from '../src/monday/sync.js';
import { makeApi } from '../src/api.js';
import { testApp } from './helpers.js';
import { reply, deferred } from './jira-fake.js';

const TOKEN = 'monday-test-token-value', NOW = Date.parse('2026-12-20T12:00:00Z');
const status = (label, is_done = false, title = 'Status') => ({ id: title.toLowerCase(), type: 'status', text: label, column: { title }, label, is_done });
const people = (ids, text = '', kind = 'person') => ({ id: 'people', type: 'people', text, column: { title: 'Owner' }, persons_and_teams: ids.map((id) => ({ id, kind })) });
const item = (id, over = {}) => ({ id, name: `Item ${id}`, url: `https://acme.monday.com/boards/1/pulses/${id}`, state: 'active', updated_at: '2026-12-20T10:00:00Z', board: { id: '1', name: 'Roadmap' }, group: { title: 'Now' },
  column_values: [status('Working on it'), people(['7'], 'Chris')], ...over });

// A fake monday.com. `world` is read live: { me, items (all by id), mine (ids assigned to me), pages, fail }.
function fakeMonday(world, log = []) {
  return async (url, init) => {
    const { query, variables } = JSON.parse(init.body);
    log.push({ url: String(url), query, variables, headers: init.headers, redirect: init.redirect });
    if (world.fail) { const f = world.fail({ query, variables }); if (f) return f; }
    const find = (ids) => ids.map((i) => world.items[i]).filter(Boolean);
    if (/\bme \{/.test(query)) return reply({ data: { me: { id: '7', name: 'Chris' } } });
    if (/updates\(/.test(query)) return reply({ data: { items: find(variables.ids).map((i) => ({ id: i.id, updates: i.update ? [i.update] : [] })) } });
    if (/items_page\(limit/.test(query) && /next_items_page/.test(query)) return reply({ data: { next_items_page: { cursor: null, items: find(world.page2 || []) } } });
    if (/items_page/.test(query)) return reply({ data: Object.fromEntries(Object.keys(variables).filter((k) => k[0] === 'b').map((k) => [`p${k.slice(1)}`, [{ items_page: { cursor: world.page2 ? 'c1' : null, items: k === 'b0' ? find(world.mine) : [] } }]])) });
    if (/columns\(types/.test(query)) return reply({ data: { boards: variables.ids.map((id) => ({ id, columns: id === '9' ? [] : [{ id: 'people' }, { id: 'reviewer' }] })) } });
    if (/boards\(limit/.test(query)) return reply({ data: { boards: [{ id: '1', name: 'Roadmap', type: 'board', workspace: { name: 'Main' } }, { id: '2', name: 'Subitems of Roadmap', type: 'sub_items_board', workspace: null }] } });
    return reply({ data: { items: find(variables.ids) } });
  };
}
function setup(world, { boards = [{ id: '1', name: 'Roadmap' }], token = TOKEN, on = '1' } = {}) {
  const app = testApp(), { db } = app, log = [], notes = [];
  setSetting(db, 'use_monday', on); setSetting(db, 'monday_boards', JSON.stringify(boards));
  const store = new Map(token ? [['monday_token', token]] : []);
  const secrets = { available: true, async get(k) { return store.get(k) || ''; }, async set(k, v) { store.set(k, v); }, async del(k) { store.delete(k); } };
  let t = NOW;
  const monday = new MondaySync({ db, secrets, fetchImpl: fakeMonday(world, log), now: () => t, notify: (n) => notes.push(n), log: () => {} });
  const api = makeApi({ db, cfg: app.cfg, runner: app.runner, monday });
  return { db, monday, api, log, notes, store, pass: (ms) => { t += ms; } };
}
const ticket = (db, id) => get(db, "SELECT * FROM tickets WHERE source = 'monday' AND source_ref = ?", id);

test('the client sends only queries, to one address, with a pinned version, and never shows the token', async () => {
  const log = [];
  const q = makeMondayClient({ token: TOKEN, fetchImpl: fakeMonday({ items: {} }, log) });
  await q('query { me { id name } }');
  assert.deepEqual([log[0].url, log[0].headers.authorization, log[0].headers['api-version'], log[0].redirect], ['https://api.monday.com/v2', TOKEN, API_VERSION, 'error']);
  await assert.rejects(q('mutation { delete_item(item_id: 1) { id } }'), /only queries/);
  await assert.rejects(q('query { me { id } } mutation X { a }'), /only queries/);
  assert.equal(log.length, 1);
  assert.throws(() => makeMondayClient({ token: 'has a space' }), /printable/);
  const failing = (body, o) => makeMondayClient({ token: TOKEN, fetchImpl: async () => reply(body, o) })('query { me { id } }');
  await assert.rejects(failing({ errors: [{ message: `bad ${TOKEN}` }], data: { me: null } }), (e) => /\[redacted\]/.test(e.message) && !e.message.includes(TOKEN)); // HTTP 200 with errors is an error
  await assert.rejects(failing({ errors: [{ message: 'x', extensions: { code: 'COMPLEXITY_BUDGET_EXHAUSTED' } }] }), (e) => e.code === 'rate');
  await assert.rejects(failing({}, { status: 429 }), (e) => e.code === 'rate');
  await assert.rejects(failing({ errors: [{ message: 'Not Authenticated' }] }, { status: 401 }), (e) => e.code === 'auth');
  await assert.rejects(failing({}, { status: 500 }), /http 500/);
});

test('labels map to board statuses and priorities; only monday.com links are kept', () => {
  const cases = { 'Working on it': 'in_progress', Stuck: 'in_progress', 'In progress': 'in_progress', 'Not started': 'backlog', 'To Do': 'backlog', 'Waiting for review': 'in_review', Done: 'done', Whatever: 'backlog', '': 'backlog' };
  for (const [label, want] of Object.entries(cases)) assert.equal(statusOf(label, false), want, label);
  assert.equal(statusOf('Shipped', true), 'done'); // the board's own done mark
  assert.deepEqual(['Critical ⚠️', 'High', 'Medium', 'Low', ''].map(priorityOf), [1, 1, 2, 3, 2]);
  assert.deepEqual([mondayUrl('https://acme.monday.com/x'), mondayUrl('https://monday.com.evil.example/x'), mondayUrl('javascript:alert(1)'), mondayUrl('http://acme.monday.com/x')], ['https://acme.monday.com/x', '', '', '']);
  const t = itemToTicket(item('5', { column_values: [status('High', false, 'Priority'), status('Stuck'), people(['8'], 'Sam'), { id: 'n', type: 'long_text', text: 'More detail', column: { title: 'Notes' } }] }), '7');
  assert.deepEqual([t.status, t.priority, t.monday_status, t.monday_assignee], ['in_progress', 1, 'Stuck', 'Sam']); // Priority is not taken for the status
  assert.equal(t.body, 'From the monday.com board Roadmap, group Now.\nhttps://acme.monday.com/boards/1/pulses/5\n\n**Notes**\n\nMore detail');
});

test('a sync imports my open items into the lane, once, with the latest update and one notification; finished ones stay out', async () => {
  const world = { items: { 10: item('10', { update: { text_body: 'please look', created_at: '2026-12-20T09:00:00Z', creator: { name: 'Sam' } } }), 11: item('11', { column_values: [status('Done', true), people(['7'])] }), 12: item('12') }, mine: ['10', '11'], page2: ['12'] };
  const { db, monday, log, notes } = setup(world);
  const s = await monday.poll();
  assert.deepEqual([s.last_error, s.configured, s.lane, s.last_result.created], ['', true, 2, 2]);
  const t = ticket(db, '10');
  assert.deepEqual([t.title, t.status, t.jira_inbox, t.monday_board, t.monday_status, t.monday_assignee, t.monday_comment, t.monday_comment_by], ['Item 10', 'in_progress', 1, 'Roadmap', 'Working on it', '', 'please look', 'Sam']);
  assert.equal(ticket(db, '11'), undefined);
  assert.ok(ticket(db, '12')); // the second page
  assert.deepEqual([notes.length, notes[0].title], [1, 'New from monday.com']);
  const asked = log.find((l) => /boards\(ids: \$b0\)/.test(l.query)).variables.q0;
  assert.deepEqual([asked.operator, asked.rules.map((r) => [r.column_id, r.compare_value[0]])], ['or', [['people', 'assigned_to_me'], ['reviewer', 'assigned_to_me']]]);
  const before = log.length;
  assert.equal((await monday.poll()).last_result.created, 0);
  assert.equal(log.length - before, 2, 'a quiet poll is one request per page: columns and the user are remembered');
  assert.equal(notes.length, 1);
});

test('status and priority follow monday.com until the ticket is moved by hand; Done here stays Done; edits stay', async () => {
  const world = { items: { 10: item('10') }, mine: ['10'] };
  const { db, monday, api } = setup(world);
  await monday.poll();
  const id = ticket(db, '10').id;
  await api('PATCH', `/api/tickets/${id}`, {}, { title: 'Mine now' });
  world.items[10] = item('10', { name: 'Renamed there', updated_at: '2026-12-20T11:00:00Z', column_values: [status('In review'), people(['7'])] });
  await monday.poll();
  assert.deepEqual([ticket(db, '10').status, ticket(db, '10').title], ['in_review', 'Mine now']);
  await api('PATCH', `/api/tickets/${id}`, {}, { status: 'backlog' });
  assert.deepEqual([ticket(db, '10').jira_inbox, ticket(db, '10').status_locked], [0, 1]);
  await monday.poll();
  assert.equal(ticket(db, '10').status, 'backlog');
  await api('PATCH', `/api/tickets/${id}`, {}, { status_locked: false });
  world.items[10] = item('10', { column_values: [status('Done', true), people(['7'])] });
  await monday.poll();
  assert.equal(ticket(db, '10').status, 'done');
  world.items[10] = item('10');
  await monday.poll();
  assert.equal(ticket(db, '10').status, 'done');
});

test('items that leave my list: reassigned, archived, or gone are marked and never deleted', async () => {
  const world = { items: { 1: item('1'), 2: item('2'), 3: item('3') }, mine: ['1', '2', '3'] };
  const { db, monday } = setup(world);
  await monday.poll();
  world.mine = [];
  world.items = { 1: item('1', { column_values: [status('Stuck'), people(['8'], 'Sam')] }), 2: item('2', { state: 'archived' }) };
  const s = await monday.poll();
  assert.equal(s.last_result.missing, 1);
  assert.deepEqual(['1', '2', '3'].map((i) => [ticket(db, i).monday_assignee, ticket(db, i).monday_status]), [['Sam', 'Stuck'], ['', 'archived'], ['', 'not found']]);
  assert.equal(ticket(db, '2').status, 'in_progress'); // archiving there does not move it here
});

test('a failed read changes nothing and says why; a failed comment fetch is tried again', async () => {
  const world = { items: { 1: item('1') }, mine: ['1'] };
  const { db, monday } = setup(world);
  await monday.poll();
  const before = all(db, 'SELECT * FROM tickets');
  world.mine = []; world.fail = () => reply({ errors: [{ message: 'boom' }], data: { p0: [] } });
  assert.match((await monday.poll()).last_error, /boom/);
  assert.deepEqual(all(db, 'SELECT * FROM tickets'), before);
  world.fail = () => reply({}, { status: 401 });
  assert.match((await monday.poll()).last_error, /refused the token.*Settings/);
  world.mine = ['1']; world.items[1] = item('1', { updated_at: '2026-12-20T11:30:00Z', update: { text_body: 'late', created_at: '2026-12-20T11:30:00Z', creator: { name: 'Sam' } } });
  world.fail = ({ query }) => (/updates\(/.test(query) ? reply({}, { status: 429 }) : null);
  assert.match((await monday.poll()).last_error, /rate limit/);
  world.fail = null;
  await monday.poll();
  assert.equal(ticket(db, '1').monday_comment, 'late');
});

test('off, or without boards, nothing is sent; a board with no people column is named', async () => {
  const world = { items: {}, mine: [] };
  const off = setup(world, { on: '0' });
  assert.deepEqual([(await off.monday.poll()).configured, off.log.length], [false, 0]);
  const none = setup(world, { boards: [] });
  assert.deepEqual([(await none.monday.poll()).configured, none.log.length], [false, 0]);
  const nine = setup(world, { boards: [{ id: '9', name: 'Ideas' }] });
  assert.match((await nine.monday.poll()).last_error, /no people column.*Ideas/);
});

test('the token is checked before it is stored, and a poll on the old token finishes first', async () => {
  const world = { items: {}, mine: [] };
  const { api, monday, store } = setup(world, { token: '' });
  world.fail = () => reply({}, { status: 401 });
  await assert.rejects(api('PUT', '/api/secrets/monday_token', {}, { token: TOKEN }), (e) => e.status === 400 && !e.message.includes(TOKEN));
  assert.equal(store.size, 0);
  world.fail = null;
  assert.equal((await api('PUT', '/api/secrets/monday_token', {}, { token: TOKEN })).user.name, 'Chris');
  assert.equal(JSON.stringify(await api('GET', '/api/secrets', {}, {})).includes(TOKEN), false);
  assert.deepEqual((await api('GET', '/api/monday/boards', {}, {})).boards, [{ id: '1', name: 'Roadmap', workspace: 'Main' }]); // the sub-item board is left out
  const gate = deferred(); let done = false;
  world.fail = () => { world.fail = null; return gate.promise; };
  const poll = monday.poll(); const set = monday.setToken(TOKEN).then(() => { done = true; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(done, false);
  gate.resolve(reply({ data: { me: { id: '7', name: 'Chris' }, boards: [] } }));
  await poll; await set;
  await api('DELETE', '/api/secrets/monday_token', {}, {});
  assert.equal(store.size, 0);
});

test('lanes: each tracker accepts and rejects only its own tickets; rejected and deleted items stay away until undone', async () => {
  const world = { items: { 1: item('1'), 2: item('2'), 3: item('3') }, mine: ['1', '2', '3'] };
  const { db, api, monday } = setup(world);
  await monday.poll();
  run(db, "INSERT INTO tickets (title, source, source_ref, jira_key, jira_inbox) VALUES ('j', 'jira', 'AC-1', 'AC-1', 1)");
  const b = await api('GET', '/api/board', {}, {});
  assert.deepEqual([b.jira_inbox.length, b.monday_inbox.length, b.monday.enabled], [1, 3, true]);
  const h = await api('GET', '/api/home', {}, {});
  assert.deepEqual([h.counts.jira_inbox, h.counts.monday_inbox, h.tools.monday], [1, 3, true]);
  const jid = b.jira_inbox[0].id;
  assert.equal((await api('POST', '/api/monday/reject', {}, { ids: [jid, ticket(db, '1').id] })).rejected, 1);
  await api('DELETE', `/api/tickets/${ticket(db, '2').id}`, {}, {});
  assert.equal((await api('POST', '/api/monday/accept', {}, {})).accepted, 1);
  assert.equal(get(db, 'SELECT jira_inbox FROM tickets WHERE id = ?', jid).jira_inbox, 1);
  assert.match(get(db, 'SELECT detail FROM ticket_events WHERE ticket_id = ? ORDER BY id DESC LIMIT 1', ticket(db, '3').id).detail, /monday\.com lane/);
  assert.equal((await monday.poll()).last_result.dismissed, 2);
  assert.deepEqual([ticket(db, '1'), ticket(db, '2')], [undefined, undefined]);
  assert.equal((await api('GET', '/api/monday/dismissed', {}, {})).length, 2);
  await api('DELETE', '/api/monday/dismissed/1', {}, {});
  await monday.poll();
  assert.ok(ticket(db, '1'));
});

test('settings: switches and boards are checked, and switching monday.com on syncs at once', async () => {
  const world = { items: { 1: item('1') }, mine: ['1'] };
  const { db, api, monday } = setup(world, { on: '0' });
  for (const bad of [{ use_monday: 'yes' }, { monday_boards: '[{"id":"1) { x","name":"a"}]' }, { monday_boards: 'x' }, { monday_poll_min: '0' }]) await assert.rejects(api('PATCH', '/api/settings', {}, bad), (e) => e.status === 400);
  await api('PATCH', '/api/settings', {}, { use_monday: '1' });
  await monday.poll();
  assert.ok(ticket(db, '1'));
});

test('an agent is told which monday.com item its ticket is', async () => {
  const { buildPrompt } = await import('../src/runner/prompt.js');
  const p = buildPrompt({ ticket: { id: 1, title: 't', body: '', area: 'work', priority: 2, monday_url: 'https://acme.monday.com/boards/1/pulses/5' }, agent: { name: 'E' } });
  assert.match(p, /monday\.com item: https:\/\/acme\.monday\.com\/boards\/1\/pulses\/5/);
});
