import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAuthStatus, checkLogin, LoginMonitor } from '../src/runner/login.js';
import { testApp } from './helpers.js';

const status = (o) => JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', ...o });

test('parseAuthStatus tells a subscription login, no login and the Console key apart', () => {
  assert.equal(parseAuthStatus(status({})).state, 'ok');
  assert.equal(parseAuthStatus(status({ loggedIn: false, authMethod: 'none' })).state, 'signed_out');
  assert.equal(parseAuthStatus(status({ authMethod: 'api_key', apiKeySource: '/login managed key' })).state, 'wrong_kind');
  assert.equal(parseAuthStatus(status({ authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' })).state, 'ok'); // a key from the environment works with -p
  assert.equal(parseAuthStatus('not json').state, 'unknown');
  assert.equal(parseAuthStatus('').state, 'unknown');
});

test('checkLogin runs claude auth status and still reads the answer when claude exits non-zero', async () => {
  let seen;
  const ok = await checkLogin({ bin: '/x/claude', env: {}, exec: async (bin, args) => { seen = [bin, args]; return { stdout: status({}) }; } });
  assert.deepEqual(seen, ['/x/claude', ['auth', 'status']]);
  assert.equal(ok.state, 'ok');
  const out = await checkLogin({ bin: '/x/claude', env: {}, exec: async () => { const e = new Error('exit 1'); e.stdout = status({ loggedIn: false, authMethod: 'none' }); throw e; } });
  assert.equal(out.state, 'signed_out');
  assert.equal((await checkLogin({ bin: '/x/claude', env: {}, exec: async () => { throw new Error('ENOENT'); } })).state, 'unknown');
  assert.equal((await checkLogin({ bin: '', env: {} })).state, 'unknown');
});

test('LoginMonitor: check stores the answer and the command to fix it; overlapping checks share one probe', async () => {
  let calls = 0;
  const m = new LoginMonitor({ bin: () => '/Apps/My Claude/claude', check: async () => { calls++; return { state: 'signed_out', method: 'none' }; }, now: () => new Date('2026-11-12T10:00:00Z') });
  const [a, b] = await Promise.all([m.check(), m.check()]);
  assert.equal(calls, 1);
  assert.equal(a.state, 'signed_out'); assert.equal(b.state, 'signed_out');
  assert.equal(a.checked_at, '2026-11-12T10:00:00.000Z');
  assert.equal(a.command, '"/Apps/My Claude/claude" auth login --claudeai'); // quoted: the real path has spaces
  const broken = new LoginMonitor({ bin: () => 'x', check: async () => { throw new Error('boom'); } });
  assert.equal((await broken.check()).state, 'unknown'); // a failing probe never throws out
});

test('LoginMonitor: a run that fails on login flips it at once, a finished run proves it is fine', async () => {
  const m = new LoginMonitor({ bin: () => 'x', check: async () => ({ state: 'ok', method: 'claude.ai' }) });
  await m.check();
  m.noteRun({ kind: 'end', status: 'failed', error: 'budget exceeded' });
  assert.equal(m.status().state, 'ok'); // other failures do not count
  m.noteRun({ kind: 'text', status: 'failed', error: 'Claude is not logged in: x' });
  assert.equal(m.status().state, 'ok'); // only end events count
  m.noteRun({ kind: 'end', status: 'failed', error: 'Claude is not logged in: still failing after 4 tries (Not logged in · Please run /login)' });
  assert.deepEqual([m.status().state, m.status().from_run], ['signed_out', true]);
  m.noteRun({ kind: 'end', status: 'done' });
  assert.deepEqual([m.status().state, m.status().from_run], ['ok', false]);
});

test('GET /api/login returns the status and POST /api/login/check refreshes it', async () => {
  const login = new LoginMonitor({ bin: () => '/c/claude', check: async () => ({ state: 'wrong_kind', method: 'api_key' }) });
  const { api } = testApp({ login });
  assert.equal((await api('GET', '/api/login', {}, {})).state, 'unknown'); // nothing checked yet
  const r = await api('POST', '/api/login/check', {}, {});
  assert.deepEqual([r.state, r.method], ['wrong_kind', 'api_key']);
  assert.equal((await api('GET', '/api/login', {}, {})).state, 'wrong_kind');
  assert.match(r.command, /auth login --claudeai$/);
});

test('without a monitor the login routes say unknown and the check is refused', async () => {
  const { api } = testApp();
  assert.equal((await api('GET', '/api/login', {}, {})).state, 'unknown');
  await assert.rejects(api('POST', '/api/login/check', {}, {}), /not available/);
});
