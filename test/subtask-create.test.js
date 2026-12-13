// test/subtask-create.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, get, all } from '../src/db.js';
import { createSubtaskTicket, SubtaskRefused } from '../src/subtasks.js';
import { standardRoutes, deferred } from './jira-fake.js';
import { testApp } from './helpers.js';
import { jiraApp, mkParent, item, propose, create, engineer } from './subtask-helpers.js';

const row = (db, id) => get(db, 'SELECT * FROM tickets WHERE id = ?', id);
const subs = (db, parentId) => all(db, 'SELECT * FROM tickets WHERE parent_id = ? ORDER BY id', parentId);
const status = (e, s, re) => (x) => x.status === s && re.test(x.message);
const events = (db, id) => all(db, 'SELECT kind, detail FROM ticket_events WHERE ticket_id = ? ORDER BY id', id).map((e) => `${e.kind}: ${e.detail}`);
const posts = (log) => log.filter((l) => l.method === 'POST');

test('Create makes Backlog board tickets under the parent with the chosen agent, the parent area and repo and the item body; the parent goes back to In progress', async () => {
  const { api, db } = testApp();
  const eng = engineer(db);
  const parent = await mkParent(api, db, { repo: 'data-domain-policy', status: 'in_review' });
  const pid = propose(db, parent.id, [item('Write the loader'), item('Add the mart', { agent_id: eng }), item('Not chosen')]);
  const out = await create(api, pid, [{ index: 0, title: 'Write the loader (v2)', agent_id: eng, jira: false }, { index: 1, title: 'Add the mart', agent_id: eng, jira: false }], '');
  const made = subs(db, parent.id);
  assert.deepEqual(made.map((s) => [s.title, s.status, s.agent_id, s.area, s.repo, s.source, s.body]), [
    ['Write the loader (v2)', 'backlog', eng, 'work', 'data-domain-policy', 'manual', 'Do Write the loader.'],
    ['Add the mart', 'backlog', eng, 'work', 'data-domain-policy', 'manual', 'Do Add the mart.']]);
  assert.equal(row(db, parent.id).status, 'in_progress');
  assert.deepEqual([out.status, out.items.map((i) => i.ticket_id)], ['created', [made[0].id, made[1].id, undefined]]);
  assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'created');
  assert.match(get(db, 'SELECT decided_at FROM subtask_proposals WHERE id = ?', pid).decided_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  const ev = events(db, parent.id);
  assert.ok(ev.includes(`subtasks: subtask proposal #${pid}: created 2 (#${made[0].id}, #${made[1].id})`) && ev.includes('status: in_review -> in_progress (subtasks created)'));
  assert.deepEqual(events(db, made[0].id), [`created: created as a subtask of #${parent.id}`]);
  assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0, 'creating starts nothing');
});

test('Create takes edits: a new title, another agent or none, and an item typed by hand (no index) added to the proposal', async () => {
  const { api, db } = testApp();
  const eng = engineer(db);
  const parent = await mkParent(api, db, {});
  const pid = propose(db, parent.id, [item('First', { agent_id: eng }), item('Second', { agent_id: eng }), item('Third')]);
  const out = await create(api, pid, [{ index: 1, title: '  Renamed   second ', agent_id: '' }, { title: 'Extra by hand', body: 'Hand body', agent_id: eng }], '');
  assert.deepEqual(subs(db, parent.id).map((s) => [s.title, s.agent_id, s.body]), [['Renamed second', null, 'Do Second.'], ['Extra by hand', eng, 'Hand body']]);
  assert.equal(out.items.length, 4);
  assert.deepEqual([out.items[1].title, out.items[1].agent_id, out.items[1].jira], ['Renamed second', null, false]);
  assert.deepEqual([out.items[3].title, out.items[3].body, out.items[3].reason, typeof out.items[3].ticket_id], ['Extra by hand', 'Hand body', '', 'number']);
  assert.equal(out.items[0].ticket_id, undefined, 'an item left out stays as it was');
});

