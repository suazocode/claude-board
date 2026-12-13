import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initDb, run, get, all, parseRow } from '../src/db.js';
import { applyIssues, settleMissing, setComment, jiraKeysOnBoard } from '../src/jira/sync.js';

const fresh = () => { const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db); return db; };
const NOW = '2026-11-11 12:00:00';
const issue = (key, over = {}) => ({ key, fields: { summary: `Summary ${key}`, description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `Body ${key}` }] }] },
  status: { name: 'To Do', statusCategory: { key: 'new' } }, priority: { name: 'Medium' }, issuetype: { name: 'Story' }, labels: [], assignee: { accountId: 'me', displayName: 'Chris' }, updated: '2026-11-11T10:00:00.000+0000', ...over } });
const events = (db, id) => all(db, 'SELECT kind, detail FROM ticket_events WHERE ticket_id = ? ORDER BY id', id).map((e) => `${e.kind}: ${e.detail}`);

test('a new key is created in the lane with the mapped status and a sync event', () => {
  const db = fresh();
  const r = applyIssues(db, [issue('AC-1', { status: { name: 'In Review', statusCategory: { key: 'indeterminate' } } })], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.updated, r.moved, r.changedKeys], [1, 0, 0, ['AC-1']]);
  const t = parseRow(get(db, "SELECT * FROM tickets WHERE source = 'jira' AND source_ref = 'AC-1'"));
  assert.deepEqual([t.title, t.body, t.status, t.jira_inbox, t.jira_status, t.jira_synced_at, t.tags], ['AC-1 - Summary AC-1', 'Body AC-1', 'in_review', true, 'In Review', NOW, ['Story']]);
  assert.deepEqual(events(db, t.id), ['sync: imported from Jira AC-1 (In Review)']);
});

test('an existing jira ticket is refreshed: status and priority follow Jira unless locked; title kept; body only when empty; tags merged', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET title = 'My title', body = '', tags = '[\"mine\"]', jira_inbox = 0 WHERE source_ref = 'AC-1'");
  const r = applyIssues(db, [issue('AC-1', { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, priority: { name: 'High' }, labels: ['l1'], updated: '2026-11-11T11:00:00.000+0000' })], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.updated, r.moved, r.changedKeys], [0, 1, 1, ['AC-1']]);
  const t = parseRow(get(db, "SELECT * FROM tickets WHERE source_ref = 'AC-1'"));
  assert.deepEqual([t.title, t.body, t.status, t.priority, t.tags, t.jira_inbox], ['My title', 'Body AC-1', 'in_progress', 1, ['mine', 'Story', 'l1'], false]);
  assert.ok(events(db, t.id).includes('status: backlog -> in_progress (Jira: In Progress)'));
  // locked: nothing moves, but jira_* still refresh
  run(db, "UPDATE tickets SET status_locked = 1, status = 'in_review', priority = 3 WHERE source_ref = 'AC-1'");
  const r2 = applyIssues(db, [issue('AC-1', { status: { name: 'Done', statusCategory: { key: 'done' } }, priority: { name: 'Highest' } })], { meId: 'me', now: NOW });
  const t2 = get(db, "SELECT status, priority, jira_status FROM tickets WHERE source_ref = 'AC-1'");
  assert.deepEqual([t2.status, t2.priority, t2.jira_status, r2.moved], ['in_review', 3, 'Done', 0]);
});

test('unchanged issues are not rewritten and do not count as changed', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET updated_at = '2020-01-01 00:00:00' WHERE source_ref = 'AC-1'");
  const r = applyIssues(db, [issue('AC-1')], { meId: 'me', now: '2026-11-11 12:05:00' });
  assert.deepEqual([r.created, r.updated, r.changedKeys], [0, 0, []]);
  assert.equal(get(db, "SELECT jira_synced_at FROM tickets WHERE source_ref = 'AC-1'").jira_synced_at, '2026-11-11 12:05:00'); // synced_at always moves
  assert.equal(get(db, "SELECT updated_at FROM tickets WHERE source_ref = 'AC-1'").updated_at, '2020-01-01 00:00:00');
});

