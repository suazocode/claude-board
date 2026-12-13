import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all, parseRow } from '../src/db.js';
import { JiraSync, applyIssues, settleMissing } from '../src/jira/sync.js';
import { sprintOf, teamOf, issueToTicket } from '../src/jira/map.js';
import { makeApi } from '../src/api.js';
import { testCfg } from './helpers.js';
import { Runner } from '../src/runner/runner.js';

const TOKEN = 'ATATT-test-token-value';
const NOW = '2026-11-13 10:00:00';
const ME = { accountId: 'me', displayName: 'Chris' };
const SPRINT_113 = { id: 15117, name: 'PA&E Exposure - Sprint 113', state: 'active', startDate: '2026-10-27T13:16:02.417Z' };
const SPRINT_114 = { id: 15235, name: 'PA&E - Exposure - Sprint 114', state: 'future', startDate: '2026-11-02T23:00:00.000Z' };
const SPRINT_112 = { id: 14162, name: 'PA&E Exposure - Sprint 112', state: 'closed' };
const TEAM = { id: '328245d5-fcf1-412d-a4b5-892a78dd15fc', name: 'PA&E- Platform Exposure' };
const fresh = () => { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db); run(db, "INSERT INTO settings (key, value) VALUES ('jira_base_url', 'https://acme.atlassian.net'), ('jira_email', 'chris@example.com')"); return db; };
const issue = (key, over = {}, fields = {}) => ({ key, fields: { summary: `Summary ${key}`, description: null, status: { name: 'To Do', statusCategory: { key: 'new' } }, priority: { name: 'Medium' }, issuetype: { name: 'Epic' }, labels: [], assignee: { accountId: 'sam', displayName: 'Sam Other' }, updated: '2026-11-11T10:00:00.000+0000', customfield_10001: TEAM, customfield_10020: [SPRINT_112, SPRINT_113], ...over, ...fields } });
const fakeSecrets = () => ({ available: true, store: new Map([['jira_token', TOKEN]]), async get(k) { return this.store.get(k) || ''; }, async set() {}, async del() {} });
function fakeFetch(routes, log = []) {
  return async (url) => {
    const u = new URL(url); const query = Object.fromEntries(u.searchParams); log.push({ path: u.pathname, query });
    let r = routes[u.pathname]; if (typeof r === 'function') r = r(query);
    if (r === undefined) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({ errorMessages: ['no'] }) };
    if (r.__status) return { ok: false, status: r.__status, headers: { get: () => null }, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => r };
  };
}
const sync = (db, routes, log) => new JiraSync({ db, secrets: fakeSecrets(), fetchImpl: fakeFetch({ '/rest/api/3/myself': ME, ...routes }, log), now: () => Date.parse('2026-11-13T10:00:00Z') });
const ticket = (db, key) => parseRow(get(db, "SELECT * FROM tickets WHERE source_ref = ?", key));

test('team and sprint: the active sprint wins, then a future one, then the latest closed; no field is blank', () => {
  assert.equal(sprintOf({ customfield_10020: [SPRINT_112, SPRINT_113] }), SPRINT_113.name);
  assert.equal(sprintOf({ customfield_10020: [SPRINT_112, SPRINT_114] }), SPRINT_114.name);
  assert.equal(sprintOf({ customfield_10020: [SPRINT_112] }), SPRINT_112.name);
  assert.equal(sprintOf({ customfield_10020: null }), ''); assert.equal(sprintOf({}), '');
  assert.equal(teamOf({ customfield_10001: TEAM }), TEAM.name); assert.equal(teamOf({}), '');
  const t = issueToTicket(issue('AC-1'), 'me');
  assert.deepEqual([t.jira_team, t.jira_sprint], [TEAM.name, SPRINT_113.name]);
});

test('applyIssues stores team and sprint, and a sprint change makes no event', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1', { assignee: ME })], { meId: 'me', now: NOW });
  assert.deepEqual([ticket(db, 'AC-1').jira_team, ticket(db, 'AC-1').jira_sprint], [TEAM.name, SPRINT_113.name]);
  const before = all(db, 'SELECT id FROM ticket_events').length;
  applyIssues(db, [issue('AC-1', { assignee: ME }, { customfield_10020: [SPRINT_113, SPRINT_114] })], { meId: 'me', now: NOW }); // still active in 113
  applyIssues(db, [issue('AC-1', { assignee: ME }, { customfield_10020: [SPRINT_114] })], { meId: 'me', now: NOW });
  assert.equal(ticket(db, 'AC-1').jira_sprint, SPRINT_114.name);
  assert.equal(all(db, 'SELECT id FROM ticket_events').length, before);
});

