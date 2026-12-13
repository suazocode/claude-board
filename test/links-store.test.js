import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { addLink, isDismissed, listLinks, updateLink, removeLink, linkSummaries, STATES, LinkError } from '../src/links/store.js';

const PR = 'https://github.com/a/b/pull/1';
function setup() {
  const db = openDb(':memory:');
  run(db, "INSERT INTO tickets (title) VALUES ('one')");
  run(db, "INSERT INTO tickets (title) VALUES ('two')");
  return db;
}

test('adding then repeating a link returns the same row with created false', () => {
  const db = setup();
  const a = addLink(db, 1, { kind: 'pr', ref: PR, label: 'Fix' });
  assert.equal(a.created, true);
  assert.equal(a.link.kind, 'pr'); assert.equal(a.link.label, 'Fix'); assert.equal(a.link.source, 'you'); assert.deepEqual({ ...a.link.detail }, {});
  const b = addLink(db, 1, { kind: 'pr', ref: PR });
  assert.equal(b.created, false); assert.equal(b.link.id, a.link.id);
  assert.equal(addLink(db, 2, { kind: 'pr', ref: PR }).created, true); // same ref on another ticket is a different link
  assert.equal(listLinks(db, 1).length, 1);
});

test('bad kind, bad state and long label are refused with a 400 LinkError', () => {
  const db = setup();
  const bad = (opts, re) => assert.throws(() => addLink(db, 1, opts), (e) => e instanceof LinkError && e.status === 400 && re.test(e.message));
  bad({ kind: 'bogus', ref: 'x' }, /kind/);
  bad({ kind: 'test', ref: 'x', state: 'maybe' }, /state/);
  bad({ kind: 'doc', ref: 'https://x.io', state: 'pass' }, /state/);
  bad({ kind: 'url', ref: 'https://x.io', label: 'x'.repeat(201) }, /label/);
  bad({ kind: 'url', ref: 'x'.repeat(501) }, /ref|500/);
  bad({ kind: 'url', ref: '' }, /ref/);
  assert.equal(addLink(db, 1, { kind: 'test', ref: 'dbt build', state: 'pass' }).link.state, 'pass');
  assert.deepEqual(STATES.test, ['pass', 'fail', 'pending']);
});

test('an unknown ticket is a 404 LinkError', () => {
  const db = setup();
  assert.throws(() => addLink(db, 99, { kind: 'url', ref: 'https://x.io' }), (e) => e instanceof LinkError && e.status === 404);
});

test('deleting an auto link suppresses auto re-adds; a manual add clears the suppression', () => {
  const db = setup();
  const { link } = addLink(db, 1, { kind: 'pr', ref: PR, source: 'auto' });
  assert.equal(isDismissed(db, 1, 'pr', PR), false);
  assert.equal(removeLink(db, link.id), true);
  assert.equal(isDismissed(db, 1, 'pr', PR), true);
  assert.equal(addLink(db, 1, { kind: 'pr', ref: PR, source: 'auto' }), null);
  assert.equal(listLinks(db, 1).length, 0);
  const again = addLink(db, 1, { kind: 'pr', ref: PR, source: 'you' });
  assert.equal(again.created, true);
  assert.equal(isDismissed(db, 1, 'pr', PR), false);
});

test('deleting any link is remembered, whatever its source', () => {
  const db = setup();
  const c = addLink(db, 1, { kind: 'test', ref: 'suite', source: 'claude' }).link;
  const m = addLink(db, 1, { kind: 'doc', ref: 'https://docs.google.com/d/1' }).link;
  removeLink(db, c.id); removeLink(db, m.id);
  assert.equal(isDismissed(db, 1, 'test', 'suite'), true);
  assert.equal(isDismissed(db, 1, 'doc', 'https://docs.google.com/d/1'), true);
  assert.equal(removeLink(db, 12345), false);
});

test('a dismissed link is refused for auto and claude, and only a hand add clears the dismissal', () => {
  const db = setup();
  const { link } = addLink(db, 1, { kind: 'pr', ref: PR });
  removeLink(db, link.id);
  assert.equal(addLink(db, 1, { kind: 'pr', ref: PR, source: 'auto' }), null);
  assert.equal(addLink(db, 1, { kind: 'pr', ref: PR, source: 'claude' }), null);
  assert.equal(isDismissed(db, 1, 'pr', PR), true);
  assert.equal(listLinks(db, 1).length, 0);
  assert.equal(addLink(db, 1, { kind: 'pr', ref: PR, source: 'you' }).created, true);
  assert.equal(isDismissed(db, 1, 'pr', PR), false);
});