test('Create refuses bad entries and makes nothing; an unknown proposal is 404 and a created one is 409', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, {});
  const pid = propose(db, parent.id, [item('First'), item('Second')]);
  const bad = async (items, re) => { await assert.rejects(create(api, pid, items), status(null, 400, re)); assert.equal(subs(db, parent.id).length, 0); assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'pending'); };
  await bad([], /choose at least one/);
  await bad(undefined, /choose at least one/);
  await bad([{ index: 7 }], /there is no item 7/);
  await bad([{ index: 0 }, { index: 0 }], /item 0 is listed twice/);
  await bad([{ index: 0, title: 'ab' }], /title must be 3 to 140/);
  await bad([{ index: 0, agent_id: 99999 }], /agent not found/);
  await bad([{ title: '' }], /title must be 3 to 140/);
  await bad(Array.from({ length: 13 }, () => ({ title: 'abc' })), /at most 12/);
  await bad(['x'], /entry 1 must be an object/);
  await assert.rejects(create(api, 999, [{ index: 0 }]), (e) => e.status === 404);
  await create(api, pid, [{ index: 0, jira: false }], '');
  await assert.rejects(create(api, pid, [{ index: 1 }]), status(null, 409, /already created/));
  assert.equal(subs(db, parent.id).length, 1);
});

test('a subtask cannot have subtasks: hand-add and Create refuse, and nothing is made', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, {});
  const child = createSubtaskTicket(db, row(db, parent.id), { title: 'Child' });
  await assert.rejects(api('POST', `/api/tickets/${child}/subtasks`, {}, { title: 'Grandchild', jira: false }), status(null, 400, /a subtask cannot have subtasks/));
  assert.throws(() => createSubtaskTicket(db, row(db, child), { title: 'Grandchild' }), (e) => e instanceof SubtaskRefused && e.status === 400);
  const pid = propose(db, child, [item('Grandchild job')]); // a pending proposal on a ticket that is a subtask
  await assert.rejects(create(api, pid, [{ index: 0 }]), status(null, 400, /a subtask cannot have subtasks/));
  assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'pending');
  assert.equal(subs(db, child).length, 0);
});

test('Jira tick on, parent is a Story: each item becomes a Jira sub-task assigned to me; keys land on the tickets and the items', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  log.length = 0;
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, parent.id, [item('Write the loader', { body: 'Load it.\n\nCheck counts.' }), item('Add the mart')]);
  const out = await create(api, pid, [{ index: 0, jira: true }, { index: 1, jira: true }], 'AC-10');
  assert.deepEqual(posts(log).map((p) => [p.body.fields.summary, p.body.fields.issuetype.id, p.body.fields.parent.key, p.body.fields.assignee.accountId]), [['Write the loader', '10003', 'AC-10', 'me'], ['Add the mart', '10003', 'AC-10', 'me']]);
  assert.equal(posts(log)[0].body.fields.description.content.length, 2);
  assert.deepEqual(out.items.map((i) => [i.jira_key, i.jira_error]), [['AC-900', ''], ['AC-901', '']]);
  const made = subs(db, parent.id);
  assert.deepEqual(made.map((s) => s.jira_key), ['AC-900', 'AC-901']);
  assert.ok(events(db, made[0].id).includes('sync: created in Jira as AC-900'));
  assert.deepEqual([out.parent_jira_key, out.jira], ['AC-10', { ok: true, reason: '' }]);
});

test('an Epic parent gets standard tasks, not sub-tasks', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-20' });
  await create(api, propose(db, parent.id, [item('One job')]), [{ index: 0, jira: true }], 'AC-20');
  assert.deepEqual(posts(log).map((p) => [p.body.fields.issuetype.id, p.body.fields.parent.key]), [['10001', 'AC-20']]);
});

test('a parent that is a Jira sub-task: the board subtasks are made, each item says why Jira was not, and nothing is written to Jira', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-30' });
  const out = await create(api, propose(db, parent.id, [item('One job')]), [{ index: 0, jira: true }], 'AC-30');
  assert.equal(subs(db, parent.id).length, 1);
  assert.match(out.items[0].jira_error, /a Jira sub-task cannot have sub-tasks/);
  assert.equal(posts(log).length, 0);
});

test('one Jira failure marks only its item: the board ticket stays and the other items are made', async () => {
  const next = { n: 900 };
  let calls = 0;
  const routes = { ...standardRoutes(next), 'POST /rest/api/3/issue': () => { calls++; return calls === 2 ? { __status: 400, __body: { errors: { summary: 'bad summary' } } } : { id: String(next.n), key: `AC-${next.n++}` }; } };
  const { api, db, jira } = jiraApp({ routes });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const out = await create(api, propose(db, parent.id, [item('One'), item('Two'), item('Three')]), [{ index: 0, jira: true }, { index: 1, jira: true }, { index: 2, jira: true }], 'AC-10');
  assert.equal(subs(db, parent.id).length, 3);
  assert.deepEqual(out.items.map((i) => i.jira_key), ['AC-900', '', 'AC-901']);
  assert.match(out.items[1].jira_error, /^jira http 400: bad summary$/);
  assert.deepEqual(subs(db, parent.id).map((s) => s.jira_key), ['AC-900', '', 'AC-901']);
});

