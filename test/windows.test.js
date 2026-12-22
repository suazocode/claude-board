// Windows behaviour, driven through the `platform` and `env` parameters so it runs on any OS. Temp folders stand in for
// C:\Users\... and Program Files. The last tests start real processes and only run on Windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { candidateBinaries, resolveBinary, childEnv } from '../src/runner/claude-bin.js';
import { killTree, treeSpawnOptions } from '../src/runner/platform.js';
import { findGh, checkEnv, runGh } from '../src/runner/watch-check.js';
import { findGit, ensureScratchRepo } from '../src/runner/runner.js';

const win = { platform: 'win32' };
const onWindows = { skip: process.platform !== 'win32' && 'needs Windows' };
const tmp = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cb-win-'));
const touch = (...parts) => { const p = path.join(...parts); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, '', { mode: 0o755 }); return p; };

function pc() {
  const root = tmp();
  const home = path.join(root, 'Users', 'chris');
  const env = { USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), ProgramFiles: path.join(root, 'Program Files'), SystemRoot: path.join(root, 'Windows'), Path: '' };
  return { root, home, env, find: () => candidateBinaries(home, { ...win, env }) };
}
const NPM_EXE = ['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'];

test('windows: claude is found in the native install, then npm, then the desktop app newest first', () => {
  const { home, env, find } = pc();
  assert.deepEqual(find(), []);
  const old = touch(env.APPDATA, 'Claude', 'claude-code', '2.1.99', 'claude.exe');
  const store = touch(env.LOCALAPPDATA, 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude', 'claude-code', '2.1.209', 'claude.exe');
  const hashed = touch(env.APPDATA, 'Claude', 'claude-code', '2.1.300', 'abc123', 'claude.exe');
  const npm = touch(env.APPDATA, 'npm', ...NPM_EXE);
  const native = touch(home, '.local', 'bin', 'claude.exe');
  assert.deepEqual(find().map((c) => c.path), [native, npm, hashed, store, old]);
  assert.deepEqual(find().slice(2).map((c) => [c.version, c.source]), [['2.1.300', 'desktop'], ['2.1.209', 'desktop'], ['2.1.99', 'desktop']]);
});

test('windows: claude is found on PATH, and an npm claude.cmd there leads to the claude.exe it wraps', () => {
  const { root, env, find } = pc();
  const direct = touch(root, 'tools', 'claude.exe');
  touch(root, 'nodejs', 'claude.cmd');
  const wrapped = touch(root, 'nodejs', ...NPM_EXE);
  touch(root, 'broken', 'claude.cmd'); // no claude.exe behind it: nothing we can start
  env.Path = ['tools', 'nodejs', 'broken'].map((d) => path.join(root, d)).join(';');
  assert.deepEqual(find().map((c) => c.path), [direct, wrapped]);
});

test('windows: the desktop app\'s own Claude.exe alias in WindowsApps is not taken for the CLI', () => {
  const { env, find } = pc();
  const alias = touch(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'claude.exe');
  env.Path = path.dirname(alias);
  assert.deepEqual(find(), []);
});

test('windows: a claude listed twice, or in a relative PATH entry, is not repeated or trusted', () => {
  const { home, env, find } = pc();
  const native = touch(home, '.local', 'bin', 'claude.exe');
  env.Path = `${path.dirname(native)};"${path.dirname(native)}";.;node_modules/.bin`;
  assert.deepEqual(find().map((c) => c.path), [native]);
});

test('windows: a saved claude.cmd resolves to the claude.exe it wraps', () => {
  const { env } = pc();
  const cmd = touch(env.APPDATA, 'npm', 'claude.cmd');
  const exe = touch(env.APPDATA, 'npm', ...NPM_EXE);
  assert.equal(resolveBinary(cmd, () => [], 'win32'), exe);
  assert.equal(resolveBinary(exe, () => [], 'win32'), exe);
});

test('windows: childEnv keeps the one Path variable, whatever its case, and splits it on semicolons', () => {
  const env = childEnv({ Path: 'C:\\Windows\\system32;C:\\Program Files\\Git\\cmd', CLAUDE_CODE_X: '1', CLAUDE_CODE_GIT_BASH_PATH: 'D:\\Git\\bin\\bash.exe' }, 'win32');
  assert.deepEqual(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH').length, 1);
  assert.deepEqual(env.PATH.split(';'), ['C:\\Windows\\system32', 'C:\\Program Files\\Git\\cmd', path.join(os.homedir(), '.local', 'bin')]);
  assert.equal('CLAUDE_CODE_X' in env, false);
  assert.equal(env.CLAUDE_CODE_GIT_BASH_PATH, 'D:\\Git\\bin\\bash.exe'); // how Claude Code finds a Git Bash installed elsewhere
});

test('windows: gh is found in Program Files, then on PATH', () => {
  const { root, env } = pc();
  assert.equal(findGh({ ...win, env }), '');
  const scoop = touch(root, 'scoop', 'gh.exe');
  env.Path = `.;${path.dirname(scoop)}`;
  assert.equal(findGh({ ...win, env }), scoop);
  const installed = touch(env.ProgramFiles, 'GitHub CLI', 'gh.exe');
  assert.equal(findGh({ ...win, env }), installed);
});

test('windows: the check environment lets gh reach its login and the system, and still carries no tokens', () => {
  const { env } = pc();
  const got = checkEnv({ ...env, GH_TOKEN: 'secret', GITHUB_TOKEN: 's', CLAUDE_BOARD_TOKEN: 't', Path: './node_modules/.bin' }, 'win32');
  assert.deepEqual([got.APPDATA, got.LOCALAPPDATA, got.USERPROFILE, got.SystemRoot], [env.APPDATA, env.LOCALAPPDATA, env.USERPROFILE, env.SystemRoot]);
  assert.deepEqual(Object.keys(got).filter((k) => /token/i.test(k)), []);
  assert.equal(got.PATH, path.join(env.SystemRoot, 'System32'));
});

test('windows: git is found in Program Files, a per-user install, then on PATH', () => {
  const { root, env } = pc();
  assert.equal(findGit({ ...win, env }), '');
  const onPath = touch(root, 'scoop', 'git.exe');
  env.Path = path.dirname(onPath);
  assert.equal(findGit({ ...win, env }), onPath);
  const user = touch(env.LOCALAPPDATA, 'Programs', 'Git', 'cmd', 'git.exe');
  assert.equal(findGit({ ...win, env }), user);
  const machine = touch(env.ProgramFiles, 'Git', 'cmd', 'git.exe');
  assert.equal(findGit({ ...win, env }), machine);
});

test('windows: killTree ends the whole tree with taskkill, and falls back to the child when taskkill fails', () => {
  const calls = [], kills = [];
  const child = { pid: 4242, exitCode: null, signalCode: null, kill: (s) => kills.push(s) };
  const env = { SystemRoot: 'C:\\Windows' };
  killTree(child, 'SIGTERM', { ...win, env, exec: (bin, args, opts) => calls.push([bin, args, opts.windowsHide]) });
  assert.deepEqual(calls, [[path.join('C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', '4242', '/T', '/F'], true]]);
  assert.deepEqual(kills, []);
  killTree(child, 'SIGTERM', { ...win, env, exec: () => { throw new Error('exit 128'); } });
  assert.deepEqual(kills, ['SIGTERM']);
});

test('windows: killTree leaves a child that already exited alone, since its process number may belong to another program', () => {
  const calls = [];
  killTree({ pid: 4242, exitCode: 0, signalCode: null, kill() {} }, 'SIGKILL', { ...win, env: {}, exec: (...a) => calls.push(a) });
  assert.deepEqual(calls, []);
});

test('runs lead a process group on macOS and get a hidden console on Windows', () => {
  assert.deepEqual(treeSpawnOptions('darwin'), { detached: true });
  assert.deepEqual(treeSpawnOptions('win32'), { detached: false, windowsHide: true });
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn) => { for (let i = 0; i < 100; i++) { if (fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

test('on Windows: killTree really ends a grandchild', onWindows, async () => {
  const script = "const k = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(k.pid); setInterval(() => {}, 1000);";
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'], ...treeSpawnOptions() });
  const pid = Number(await new Promise((r) => child.stdout.once('data', (d) => r(String(d)))));
  assert.ok(alive(pid));
  killTree(child, 'SIGTERM');
  assert.ok(await until(() => !alive(pid)), 'the grandchild is gone');
  assert.ok(await until(() => child.exitCode !== null || child.signalCode !== null), 'the child is gone');
});

test('on Windows: the installed git makes a scratch repo', { skip: onWindows.skip || (!findGit() && 'no git here') }, () => {
  const dir = tmp();
  assert.equal(ensureScratchRepo(dir), true);
  assert.ok(fs.existsSync(path.join(dir, '.git', 'HEAD')));
});

test('on Windows: the installed gh starts in the check environment', { skip: onWindows.skip || (!findGh() && 'no gh here') }, async () => {
  const r = await runGh(['--version'], { timeoutMs: 20000, spawnImpl: spawn, env: checkEnv() });
  assert.deepEqual([r.code, r.error], [0, '']);
  assert.match(r.output, /^gh version/);
});
