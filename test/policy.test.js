import test from 'node:test';
import assert from 'node:assert/strict';
import { externalHref, isAppOrigin } from '../electron/policy.cjs';

test('isAppOrigin compares scheme, host and port', () => {
  assert.equal(isAppOrigin('http://127.0.0.1:5123/#board', 'http://127.0.0.1:5123'), true);
  assert.equal(isAppOrigin('http://127.0.0.1:5123@evil.example/', 'http://127.0.0.1:5123'), false);
  assert.equal(isAppOrigin('http://127.0.0.1:51234/', 'http://127.0.0.1:5123'), false);
  assert.equal(isAppOrigin('javascript:alert(1)', 'http://127.0.0.1:5123'), false);
});

test('externalHref only passes web and slack links', () => {
  assert.equal(externalHref('https://x.test/a'), 'https://x.test/a');
  assert.ok(externalHref('slack://channel?id=1').startsWith('slack:'));
  assert.equal(externalHref('file:///etc/passwd'), null);
  assert.equal(externalHref('javascript:alert(1)'), null);
  assert.equal(externalHref('not a url'), null);
});

test('isRevealableDownload accepts a zip or a team file directly in Downloads and nothing else', async () => {
  const { isRevealableDownload } = await import('../electron/policy.cjs');
  const dl = '/Users/x/Downloads';
  assert.equal(isRevealableDownload('/Users/x/Downloads/Claude-Board-0.3.0-apple-silicon.zip', dl), true);
  assert.equal(isRevealableDownload('/Users/x/Downloads/claude-board-team-2026-11-20.json', dl), true);
  assert.equal(isRevealableDownload('/Users/x/Downloads/claude-board-team-2026-11-20 (2).json', dl), true);
  assert.equal(isRevealableDownload('/Users/x/Downloads/notes.json', dl), false);
  assert.equal(isRevealableDownload('/Users/x/Downloads/claude-board-team-x.json', dl), false);
  assert.equal(isRevealableDownload('/Users/x/Downloads/sub/claude-board-team-2026-11-20.json', dl), false);
  assert.equal(isRevealableDownload('/Users/x/Downloads/../.ssh/claude-board-team-2026-11-20.json', dl), false);
  assert.equal(isRevealableDownload('/Users/x/Other/claude-board-team-2026-11-20.json', dl), false);
  assert.equal(isRevealableDownload(42, dl), false);
});