test('Retry Jira creates only the failed item and never twice, even after a second retry', async () => {
  const next = { n: 900 };
  const routes = { ...standardRoutes(next), 'POST /rest/api/3/issue': { __status: 400, __body: { errorMessages: ['down'] } } };
  const { api, db, jira, log } = jiraApp({ routes });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, parent.id, [item('One'), item('Two')]);
  const first = await create(api, pid, [{ index: 0, jira: true }, { index: 1, jira: true }], 'AC-10');
  assert.deepEqual(first.items.map((i) => i.jira_key), ['', '']);
  routes['POST /rest/api/3/issue'] = () => ({ id: String(next.n), key: `AC-${next.n++}` });
  log.length = 0;
  const again = await api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, { parent_key: 'AC-10' });
  assert.deepEqual(again.items.map((i) => [i.jira_key, i.jira_error]), [['AC-900', ''], ['AC-901', '']]);
  assert.equal(posts(log).length, 2);
  log.length = 0;
  await api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, { parent_key: 'AC-10' });
  assert.equal(posts(log).length, 0, 'an item that has a key is never created twice');
  await assert.rejects(api('POST', '/api/subtask-proposals/999/retry-jira', {}, {}), (e) => e.status === 404);
  await assert.rejects(api('POST', `/api/subtask-proposals/${propose(db, parent.id, [item('Pending')])}/retry-jira`, {}, {}), status(null, 409, /nothing to retry/));
});

test('two Retry Jira clicks at once make one issue: the second is refused', async () => {
  const gate = deferred();
  const next = { n: 900 };
  const routes = { ...standardRoutes(next), 'POST /rest/api/3/issue': { __status: 400, __body: { errorMessages: ['down'] } } };
  const { api, db, jira, log } = jiraApp({ routes });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, parent.id, [item('One')]);
  await create(api, pid, [{ index: 0, jira: true }], 'AC-10');
  routes['POST /rest/api/3/issue'] = async () => { await gate.promise; return { id: String(next.n), key: `AC-${next.n++}` }; };
  log.length = 0;
  const a = api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, { parent_key: 'AC-10' });
  const b = api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, { parent_key: 'AC-10' });
  gate.resolve();
  const [ra, rb] = await Promise.allSettled([a, b]);
  assert.deepEqual([ra.status, rb.status], ['fulfilled', 'rejected']);
  assert.equal(rb.reason.status, 409);
  assert.equal(posts(log).length, 1);
  assert.equal(subs(db, parent.id)[0].jira_key, 'AC-900');
});

test('Jira that is not set up is a per-item note, the board subtasks are still made, and a later Retry Jira works once it is', async () => {
  const bare = testApp(); // no Jira on this server at all
  const p1 = await mkParent(bare.api, bare.db, { jira_key: 'AC-10' });
  const out = await create(bare.api, propose(bare.db, p1.id, [item('One')]), [{ index: 0, jira: true }], 'AC-10');
  assert.equal(subs(bare.db, p1.id).length, 1);
  assert.equal(out.items[0].jira_error, 'Jira is not available on this server.');
  assert.deepEqual(out.jira, { ok: false, reason: 'Jira is not available on this server.' });
  const { api, db, jira } = jiraApp({ routes: standardRoutes() }); // configured, but no poll yet, so the token is not seen
  const p2 = await mkParent(api, db, { jira_key: 'AC-10' });
  const pid = propose(db, p2.id, [item('One')]);
  const first = await create(api, pid, [{ index: 0, jira: true }], 'AC-10');
  assert.equal(first.items[0].jira_error, 'Add a Jira API token in Settings.');
  await jira.poll();
  const retried = await api('POST', `/api/subtask-proposals/${pid}/retry-jira`, {}, { parent_key: 'AC-10' });
  assert.deepEqual([retried.items[0].jira_key, retried.items[0].jira_error], ['AC-900', '']);
});