test('tracked: placed at once (not in the lane), flagged, event says who owns it; an existing lane ticket is placed and flagged', () => {
  const db = fresh();
  const r = applyIssues(db, [issue('AC-9')], { meId: 'me', now: NOW, tracked: true });
  assert.equal(r.created, 1);
  const t = ticket(db, 'AC-9');
  assert.deepEqual([t.jira_inbox, t.jira_tracked, t.jira_assignee], [false, true, 'Sam Other']);
  assert.ok(all(db, 'SELECT detail FROM ticket_events WHERE ticket_id = ?', t.id).some((e) => e.detail === 'tracking AC-9 (To Do, assigned to Sam Other)'));
  applyIssues(db, [issue('AC-5', { assignee: ME })], { meId: 'me', now: NOW }); // arrives in the lane
  assert.equal(ticket(db, 'AC-5').jira_inbox, true);
  applyIssues(db, [issue('AC-5', { assignee: ME })], { meId: 'me', now: NOW, tracked: true });
  assert.deepEqual([ticket(db, 'AC-5').jira_inbox, ticket(db, 'AC-5').jira_tracked], [false, true]);
});

test('settleMissing keeps a tracked epic fresh: status, assignee, team and sprint', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-9')], { meId: 'me', now: NOW, tracked: true });
  const f = { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { accountId: 'lee', displayName: 'Lee Else' }, customfield_10001: { id: 'x', name: 'Other team' }, customfield_10020: [SPRINT_114] };
  const m = settleMissing(db, ['AC-9'], { 'AC-9': f }, { meId: 'me', now: '2026-11-13 11:00:00' });
  const t = ticket(db, 'AC-9');
  assert.deepEqual([t.jira_status, t.jira_assignee, t.jira_team, t.jira_sprint, m.reassigned], ['In Progress', 'Lee Else', 'Other team', SPRINT_114.name, 1]);
});

test('JiraSync.track fetches the key, tracks it, revives a dismissed key and fetches its comment', async () => {
  const db = fresh(); const log = [];
  run(db, "INSERT INTO jira_dismissed (key, dismissed_at) VALUES ('AC-9', ?)", NOW);
  const s = sync(db, { '/rest/api/3/issue/AC-9': issue('AC-9'), '/rest/api/3/issue/AC-9/comment': { comments: [] } }, log);
  const t = await s.track(' ac-9 ');
  assert.deepEqual([t.jira_key, t.jira_assignee, t.jira_tracked, t.jira_team], ['AC-9', 'Sam Other', true, TEAM.name]);
  assert.equal(get(db, "SELECT 1 FROM jira_dismissed WHERE key = 'AC-9'"), undefined);
  assert.ok(log.some((l) => l.path === '/rest/api/3/issue/AC-9' && l.query.fields.includes('customfield_10020')));
  assert.equal((await s.track('AC-9')).id, t.id); // again: the same ticket, no duplicate
  assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 1);
});

test('JiraSync.track refuses a bad key, an unknown key, and a site that is not set up', async () => {
  const db = fresh();
  const s = sync(db, {});
  await assert.rejects(s.track('not a key'), /form AC-12345/);
  await assert.rejects(s.track('AC-1'), /was not found, or your Jira login cannot see it/);
  const db2 = fresh(); const none = new JiraSync({ db: db2, secrets: { available: true, async get() { return ''; } }, fetchImpl: fakeFetch({}) });
  await assert.rejects(none.track('AC-1'), /set up Jira in Settings first/);
});

test('teams come from my own tickets, most used first; sprints are the open ones of a team, active first, no repeats', async () => {
  const db = fresh();
  const other = { id: '27e09dc2-559f-4e6d-9b7c-f0b0b0e80585', name: 'Templar' };
  const s = sync(db, { '/rest/api/3/search/jql': (q) => (q.jql.startsWith('assignee')
    ? { issues: [{ fields: { customfield_10001: TEAM } }, { fields: { customfield_10001: other } }, { fields: { customfield_10001: TEAM } }, { fields: { customfield_10001: null } }] }
    : { issues: [{ fields: { customfield_10020: [SPRINT_112, SPRINT_114] } }, { fields: { customfield_10020: [SPRINT_113] } }, { fields: { customfield_10020: [SPRINT_113, { id: 15310, name: 'Platform Analytics Sprint 114', state: 'active', startDate: '2026-11-09T15:42:56.663Z' }] } }] }) });
  assert.deepEqual((await s.teams()).teams.map((t) => [t.name, t.count]), [[TEAM.name, 2], ['Templar', 1]]);
  const sp = (await s.sprints(TEAM.id)).sprints;
  assert.deepEqual(sp.map((x) => [x.id, x.state]), [[15117, 'active'], [15310, 'active'], [15235, 'future']]); // closed 112 left out, 113 once
  await assert.rejects(s.sprints('nope'), /choose a team first/);
});