test('a ticket from another source with the same jira_key gets jira fields but is never moved or duplicated', () => {
  const db = fresh();
  run(db, "INSERT INTO tickets (title, status, jira_key, source) VALUES ('manual one', 'in_progress', 'AC-7', 'manual')");
  const r = applyIssues(db, [issue('AC-7', { status: { name: 'Done', statusCategory: { key: 'done' } } })], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.updated, r.moved], [0, 1, 0]);
  assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 1);
  assert.deepEqual({ ...get(db, "SELECT status, jira_status, jira_inbox FROM tickets WHERE jira_key = 'AC-7'") }, { status: 'in_progress', jira_status: 'Done', jira_inbox: 0 });
  assert.deepEqual({ ...get(db, "SELECT tags, body FROM tickets WHERE jira_key = 'AC-7'") }, { tags: '[]', body: '' }); // another source's tags and empty body are left alone
});

test('an own ticket that already has a body keeps it', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET body = 'My notes' WHERE source_ref = 'AC-1'");
  applyIssues(db, [issue('AC-1', { description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'New body' }] }] }, updated: '2026-11-11T11:00:00.000+0000' })], { meId: 'me', now: NOW });
  assert.equal(get(db, "SELECT body FROM tickets WHERE source_ref = 'AC-1'").body, 'My notes');
});

test('with a manual row and a jira row on the same key, the jira row is the one moved', () => {
  const db = fresh();
  run(db, "INSERT INTO tickets (title, status, jira_key, source) VALUES ('manual one', 'backlog', 'AC-7', 'manual')");
  run(db, "INSERT INTO tickets (title, status, jira_key, source, source_ref) VALUES ('AC-7 - jira one', 'backlog', 'AC-7', 'jira', 'AC-7')");
  const r = applyIssues(db, [issue('AC-7', { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } })], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.updated, r.moved], [0, 1, 1]);
  const rows = Object.fromEntries(all(db, 'SELECT source, status, jira_status FROM tickets').map((x) => [x.source, [x.status, x.jira_status]]));
  assert.deepEqual(rows, { manual: ['backlog', ''], jira: ['in_progress', 'In Progress'] });
});

test('a Jira edit that changes only `updated` writes no event but still counts as changed', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1', { assignee: { accountId: 'ben', displayName: 'Ben Smith' } })], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET jira_assignee = '' WHERE source_ref = 'AC-1'"); // a shown change: one sync event
  applyIssues(db, [issue('AC-1', { assignee: { accountId: 'ben', displayName: 'Ben Smith' } })], { meId: 'me', now: NOW });
  const r = applyIssues(db, [issue('AC-1', { assignee: { accountId: 'ben', displayName: 'Ben Smith' }, updated: '2026-11-11T11:00:00.000+0000' })], { meId: 'me', now: NOW });
  assert.deepEqual([r.updated, r.changedKeys], [1, ['AC-1']]);
  const id = get(db, "SELECT id FROM tickets WHERE source_ref = 'AC-1'").id;
  assert.deepEqual(events(db, id), ['sync: imported from Jira AC-1 (To Do)', 'sync: Jira: To Do, assigned to Ben Smith']);
});

test('reassigned issues keep their place and record the assignee', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  applyIssues(db, [issue('AC-1', { assignee: { accountId: 'ben', displayName: 'Ben Smith' } })], { meId: 'me', now: NOW });
  assert.equal(get(db, "SELECT jira_assignee FROM tickets WHERE source_ref = 'AC-1'").jira_assignee, 'Ben Smith');
});

