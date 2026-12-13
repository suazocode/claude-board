import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testApp } from './helpers.js';
import { run, get } from '../src/db.js';

const refusal = (p, status, re) => assert.rejects(p, (e) => e.status === status && re.test(e.message));
// A ticket as the Jira sync leaves it: source 'jira', keyed, sitting in the From Jira lane unless inbox is 0.
const jiraTicket = (db, key, inbox = 1, source = 'jira') =>
  Number(run(db, 'INSERT INTO tickets (title, source, source_ref, jira_key, jira_inbox) VALUES (?, ?, ?, ?, ?)', `T ${key}`, source, key, key, inbox).lastInsertRowid);
const exists = (db, id) => !!get(db, 'SELECT 1 FROM tickets WHERE id = ?', id);
const tombstoned = (db, key) => !!get(db, 'SELECT 1 FROM jira_dismissed WHERE key = ?', key);

test('reject removes lane tickets and remembers their keys so a sync does not bring them back', async () => {
  const { api, db } = testApp();
  const a = jiraTicket(db, 'AC-1'); const b = jiraTicket(db, 'AC-2'); const keep = jiraTicket(db, 'AC-3');
  const r = await api('POST', '/api/jira/reject', {}, { ids: [a, b] });
  assert.deepEqual(r, { rejected: 2 });
  assert.ok(!exists(db, a) && !exists(db, b) && exists(db, keep));
  assert.ok(tombstoned(db, 'AC-1') && tombstoned(db, 'AC-2') && !tombstoned(db, 'AC-3'));
});

test('reject only touches tickets still in the lane: a placed ticket, a non-Jira ticket and an unknown id are left alone', async () => {
  const { api, db } = testApp();
  const placed = jiraTicket(db, 'AC-4', 0);
  const manual = jiraTicket(db, 'AC-5', 1, 'manual');
  const r = await api('POST', '/api/jira/reject', {}, { ids: [placed, manual, 9999] });
  assert.deepEqual(r, { rejected: 0 });
  assert.ok(exists(db, placed) && exists(db, manual));
  assert.ok(!tombstoned(db, 'AC-4') && !tombstoned(db, 'AC-5'));
});

test('reject refuses a missing, empty or malformed ids list with a plain 400', async () => {
  const { api } = testApp();
  await refusal(api('POST', '/api/jira/reject', {}, {}), 400, /ids must be a list/);
  await refusal(api('POST', '/api/jira/reject', {}, { ids: [] }), 400, /ids must be a list/);
  await refusal(api('POST', '/api/jira/reject', {}, { ids: ['1'] }), 400, /ids must be a list/);
  await refusal(api('POST', '/api/jira/reject', {}, { ids: [0] }), 400, /ids must be a list/);
  await refusal(api('POST', '/api/jira/reject', {}, { ids: Array.from({ length: 501 }, (_, i) => i + 1) }), 400, /limited to 500/);
});

test('a rejected key can be allowed back through the existing dismissed-list route', async () => {
  const { api, db } = testApp();
  const a = jiraTicket(db, 'AC-6');
  await api('POST', '/api/jira/reject', {}, { ids: [a] });
  assert.deepEqual((await api('GET', '/api/jira/dismissed', {}, {})).map((d) => d.key), ['AC-6']);
  await api('DELETE', '/api/jira/dismissed/AC-6', {}, {});
  assert.ok(!tombstoned(db, 'AC-6'));
});
