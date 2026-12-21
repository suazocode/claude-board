import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { isWin, envVar, winPathDirs } from './platform.js';

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

// On Windows npm puts a claude.cmd on PATH, which cannot be started without a shell; the claude.exe it wraps sits below it.
const NPM_EXE = ['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'];

// The desktop app's copies, one folder per version, some with a hash folder in between. The Store build of the app writes to a
// private copy of AppData under Packages, which other programs have to open by its real path.
function windowsDesktopCopies(env) {
  const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
  const roots = [];
  const roaming = envVar(env, 'APPDATA'), local = envVar(env, 'LOCALAPPDATA');
  if (roaming) roots.push(path.join(roaming, 'Claude', 'claude-code'));
  if (local) for (const p of ls(path.join(local, 'Packages'))) if (/^Claude_/i.test(p)) roots.push(path.join(local, 'Packages', p, 'LocalCache', 'Roaming', 'Claude', 'claude-code'));
  const out = [];
  for (const root of roots) {
    for (const v of ls(root).filter((n) => /^\d+\.\d+\.\d+$/.test(n))) {
      const dir = path.join(root, v);
      const bin = [dir, ...ls(dir).map((h) => path.join(dir, h))].map((d) => path.join(d, 'claude.exe')).find((p) => fs.existsSync(p));
      if (bin) out.push({ path: bin, version: v, source: 'desktop' });
    }
  }
  return out.sort((a, b) => compareVersions(b.version, a.version));
}

// The documented installs first (they update themselves), then PATH, then the desktop app's copies. WindowsApps is skipped: the
// Claude.exe there is an alias that opens the desktop app, not the CLI.
function windowsBinaries(home, env) {
  const dirs = [path.join(home, '.local', 'bin')];
  if (envVar(env, 'APPDATA')) dirs.push(path.join(envVar(env, 'APPDATA'), 'npm'));
  dirs.push(...winPathDirs(env).filter((d) => !/[\\/]WindowsApps[\\/]?$/i.test(d)));
  const found = dirs.flatMap((d) => [path.join(d, 'claude.exe'), path.join(d, ...NPM_EXE)]).filter((p) => fs.existsSync(p));
  const seen = new Set();
  return [...found.map((p) => ({ path: p, version: '', source: 'path' })), ...windowsDesktopCopies(env)]
    .filter((c) => { const k = c.path.toLowerCase(); return !seen.has(k) && seen.add(k); });
}

// Where the claude CLI lives on this computer. On a Mac: the desktop app bundles one copy per version under
// ~/Library/Application Support/Claude/claude-code/<version>/<hash>/claude.app/...; it is not on PATH.
export function candidateBinaries(home = os.homedir(), { platform = process.platform, env = process.env } = {}) {
  if (isWin(platform)) return windowsBinaries(home, env);
  const out = [];
  const root = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code');
  if (fs.existsSync(root)) {
    const versions = fs.readdirSync(root).filter((v) => /^\d+\.\d+\.\d+$/.test(v)).sort(compareVersions).reverse();
    for (const v of versions) {
      for (const hash of fs.readdirSync(path.join(root, v))) {
        const bin = path.join(root, v, hash, 'claude.app', 'Contents', 'MacOS', 'claude');
        if (fs.existsSync(bin)) out.push({ path: bin, version: v, source: 'desktop' });
      }
    }
  }
  for (const p of [path.join(home, '.claude', 'local', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude']) {
    if (fs.existsSync(p)) out.push({ path: p, version: '', source: 'path' });
  }
  return out;
}

// The configured path if it still exists; else the newest bundled copy. The desktop app keeps one folder per version and
// removes the old ones when it updates, so a path saved last month can be gone, and a new install has none saved.
export function resolveBinary(configured, candidates = candidateBinaries, platform = process.platform) {
  if (isWin(platform) && /\.(cmd|ps1)$/i.test(configured || '')) {
    const exe = path.join(path.dirname(configured), ...NPM_EXE);
    if (fs.existsSync(exe)) return exe;
  }
  if (configured && fs.existsSync(configured)) return configured;
  return candidates()[0]?.path || configured || '';
}

// The environment a claude child gets: no nested-session markers, no board or Electron internals (the board's
// own token must not reach the model's tools), and a PATH that works when the app was launched from Finder.
export function childEnv(base = process.env, platform = process.platform) {
  const env = { ...base };
  for (const k of Object.keys(env)) {
    if (isWin(platform) && k === 'CLAUDE_CODE_GIT_BASH_PATH') continue; // the user's own setting: where Git Bash is installed
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k.startsWith('CLAUDE_BOARD_') || k.startsWith('ELECTRON_') || k.startsWith('DELEGATE_')) delete env[k];
  }
  if (isWin(platform)) {
    const dirs = [...envVar(base, 'PATH').split(';'), path.join(os.homedir(), '.local', 'bin')].filter(Boolean);
    for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH') delete env[k]; // two spellings would hide one of them
    env.PATH = [...new Set(dirs)].join(';');
    return env;
  }
  const parts = [base.PATH || '', '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', path.join(os.homedir(), '.local', 'bin')].filter(Boolean).join(':').split(':').filter(Boolean);
  env.PATH = [...new Set(parts)].join(':');
  return env;
}

export function probeVersion(bin) {
  const env = childEnv();
  try { return execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 10000, env }).trim(); }
  catch { return ''; }
}

const execFileP = promisify(execFile);
export async function probeVersionAsync(bin) {
  try { return (await execFileP(bin, ['--version'], { encoding: 'utf8', timeout: 10000, env: childEnv() })).stdout.trim(); }
  catch { return ''; }
}