test('settleMissing: closed -> done unless locked; reassigned -> chip; not found -> status not found; untouched keys stay', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1'), issue('AC-2'), issue('AC-3'), issue('AC-4'), issue('AC-5')], { meId: 'me', now: NOW });
  run(db, 'UPDATE tickets SET jira_inbox = 0'); // run() prepares one statement only
  run(db, "UPDATE tickets SET status_locked = 1 WHERE source_ref = 'AC-2'");
  const r = settleMissing(db, ['AC-1', 'AC-2', 'AC-3', 'AC-4', 'AC-5'], {
    'AC-1': { status: { name: 'Done', statusCategory: { key: 'done' } }, assignee: { accountId: 'me' } },
    'AC-2': { status: { name: 'Done', statusCategory: { key: 'done' } }, assignee: { accountId: 'me' } },
    'AC-3': { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, assignee: { accountId: 'ben', displayName: 'Ben Smith' } },
    'AC-5': { status: { name: 'Blocked', statusCategory: { key: 'indeterminate' } }, assignee: { accountId: 'me' } },
  }, { meId: 'me', now: NOW });
  assert.deepEqual(r, { closed: 1, reassigned: 1, stillMine: 1, missing: 1 });
  const rows = Object.fromEntries(all(db, 'SELECT source_ref k, status, jira_status, jira_assignee FROM tickets').map((x) => [x.k, [x.status, x.jira_status, x.jira_assignee]]));
  assert.deepEqual(rows, { 'AC-1': ['done', 'Done', ''], 'AC-2': ['backlog', 'Done', ''], 'AC-3': ['backlog', 'In Progress', 'Ben Smith'], 'AC-4': ['backlog', 'not found', ''], 'AC-5': ['backlog', 'Blocked', ''] });
  assert.equal(get(db, "SELECT jira_status_category c FROM tickets WHERE source_ref = 'AC-4'").c, '');
  assert.ok(events(db, get(db, "SELECT id FROM tickets WHERE source_ref = 'AC-1'").id).includes('status: backlog -> done (Jira: Done)'));
  assert.deepEqual(jiraKeysOnBoard(db).sort(), ['AC-3', 'AC-5']); // done, locked-but-closed-in-Jira (AC-2) and not-found keys drop out
});

test('a lane ticket that closes in Jira leaves the lane', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  assert.equal(get(db, "SELECT jira_inbox FROM tickets WHERE source_ref = 'AC-1'").jira_inbox, 1);
  settleMissing(db, ['AC-1'], { 'AC-1': { status: { name: 'Done', statusCategory: { key: 'done' } }, assignee: { accountId: 'me' } } }, { meId: 'me', now: NOW });
  assert.deepEqual({ ...get(db, "SELECT status, jira_inbox FROM tickets WHERE source_ref = 'AC-1'") }, { status: 'done', jira_inbox: 0 });
});

test('setComment stores the latest comment', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  setComment(db, 'AC-1', { body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'LGTM' }] }] }, author: { displayName: 'Ben Smith' }, created: '2026-11-11T11:30:00.000+0000' });
  assert.deepEqual({ ...get(db, "SELECT jira_comment, jira_comment_by, jira_comment_at FROM tickets WHERE source_ref = 'AC-1'") }, { jira_comment: 'LGTM', jira_comment_by: 'Ben Smith', jira_comment_at: '2026-11-11 11:30:00' });
  setComment(db, 'AC-1', null);
  assert.equal(get(db, "SELECT jira_comment FROM tickets WHERE source_ref = 'AC-1'").jira_comment, '');
});

test('a done ticket stays done: Jira reopening it moves nothing, but jira_* still refresh', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET status = 'done', priority = 3, jira_inbox = 0 WHERE source_ref = 'AC-1'");
  const r = applyIssues(db, [issue('AC-1', { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } }, priority: { name: 'Highest' } })], { meId: 'me', now: NOW });
  const t = get(db, "SELECT id, status, priority, status_locked, jira_status FROM tickets WHERE source_ref = 'AC-1'");
  assert.deepEqual([t.status, t.priority, t.status_locked, t.jira_status, r.moved], ['done', 3, 0, 'In Progress', 0]);
  assert.equal(events(db, t.id).some((e) => e.startsWith('status:')), false);
});

