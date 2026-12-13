import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferLink, PR_URL, LINK_KINDS } from '../src/links/infer.js';

const SITE = 'https://accelins.atlassian.net';
const ok = (input, expected) => assert.deepEqual(inferLink(input, { jiraSite: SITE }), { ok: true, ...expected }, input);
const no = (input, re) => { const r = inferLink(input, { jiraSite: SITE }); assert.equal(r.ok, false, input); assert.match(r.error, re, input); };

test('pull request URLs become pr links with the canonical URL', () => {
  ok('https://github.com/accelins/data-domain-policy/pull/934', { kind: 'pr', ref: 'https://github.com/accelins/data-domain-policy/pull/934' });
  ok('https://github.com/accelins/data-domain-policy/pull/934/files?x=1#diff', { kind: 'pr', ref: 'https://github.com/accelins/data-domain-policy/pull/934' });
  ok('github.com/accelins/data-domain-policy/pull/934', { kind: 'pr', ref: 'https://github.com/accelins/data-domain-policy/pull/934' }); // scheme optional
  ok('https://github.com/accelins/data-domain-policy/issues/9', { kind: 'url', ref: 'https://github.com/accelins/data-domain-policy/issues/9' });
});
test('jira keys and browse URLs on the configured site become jira links', () => {
  ok('AC-93186', { kind: 'jira', ref: 'AC-93186' });
  ok('ac-93186', { kind: 'jira', ref: 'AC-93186' });
  ok(`${SITE}/browse/AC-93186?focusedCommentId=1`, { kind: 'jira', ref: 'AC-93186' });
  ok('https://other.atlassian.net/browse/AC-1', { kind: 'url', ref: 'https://other.atlassian.net/browse/AC-1' }); // not our site
});
test('known document hosts become doc links', () => {
  for (const u of ['https://accelins.atlassian.net/wiki/spaces/PT1/pages/1', 'https://docs.google.com/document/d/x', 'https://drive.google.com/file/d/x', 'https://www.notion.so/x', 'https://acme.sharepoint.com/sites/x', 'https://miro.com/app/board/x']) assert.equal(inferLink(u, { jiraSite: SITE }).kind, 'doc', u);
});
test('paths become file links, with ~ expanded and file:// accepted', () => {
  ok('/Users/chris/Developer/notes.md', { kind: 'file', ref: '/Users/chris/Developer/notes.md' });
  assert.equal(inferLink('~/Developer/x.md', { home: '/Users/chris' }).ref, '/Users/chris/Developer/x.md');
  assert.equal(inferLink('file:///Users/chris/a%20b.txt', {}).ref, '/Users/chris/a b.txt');
  no('/Users/chris/../../etc/passwd', /path/);   // no .. segments
});
test('other http(s) URLs are urls; everything else is refused with a plain message', () => {
  ok('https://example.com/a?b=1', { kind: 'url', ref: 'https://example.com/a?b=1' });
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x/y', 'ssh://git@x/y', 'hello there', '', '   ', 'x'.repeat(501)]) no(bad, /./);
  no('javascript:alert(1)', /http/);
});
test('a kind can be forced, but test links and notes never infer', () => {
  assert.deepEqual(inferLink('dbt build, 12 unit tests', { kind: 'test' }), { ok: true, kind: 'test', ref: 'dbt build, 12 unit tests' });
  assert.equal(inferLink('https://example.com', { kind: 'doc' }).kind, 'doc');
  assert.equal(inferLink('x', { kind: 'bogus' }).ok, false);
  assert.ok(LINK_KINDS.includes('note'));
});
test('PR_URL finds every full pull request URL in free text', () => {
  const found = [...'See https://github.com/a/b/pull/1 and (https://github.com/c/d/pull/22/files). Not https://github.com/a/b/issues/3.'.matchAll(PR_URL)].map((m) => m[0]);
  assert.deepEqual(found, ['https://github.com/a/b/pull/1', 'https://github.com/c/d/pull/22']);
});
test('a forced kind must fit the thing: pr, jira and file are strict, doc and url take any http(s) link', () => {
  assert.equal(inferLink('/Users/chris/x.md', { kind: 'url' }).ok, false);
  assert.equal(inferLink('https://example.com/a', { kind: 'file' }).ok, false);
  assert.equal(inferLink('https://example.com/a', { kind: 'pr' }).ok, false);
  assert.equal(inferLink('https://example.com/a', { kind: 'jira' }).ok, false);
  assert.deepEqual(inferLink('https://github.com/a/b/pull/1/files', { kind: 'url' }), { ok: true, kind: 'url', ref: 'https://github.com/a/b/pull/1/files' });
  assert.deepEqual(inferLink('AC-5', { kind: 'jira' }), { ok: true, kind: 'jira', ref: 'AC-5' });
});

test('PR_URL refuses . and .. as the repo and needs the number to end at a boundary', () => {
  const find = (s) => [...s.matchAll(PR_URL)].map((m) => m[0]);
  assert.deepEqual(find('https://github.com/a/./pull/1 https://github.com/a/../pull/2'), []);
  assert.deepEqual(find('https://github.com/a/b/pull/12abc'), []);
  assert.deepEqual(find('https://github.com/a/b/pull/12_x'), []);
  assert.deepEqual(find('https://github.com/a/b/pull/12.'), ['https://github.com/a/b/pull/12']);
  assert.deepEqual(find('(https://github.com/a/b/pull/12)'), ['https://github.com/a/b/pull/12']);
  assert.deepEqual(find('https://github.com/a/b/pull/12/files'), ['https://github.com/a/b/pull/12']);
  assert.deepEqual(find('https://github.com/a/.github/pull/3 https://github.com/a/b..c/pull/4'), ['https://github.com/a/.github/pull/3', 'https://github.com/a/b..c/pull/4']);
  assert.equal(inferLink('https://github.com/a/b/pull/12abc', {}).kind, 'url');
  assert.equal(inferLink('https://github.com/a/../pull/1', {}).kind, 'url');
});

test('note is refused unless allowNote is passed', () => {
  assert.equal(inferLink('anything', { kind: 'note' }).ok, false);
  assert.match(inferLink('anything', { kind: 'note' }).error, /note/);
  assert.deepEqual(inferLink('a note', { kind: 'note', allowNote: true }), { ok: true, kind: 'note', ref: 'a note' });
});