function appWith(db, jira = null) {
  const cfg = testCfg();
  return makeApi({ db, cfg, runner: new Runner({ db, cfg, bin: '/bin/true' }), jira });
}

test('board: a tracked epic shows in My epics whoever owns it, an untracked reassigned one does not; the sprint filter and the followed sprints are returned', async () => {
  const db = fresh();
  applyIssues(db, [issue('AC-9')], { meId: 'me', now: NOW, tracked: true });                      // tracked, owned by Sam
  applyIssues(db, [issue('AC-8')], { meId: 'me', now: NOW });                                       // not tracked, owned by Sam: in the lane
  run(db, "UPDATE tickets SET jira_inbox = 0 WHERE source_ref = 'AC-8'");
  applyIssues(db, [issue('AC-7', { assignee: ME, issuetype: { name: 'Story' } }, { customfield_10020: [SPRINT_114] })], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET jira_inbox = 0 WHERE source_ref = 'AC-7'");
  run(db, "INSERT INTO settings (key, value) VALUES ('jira_sprints', ?)", JSON.stringify([{ id: 15117, name: SPRINT_113.name }]));
  const api = appWith(db);
  const b = await api('GET', '/api/board', { area: 'all' }, {});
  assert.deepEqual(b.epics.map((e) => e.jira_key), ['AC-9']);
  assert.deepEqual(b.sprints, [{ id: 15117, name: SPRINT_113.name }]);
  const inSprint = await api('GET', '/api/board', { area: 'all', sprint: SPRINT_114.name }, {});
  assert.deepEqual(Object.values(inSprint.columns).flat().map((t) => t.jira_key), ['AC-7']);
});

test('DELETE /api/jira/track/:key: a tracked-only ticket is removed, one that is also mine only loses the flag, an untracked one is refused', async () => {
  const db = fresh();
  applyIssues(db, [issue('AC-9')], { meId: 'me', now: NOW, tracked: true });
  applyIssues(db, [issue('AC-6', { assignee: ME })], { meId: 'me', now: NOW, tracked: true });
  applyIssues(db, [issue('AC-5', { assignee: ME })], { meId: 'me', now: NOW });
  const api = appWith(db);
  assert.deepEqual(await api('DELETE', '/api/jira/track/AC-9', {}, {}), { ok: true, removed: true });
  assert.equal(ticket(db, 'AC-9'), undefined);
  assert.equal(get(db, "SELECT 1 FROM jira_dismissed WHERE key = 'AC-9'"), undefined); // no tombstone: it can be tracked again
  assert.deepEqual(await api('DELETE', '/api/jira/track/AC-6', {}, {}), { ok: true, removed: false });
  assert.equal(ticket(db, 'AC-6').jira_tracked, false);
  await assert.rejects(api('DELETE', '/api/jira/track/AC-5', {}, {}), /not tracked/);
  await assert.rejects(api('DELETE', '/api/jira/track/AC-1', {}, {}), /not on the board/);
});

test('the track, teams and sprints routes answer 503 without Jira; settings validate the team and the followed sprints', async () => {
  const api = appWith(fresh());
  await assert.rejects(api('POST', '/api/jira/track', {}, { key: 'AC-1' }), /not available/);
  await assert.rejects(api('GET', '/api/jira/teams', {}, {}), /not available/);
  const ok = await api('PATCH', '/api/settings', {}, { jira_team: JSON.stringify(TEAM), jira_sprints: JSON.stringify([{ id: 15117, name: ' Sprint 113 ' }]) });
  assert.deepEqual(JSON.parse(ok.jira_team), TEAM);
  assert.deepEqual(JSON.parse(ok.jira_sprints), [{ id: 15117, name: 'Sprint 113' }]);
  await assert.rejects(api('PATCH', '/api/settings', {}, { jira_team: '{"id":"x","name":"y"}' }), /jira_team must be/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { jira_sprints: '[{"id":"a","name":"b"}]' }), /jira_sprints must be/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { jira_sprints: 'nope' }), /jira_sprints must be/);
  assert.equal((await api('PATCH', '/api/settings', {}, { jira_team: '', jira_sprints: '[]' })).jira_team, '');
});
