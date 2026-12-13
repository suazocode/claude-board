import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run } from '../src/db.js';
import { addLink, listLinks, removeLink } from '../src/links/store.js';
import { detectLinks, MAX_AUTO } from '../src/links/detect.js';

const pr = (n, repo = 'a/b') => `https://github.com/${repo}/pull/${n}`;
function setup() {
  const db = openDb(':memory:');
  run(db, "INSERT INTO tickets (title) VALUES ('t')");
  return db;
}

test('two PR URLs in a result become two auto links', () => {
  const db = setup();
  const added = detectLinks(db, 1, `Opened ${pr(1)} and (${pr(2, 'c/d')}/files).`);
  assert.deepEqual(added.map((l) => [l.kind, l.ref, l.source]), [['pr', pr(1), 'auto'], ['pr', pr(2, 'c/d'), 'auto']]);
  assert.equal(listLinks(db, 1).length, 2);
});

test('the same URL twice gives one link; more than five URLs give five', () => {
  const db = setup();
  assert.equal(detectLinks(db, 1, `${pr(1)} then again ${pr(1)}`).length, 1);
  assert.equal(MAX_AUTO, 5);
  const six = [1, 2, 3, 4, 5, 6].map((n) => pr(10 + n)).join(' ');
  assert.equal(detectLinks(db, 1, six).length, 5);
  assert.equal(listLinks(db, 1).length, 6); // the earlier link plus five new ones
});

test('issues, bare PR numbers and empty text add nothing', () => {
  const db = setup();
  assert.deepEqual(detectLinks(db, 1, 'See https://github.com/a/b/issues/3 and PR #934, fixes #12'), []);
  assert.deepEqual(detectLinks(db, 1, ''), []);
  assert.deepEqual(detectLinks(db, 1, null), []);
  assert.equal(listLinks(db, 1).length, 0);
});

test('a deleted auto link is not added again by a later run', () => {
  const db = setup();
  const [link] = detectLinks(db, 1, pr(1));
  removeLink(db, link.id);
  assert.deepEqual(detectLinks(db, 1, `again ${pr(1)} and ${pr(2)}`).map((l) => l.ref), [pr(2)]);
});

test('an existing manual link is not duplicated and keeps its source', () => {
  const db = setup();
  addLink(db, 1, { kind: 'pr', ref: pr(1), source: 'you' });
  assert.deepEqual(detectLinks(db, 1, pr(1)), []);
  const links = listLinks(db, 1);
  assert.equal(links.length, 1); assert.equal(links[0].source, 'you');
});

test('a PR you added by hand and then deleted is not brought back by a later recap', () => {
  const db = setup();
  const { link } = addLink(db, 1, { kind: 'pr', ref: pr(1), source: 'you' });
  removeLink(db, link.id);
  assert.deepEqual(detectLinks(db, 1, `again ${pr(1)}`), []);
  assert.equal(listLinks(db, 1).length, 0);
});