test('tags merge ignoring case and keep the existing spelling', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET tags = '[\"story\"]' WHERE source_ref = 'AC-1'");
  applyIssues(db, [issue('AC-1', { labels: ['gen2'] })], { meId: 'me', now: NOW });
  assert.deepEqual(parseRow(get(db, "SELECT * FROM tickets WHERE source_ref = 'AC-1'")).tags, ['story', 'gen2']);
});

test('a dismissed key is skipped and counted; un-dismissed it is imported again', () => {
  const db = fresh();
  run(db, "INSERT INTO jira_dismissed (key, dismissed_at) VALUES ('AC-9', ?)", NOW);
  const r = applyIssues(db, [issue('AC-9'), issue('AC-1')], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.dismissed, r.changedKeys], [1, 1, ['AC-1']]);
  assert.equal(get(db, "SELECT COUNT(*) n FROM tickets WHERE source_ref = 'AC-9'").n, 0);
  run(db, "DELETE FROM jira_dismissed WHERE key = 'AC-9'");
  const r2 = applyIssues(db, [issue('AC-9')], { meId: 'me', now: NOW });
  assert.deepEqual([r2.created, r2.dismissed], [1, 0]);
});

test('a Done ticket that is archived stays Done and archived through a sync, and the sync still finds it by key (no duplicate)', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET status = 'done', jira_inbox = 0, archived_at = '2026-11-20 10:00:00' WHERE source_ref = 'AC-1'");
  const r = applyIssues(db, [issue('AC-1', { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } })], { meId: 'me', now: NOW });
  assert.deepEqual([r.created, r.moved], [0, 0]);
  assert.deepEqual({ ...get(db, "SELECT status, archived_at, jira_status FROM tickets WHERE source_ref = 'AC-1'") }, { status: 'done', archived_at: '2026-11-20 10:00:00', jira_status: 'In Progress' });
  assert.equal(get(db, 'SELECT COUNT(*) n FROM tickets').n, 1);
  assert.deepEqual(jiraKeysOnBoard(db), []); // a Done ticket is not looked up again
});

test('when a sync moves a ticket away from Done, the archive flag is cleared', () => {
  const db = fresh();
  applyIssues(db, [issue('AC-1'), issue('AC-2')], { meId: 'me', now: NOW });
  run(db, "UPDATE tickets SET jira_inbox = 0 WHERE source_ref IN ('AC-1', 'AC-2')");
  // settleMissing: Jira says Review Complete (done in Jira, In Review here), so a Done ticket is open again
  run(db, "UPDATE tickets SET status = 'done', archived_at = '2026-11-20 10:00:00' WHERE source_ref = 'AC-1'");
  const r = settleMissing(db, ['AC-1'], { 'AC-1': { status: { name: 'Review Complete', statusCategory: { key: 'done' } }, assignee: { accountId: 'me' } } }, { meId: 'me', now: NOW });
  assert.equal(r.closed, 1);
  assert.deepEqual({ ...get(db, "SELECT status, archived_at FROM tickets WHERE source_ref = 'AC-1'") }, { status: 'in_review', archived_at: '' });
  // applyIssues: a stale flag on a ticket that is not Done goes when its status moves
  run(db, "UPDATE tickets SET archived_at = '2026-11-20 10:00:00' WHERE source_ref = 'AC-2'");
  const r2 = applyIssues(db, [issue('AC-2', { status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } })], { meId: 'me', now: NOW });
  assert.equal(r2.moved, 1);
  assert.deepEqual({ ...get(db, "SELECT status, archived_at FROM tickets WHERE source_ref = 'AC-2'") }, { status: 'in_progress', archived_at: '' });
});
