import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildArgs } from '../src/runner/args.js';

const base = { model: 'sonnet', systemPrompt: 'You are X.', tools: ['Read', 'Bash(git *)'], budgetUsd: 2, permissionMode: 'acceptEdits', sessionId: '11111111-1111-4111-8111-111111111111', resume: false };

test('a first run gets a fresh session id and every agent setting', () => {
  const a = buildArgs(base);
  assert.deepEqual(a.slice(0, 5), ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']);
  assert.ok(a.includes('--model') && a[a.indexOf('--model') + 1] === 'sonnet');
  assert.ok(a.includes('--session-id') && a[a.indexOf('--session-id') + 1] === base.sessionId);
  assert.equal(a.includes('--resume'), false);
  assert.ok(a.includes('--append-system-prompt=You are X.'));
  const i = a.indexOf('--allowedTools');
  assert.deepEqual(a.slice(i + 1, i + 3), ['Read', 'Bash(git *)']);
  assert.ok(a.includes('--max-budget-usd') && a[a.indexOf('--max-budget-usd') + 1] === '2');
  assert.ok(a.includes('--permission-mode') && a[a.indexOf('--permission-mode') + 1] === 'acceptEdits');
  // --allowedTools is variadic, so it must be the last option (the prompt goes in on stdin, never argv)
  assert.equal(a.indexOf('--allowedTools') > a.indexOf('--permission-mode'), true);
});

test('a resumed run passes --resume and no session id; blanks are omitted', () => {
  const a = buildArgs({ ...base, resume: true, systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '' });
  assert.ok(a.includes('--resume') && a[a.indexOf('--resume') + 1] === base.sessionId);
  assert.equal(a.includes('--session-id'), false);
  assert.equal(a.some((x) => x.startsWith('--append-system-prompt')), false);
  assert.equal(a.includes('--allowedTools'), false);
  assert.equal(a.includes('--max-budget-usd'), false);
  assert.equal(a.includes('--permission-mode'), false);
});

test('a persona that starts with a dash is still a value, not a flag', () => {
  const a = buildArgs({ ...base, systemPrompt: '--dangerously-skip-permissions' });
  assert.ok(a.includes('--append-system-prompt=--dangerously-skip-permissions'));
  assert.equal(a.includes('--dangerously-skip-permissions'), false);
});

test('bad inputs are refused before anything is spawned', () => {
  assert.throws(() => buildArgs({ ...base, model: 'gpt' }), /model not allowed/);
  assert.throws(() => buildArgs({ ...base, tools: ['-x'] }), /not accepted/);
  assert.throws(() => buildArgs({ ...base, permissionMode: 'bypassPermissions' }), /permission mode/);
  assert.throws(() => buildArgs({ ...base, sessionId: 'not-a-uuid' }), /session id/);
});

test('budget must be a finite positive number', () => {
  assert.equal(buildArgs({ ...base, budgetUsd: Infinity }).includes('--max-budget-usd'), false);
  const a = buildArgs({ ...base, budgetUsd: '3' });
  assert.equal(a[a.indexOf('--max-budget-usd') + 1], '3');
});

test('a delegating run gets --mcp-config and both board tools allowed, with --allowedTools still last, and never --strict-mcp-config', () => {
  const sid = '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab';
  const base = { model: 'sonnet', systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '', sessionId: sid, resume: false };
  const a = buildArgs({ ...base, tools: ['Read'], mcpConfig: '/tmp/x/abc.json', delegate: true });
  const i = a.indexOf('--mcp-config');
  assert.equal(a[i + 1], '/tmp/x/abc.json');
  assert.equal(a.includes('--strict-mcp-config'), false);
  assert.deepEqual(a.slice(a.indexOf('--allowedTools') + 1), ['Read', 'mcp__board__delegate', 'mcp__board__wait_for', 'mcp__board__link']);
  // a caller that still passes the old option changes nothing
  const stale = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json', strictMcp: true, delegate: true });
  assert.equal(stale.includes('--strict-mcp-config'), false);
  const none = buildArgs({ ...base, mcpConfig: '/tmp/x/abc.json', delegate: true });
  assert.deepEqual(none.slice(none.indexOf('--allowedTools') + 1), ['mcp__board__delegate', 'mcp__board__wait_for', 'mcp__board__link']);
  assert.equal(buildArgs(base).includes('--mcp-config'), false);
  assert.throws(() => buildArgs({ ...base, mcpConfig: 'relative.json' }), /mcp config/);
  assert.throws(() => buildArgs({ ...base, mcpConfig: '/tmp/x/abc.txt' }), /mcp config/);
});

test('a run without reports gets --mcp-config without --strict-mcp-config and only wait_for and link allowed', () => {
  const sid = '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab';
  const a = buildArgs({ model: 'sonnet', systemPrompt: '', tools: ['Read'], budgetUsd: null, permissionMode: '', sessionId: sid, resume: false, mcpConfig: '/tmp/x/abc.json' });
  const i = a.indexOf('--mcp-config');
  assert.equal(a[i + 1], '/tmp/x/abc.json');
  assert.equal(a.includes('--strict-mcp-config'), false);
  assert.deepEqual(a.slice(a.indexOf('--allowedTools') + 1), ['Read', 'mcp__board__wait_for', 'mcp__board__link']);
});