test('a parent with no Jira key never gets a Jira call or an error, whatever the tick says', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  log.length = 0;
  const parent = await mkParent(api, db, {});
  const out = await create(api, propose(db, parent.id, [item('One')]), [{ index: 0, jira: true }], '');
  assert.deepEqual([out.items[0].jira, out.items[0].jira_error, posts(log).length, out.parent_jira_key], [false, '', 0, '']);
});

test('POST /api/tickets/:id/subtasks adds one subtask by hand with its own record, leaves the parent status alone, and can make the Jira sub-task', async () => {
  const { api, db, jira, log } = jiraApp({ routes: standardRoutes() });
  await jira.poll();
  const parent = await mkParent(api, db, { jira_key: 'AC-10', status: 'backlog' });
  const eng = engineer(db);
  const out = await api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: 'By hand', body: 'Hand body', agent_id: eng, jira: true, parent_key: 'AC-10' });
  assert.deepEqual([out.ticket.parent_id, out.ticket.title, out.ticket.status, out.ticket.agent_id, out.jira_key, out.jira_error], [parent.id, 'By hand', 'backlog', eng, 'AC-900', '']);
  assert.equal(row(db, parent.id).status, 'backlog');
  const rec = get(db, 'SELECT * FROM subtask_proposals WHERE id = ?', out.proposal_id);
  assert.deepEqual([rec.status, rec.run_id, rec.ticket_id], ['created', null, parent.id]);
  assert.equal(posts(log).length, 1);
  const quiet = await api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: 'No Jira', jira: false });
  assert.deepEqual([quiet.jira_key, quiet.jira_error], ['', '']);
  assert.equal(posts(log).length, 1);
  await assert.rejects(api('POST', `/api/tickets/${parent.id}/subtasks`, {}, { title: '' }), status(null, 400, /title must be 3 to 140/));
  await assert.rejects(api('POST', '/api/tickets/9999/subtasks', {}, { title: 'Nobody home' }), (e) => e.status === 404);
});

test('Dismiss ends a pending proposal and leaves the status; the list shows history newest first, or just the pending ones', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, { status: 'in_review' });
  const old = propose(db, parent.id, [item('Old')]);
  const d = await api('POST', `/api/subtask-proposals/${old}/dismiss`, {}, {});
  assert.equal(d.status, 'dismissed');
  assert.equal(row(db, parent.id).status, 'in_review');
  assert.ok(events(db, parent.id).includes(`subtasks: subtask proposal #${old} dismissed`));
  assert.ok(all(db, "SELECT body FROM comments WHERE author = 'system'").some((c) => c.body === 'Subtask proposal dismissed.'));
  await assert.rejects(api('POST', `/api/subtask-proposals/${old}/dismiss`, {}, {}), status(null, 409, /already dismissed/));
  await assert.rejects(api('POST', '/api/subtask-proposals/999/dismiss', {}, {}), (e) => e.status === 404);
  const eng = engineer(db);
  const now = propose(db, parent.id, [item('New', { agent_id: eng })]);
  const hist = await api('GET', '/api/subtask-proposals', { ticket_id: String(parent.id) }, {});
  assert.deepEqual(hist.map((p) => p.id), [now, old]);
  assert.deepEqual([hist[0].items[0].agent_name, hist[0].ticket_title, hist[0].parent_jira_key], ['Analytics Engineer', 'Parent', '']);
  assert.deepEqual((await api('GET', '/api/subtask-proposals', {}, {})).map((p) => p.id), [now]);
  await assert.rejects(api('GET', '/api/subtask-proposals', { ticket_id: 'abc' }, {}), (e) => e.status === 400);
});

test('a ticket that reached Done behind the board cancels the proposal when Chris presses Create, and nothing is made', async () => {
  const { api, db } = testApp();
  const parent = await mkParent(api, db, {});
  const pid = propose(db, parent.id, [item('One')]);
  run(db, "UPDATE tickets SET status = 'done' WHERE id = ?", parent.id);
  await assert.rejects(create(api, pid, [{ index: 0 }]), status(null, 409, /ticket is Done, so the proposal was cancelled/));
  assert.equal(get(db, 'SELECT status FROM subtask_proposals WHERE id = ?', pid).status, 'cancelled');
  assert.equal(subs(db, parent.id).length, 0);
  assert.ok(events(db, parent.id).includes(`subtasks: subtask proposal #${pid} cancelled: the ticket is Done`));
});
