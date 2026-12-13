import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { checkTools, checkModel, checkPermissionMode, checkPrompt, clampSystemPrompt, resolveCwd, MAX_PROMPT_CHARS, MAX_SYSTEM_PROMPT_CHARS } from '../src/runner/policy.js';

test('tool patterns: names with optional (args), mcp__ prefix, never flags', () => {
  assert.deepEqual(checkTools(['Read', 'Edit', 'Bash(git *)', 'mcp__slack__send', 'Bash(git commit -m "a,b")']), ['Read', 'Edit', 'Bash(git *)', 'mcp__slack__send', 'Bash(git commit -m "a,b")']);
  assert.deepEqual(checkTools([]), []);
  assert.deepEqual(checkTools(undefined), []);
  for (const bad of ['--dangerously-skip-permissions', '-x', 'Bash(rm) ; ls', 'Bash((nested))', '', 'tool with space', 42, 'Bash(a\nb)']) assert.throws(() => checkTools([bad]), /not accepted/, String(bad));
});

test('model and permission mode are allowlisted', () => {
  assert.equal(checkModel('opus'), 'opus');
  assert.throws(() => checkModel('gpt-5'), /model not allowed/);
  assert.throws(() => checkModel('Opus'), /model not allowed/);
  assert.equal(checkPermissionMode(''), '');
  assert.equal(checkPermissionMode(undefined), '');
  assert.equal(checkPermissionMode('acceptEdits'), 'acceptEdits');
  assert.throws(() => checkPermissionMode('bypassPermissions'), /permission mode not allowed/);
});

test('prompt and system prompt sizes', () => {
  assert.equal(checkPrompt('hi'), 'hi');
  assert.throws(() => checkPrompt('   '), /empty/);
  assert.throws(() => checkPrompt('x'.repeat(MAX_PROMPT_CHARS + 1)), /longer than/);
  assert.equal(clampSystemPrompt('y'.repeat(MAX_SYSTEM_PROMPT_CHARS + 50)).length, MAX_SYSTEM_PROMPT_CHARS);
  assert.equal(clampSystemPrompt(null), '');
});

test('resolveCwd keeps runs under the git root or the workspace root', () => {
  const gitRoot = '/Users/x/Developer/git', workspaceRoot = '/Users/x/Library/App/workspaces';
  assert.equal(resolveCwd({ repo: 'data-domain-policy', gitRoot, workspaceRoot, ticketId: 7 }), path.join(gitRoot, 'data-domain-policy'));
  assert.equal(resolveCwd({ cwd: '/Users/x/Developer/git/wt-policy-ac1', gitRoot, workspaceRoot, ticketId: 7 }), '/Users/x/Developer/git/wt-policy-ac1');
  assert.equal(resolveCwd({ gitRoot, workspaceRoot, ticketId: 7 }), path.join(workspaceRoot, 'ticket-7'));
  assert.equal(resolveCwd({ cwd: '/Users/x/Library/App/workspaces/ticket-7', gitRoot, workspaceRoot, ticketId: 7 }), '/Users/x/Library/App/workspaces/ticket-7');
  assert.throws(() => resolveCwd({ cwd: '/Users/x/Developer/git/../../.ssh', gitRoot, workspaceRoot, ticketId: 7 }), /must be under/);
  assert.throws(() => resolveCwd({ cwd: '/etc', gitRoot, workspaceRoot, ticketId: 7 }), /must be under/);
  assert.throws(() => resolveCwd({ cwd: '/Users/x/Developer/git-other', gitRoot, workspaceRoot, ticketId: 7 }), /must be under/);
  assert.throws(() => resolveCwd({ cwd: '/etc', gitRoot: '', workspaceRoot: '/w', ticketId: 1 }), /absolute/);
  assert.throws(() => resolveCwd({ repo: '../secrets', gitRoot, workspaceRoot, ticketId: 7 }), /folder name/);
  assert.throws(() => resolveCwd({ repo: 'a/b', gitRoot, workspaceRoot, ticketId: 7 }), /folder name/);
});

test('buildArgs: directsOnly turns every built-in tool off, and nothing else changes without it', async () => {
  const { buildArgs } = await import('../src/runner/args.js');
  const base = { model: 'opus', systemPrompt: '', tools: [], budgetUsd: 1, permissionMode: '', sessionId: '2f1b6d3e-8a44-4c5e-9d1a-0b7e5a1c9f10', resume: false };
  const on = buildArgs({ ...base, directsOnly: true });
  const i = on.indexOf('--tools');
  assert.ok(i >= 0 && on[i + 1] === '');
  assert.equal(buildArgs(base).includes('--tools'), false);
});

test('buildArgs: --strict-mcp-config is never added, with or without a config, even if a caller still passes strictMcp', async () => {
  const { buildArgs } = await import('../src/runner/args.js');
  const base = { model: 'opus', systemPrompt: '', tools: [], budgetUsd: 1, permissionMode: '', sessionId: '2f1b6d3e-8a44-4c5e-9d1a-0b7e5a1c9f10', resume: false };
  assert.equal(buildArgs({ ...base, strictMcp: true }).includes('--strict-mcp-config'), false);
  assert.equal(buildArgs({ ...base, mcpConfig: '/tmp/a.json' }).includes('--strict-mcp-config'), false);
  const withConfig = buildArgs({ ...base, mcpConfig: '/tmp/a.json', strictMcp: true });
  assert.equal(withConfig.includes('--strict-mcp-config'), false);
  assert.equal(withConfig[withConfig.indexOf('--mcp-config') + 1], '/tmp/a.json');
});
