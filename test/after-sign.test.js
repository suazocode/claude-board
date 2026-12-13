// test/after-sign.test.js: the app is signed with a requirement that names the app, not one build, so macOS keeps the privacy grants Chris gives it across rebuilds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { requirementFor, codesignArgs } = createRequire(import.meta.url)('../build/after-sign.cjs');

test('the requirement names the app identifier and nothing about one build', () => {
  assert.equal(requirementFor('com.chrisredgrave.claude-board'), 'designated => identifier "com.chrisredgrave.claude-board"');
  assert.doesNotMatch(requirementFor('com.chrisredgrave.claude-board'), /cdhash/);
});

test('the app is re-signed ad hoc, on its own (not --deep, so the helpers keep their own signatures)', () => {
  const args = codesignArgs('/x/Claude Board.app', 'com.chrisredgrave.claude-board');
  assert.deepEqual(args, ['--force', '--sign', '-', '-r=designated => identifier "com.chrisredgrave.claude-board"', '/x/Claude Board.app']);
  assert.equal(args.includes('--deep'), false);
});

test('an identifier that could break out of the requirement is refused', () => {
  assert.throws(() => requirementFor('bad"id'), /identifier/);
  assert.throws(() => requirementFor(''), /identifier/);
});