test('updateLink can take a new source (a hand edit makes the link yours) and uses the Jira site for a kind change', () => {
  const db = setup();
  const t = addLink(db, 1, { kind: 'test', ref: 'suite', source: 'claude', state: 'pending' }).link;
  assert.equal(updateLink(db, t.id, { state: 'fail', source: 'you' }).source, 'you');
  assert.throws(() => updateLink(db, t.id, { source: 'root' }), (e) => e instanceof LinkError && e.status === 400);
  const u = addLink(db, 1, { kind: 'url', ref: 'https://acme.atlassian.net/browse/AC-77' }).link;
  assert.throws(() => updateLink(db, u.id, { kind: 'jira' }), (e) => e instanceof LinkError); // no site known: it is not a Jira URL
  const j = updateLink(db, u.id, { kind: 'jira' }, { jiraSite: 'https://acme.atlassian.net' });
  assert.deepEqual([j.kind, j.ref], ['jira', 'AC-77']);
});

test('note links are refused by a kind change', () => {
  const db = setup();
  const u = addLink(db, 1, { kind: 'url', ref: 'https://x.io' }).link;
  assert.throws(() => updateLink(db, u.id, { kind: 'note' }), (e) => e instanceof LinkError && e.status === 400 && /note/.test(e.message));
});

test('deleting the ticket cascades to links and dismissed rows', () => {
  const db = setup();
  const { link } = addLink(db, 1, { kind: 'pr', ref: PR, source: 'auto' });
  addLink(db, 1, { kind: 'url', ref: 'https://x.io' });
  removeLink(db, link.id);
  run(db, 'DELETE FROM tickets WHERE id = 1');
  assert.equal(all(db, 'SELECT * FROM links').length, 0);
  assert.equal(all(db, 'SELECT * FROM link_dismissed').length, 0);
});

test('linkSummaries is one map, PR then test then the rest, capped at 6', () => {
  const db = setup();
  addLink(db, 1, { kind: 'url', ref: 'https://a.io' });
  addLink(db, 1, { kind: 'test', ref: 't1', state: 'fail' });
  addLink(db, 1, { kind: 'pr', ref: PR, label: 'P', state: 'open' });
  for (let i = 0; i < 6; i++) addLink(db, 1, { kind: 'doc', ref: `https://docs.google.com/d/${i}` });
  addLink(db, 2, { kind: 'file', ref: '/x/y' });
  const m = linkSummaries(db, [1, 2, 3]);
  const one = m.get(1);
  assert.equal(one.length, 6);
  assert.deepEqual(one.slice(0, 2).map((l) => l.kind), ['pr', 'test']);
  assert.deepEqual({ ...one[0] }, { kind: 'pr', ref: PR, label: 'P', state: 'open' });
  assert.deepEqual(m.get(2).map((l) => l.kind), ['file']);
  assert.equal(m.has(3), false);
  assert.equal(linkSummaries(db, []).size, 0);
});

test('updateLink sets label and test state; a pr state needs allowPrState', () => {
  const db = setup();
  const t = addLink(db, 1, { kind: 'test', ref: 'suite', state: 'pending' }).link;
  assert.equal(updateLink(db, t.id, { state: 'pass', label: 'green' }).state, 'pass');
  assert.throws(() => updateLink(db, t.id, { state: 'open' }), (e) => e instanceof LinkError && e.status === 400);
  const p = addLink(db, 1, { kind: 'pr', ref: PR }).link;
  assert.throws(() => updateLink(db, p.id, { state: 'merged' }), (e) => e instanceof LinkError && e.status === 400);
  const after = updateLink(db, p.id, { state: 'merged', detail: { review: 'APPROVED' }, checked_at: '2026-11-17 10:00:00' }, { allowPrState: true });
  assert.equal(after.state, 'merged'); assert.equal(after.detail.review, 'APPROVED'); assert.equal(after.checked_at, '2026-11-17 10:00:00');
  assert.throws(() => updateLink(db, 12345, { label: 'x' }), (e) => e instanceof LinkError && e.status === 404);
});

test('updateLink can change kind, re-validating the ref and dropping a state that no longer fits', () => {
  const db = setup();
  const t = addLink(db, 1, { kind: 'test', ref: 'https://ci.example.com/run/1', state: 'pass' }).link;
  const moved = updateLink(db, t.id, { kind: 'url' });
  assert.equal(moved.kind, 'url'); assert.equal(moved.state, '');
  assert.throws(() => updateLink(db, t.id, { kind: 'file' }), (e) => e instanceof LinkError && e.status === 400); // not a path
  addLink(db, 1, { kind: 'doc', ref: 'https://docs.google.com/d/1' });
  const d = addLink(db, 1, { kind: 'url', ref: 'https://docs.google.com/d/1' }).link;
  assert.throws(() => updateLink(db, d.id, { kind: 'doc' }), (e) => e instanceof LinkError && e.status === 409); // that link already exists
});

test('rows come back as plain data with parsed detail', () => {
  const db = setup();
  const { link } = addLink(db, 1, { kind: 'pr', ref: PR, detail: { review: 'APPROVED', checks: { pass: 3, fail: 0, pending: 1 } } });
  assert.deepEqual({ ...listLinks(db, 1)[0].detail.checks }, { pass: 3, fail: 0, pending: 1 });
  assert.equal(get(db, 'SELECT detail FROM links WHERE id = ?', link.id).detail.startsWith('{'), true);
});
