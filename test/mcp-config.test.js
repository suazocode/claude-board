import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeMcpConfig, removeMcpConfig, DELEGATE_TOOL, MCP_SERVER_NAME } from '../src/runner/mcp-config.js';

test('writes a 0600 config naming the board server with the run token in its env, and removes it', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cb-mcp-')), '.mcp');
  const file = writeMcpConfig({ dir, name: 'abc-123', serverScript: '/app/src/runner/mcp-server.js', execPath: '/usr/local/bin/node', baseUrl: 'http://127.0.0.1:4000', token: 'tok', pollMs: 50, maxMs: 65 * 60000 });
  assert.equal(file, path.join(dir, 'abc-123.json'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700); // the folder was created by writeMcpConfig
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  const s = cfg.mcpServers[MCP_SERVER_NAME];
  assert.deepEqual([s.command, s.args], ['/usr/local/bin/node', ['/app/src/runner/mcp-server.js']]);
  assert.deepEqual(s.env, { ELECTRON_RUN_AS_NODE: '1', DELEGATE_URL: 'http://127.0.0.1:4000', DELEGATE_TOKEN: 'tok', DELEGATE_POLL_MS: '50', DELEGATE_MAX_MS: '3900000', NO_PROXY: '127.0.0.1,localhost' });
  assert.equal(DELEGATE_TOOL, `mcp__${MCP_SERVER_NAME}__delegate`);
  removeMcpConfig(file);
  assert.equal(fs.existsSync(file), false);
  removeMcpConfig(file); // idempotent
});

test('an existing wide-open file at that path is replaced by a fresh 0600 one', () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cb-mcp-')), '.mcp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'x.json'), 'old', { mode: 0o644 });
  const file = writeMcpConfig({ dir, name: 'x', serverScript: '/s.js', execPath: '/n', baseUrl: 'http://127.0.0.1:1', token: 'secret' });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(file, 'utf8'), /secret/);
});

test('refuses a name that could leave the folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-mcp-'));
  assert.throws(() => writeMcpConfig({ dir, name: '../x', serverScript: '/s.js', execPath: '/n', baseUrl: 'http://127.0.0.1:1', token: 't' }), /name/);
});
