import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

// Where the claude CLI lives on this Mac. The desktop app bundles one copy per version under
// ~/Library/Application Support/Claude/claude-code/<version>/<hash>/claude.app/...; it is not on PATH.
export function candidateBinaries(home = os.homedir()) {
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
export function resolveBinary(configured, candidates = candidateBinaries) {
  if (configured && fs.existsSync(configured)) return configured;
  return candidates()[0]?.path || configured || '';
}

// The environment a claude child gets: no nested-session markers, no board or Electron internals (the board's
// own token must not reach the model's tools), and a PATH that works when the app was launched from Finder.
export function childEnv(base = process.env) {
  const env = { ...base };
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k.startsWith('CLAUDE_BOARD_') || k.startsWith('ELECTRON_') || k.startsWith('DELEGATE_')) delete env[k];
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
