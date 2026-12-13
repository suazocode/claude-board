import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { candidateBinaries, compareVersions, probeVersion, childEnv } from '../src/runner/claude-bin.js';

test('candidateBinaries lists desktop-bundled binaries newest first, then PATH-style locations', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-home-'));
  const mk = (v, hash) => { const bin = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code', v, hash, 'claude.app', 'Contents', 'MacOS', 'claude'); fs.mkdirSync(path.dirname(bin), { recursive: true }); fs.writeFileSync(bin, '#!/bin/sh\necho 2.1.0 (Claude Code)\n', { mode: 0o755 }); return bin; };
  const old = mk('2.1.299', 'aaa'), newest = mk('2.1.321', 'bbb'), mid = mk('2.1.317', 'ccc');
  fs.mkdirSync(path.join(home, '.claude', 'local'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'local', 'claude'), '#!/bin/sh\n', { mode: 0o755 });
  const c = candidateBinaries(home);
  assert.deepEqual(c.map((x) => x.path).slice(0, 3), [newest, mid, old]);
  assert.equal(c[0].version, '2.1.321');
  assert.equal(c[3].source, 'path');
  assert.equal(candidateBinaries(path.join(home, 'nowhere')).length, 0);
});

test('compareVersions orders dotted versions numerically', () => {
  assert.ok(compareVersions('2.1.321', '2.1.299') > 0);
  assert.ok(compareVersions('2.10.0', '2.9.9') > 0);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
});

test('probeVersion returns the --version line or empty on failure', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-bin-'));
  const bin = path.join(dir, 'claude');
  fs.writeFileSync(bin, '#!/bin/sh\necho "2.1.321 (Claude Code)"\n', { mode: 0o755 });
  assert.equal(probeVersion(bin), '2.1.321 (Claude Code)');
  assert.equal(probeVersion(path.join(dir, 'missing')), '');
});

test('childEnv strips nested-session and board vars and appends to PATH once', () => {
  const env = childEnv({ PATH: '/mine/bin:/usr/bin', CLAUDECODE: '1', CLAUDE_CODE_X: '1', CLAUDE_BOARD_TOKEN: 's', ELECTRON_RUN_AS_NODE: '1', DELEGATE_TOKEN: 't', KEEP: 'y' });
  assert.deepEqual(Object.keys(env).sort(), ['KEEP', 'PATH']);
  const parts = env.PATH.split(':');
  assert.equal(parts[0], '/mine/bin');
  assert.ok(parts.includes('/opt/homebrew/bin'));
  assert.equal(parts.length, new Set(parts).size);
});
