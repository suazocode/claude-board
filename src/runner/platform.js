// What differs between macOS and Windows when the board looks for a program, starts one, or stops one with its children.
// Every function takes the platform and environment as parameters so the Windows side is testable anywhere.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const isWin = (platform = process.platform) => platform === 'win32';

// Windows variable names ignore case (PATH is usually spelled Path), but a copy of process.env does not.
export function envVar(env, name) {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  return key === undefined ? '' : env[key] || '';
}

// The absolute folders on a Windows PATH. Relative entries are dropped: they would depend on the folder a run works in.
export function winPathDirs(env = process.env) {
  return envVar(env, 'PATH').split(';').map((d) => d.trim().replace(/^"(.*)"$/, '$1')).filter((d) => d && path.isAbsolute(d));
}

export const winSystemDir = (env = process.env) => path.join(envVar(env, 'SystemRoot') || 'C:\\Windows', 'System32');

// The first name.exe in the usual install folders ([variable, ...parts]), then on PATH; '' when there is none.
export function findWinExe(name, installs, env = process.env) {
  const usual = installs.filter(([v]) => envVar(env, v)).map(([v, ...parts]) => path.join(envVar(env, v), ...parts));
  return [...usual, ...winPathDirs(env)].map((d) => path.join(d, `${name}.exe`)).find((p) => fs.existsSync(p)) || '';
}

// Spawn options for a child that killTree must be able to stop together with its own children. On macOS it leads a process
// group. On Windows there are no groups to signal; `detached` there would leave the child without a console, and every
// console program it starts would then open a window of its own. A hidden console is inherited instead.
export const treeSpawnOptions = (platform = process.platform) => (isWin(platform) ? { detached: false, windowsHide: true } : { detached: true });

// Ends a child and everything it started; falls back to the child alone. Windows has no graceful signal for a console program,
// so there any signal is a forced stop. It is synchronous because on quit the board exits right after calling it.
export function killTree(child, signal, { platform = process.platform, env = process.env, exec = execFileSync } = {}) {
  if (!child) return;
  if (isWin(platform)) {
    if (child.exitCode != null || child.signalCode != null) return; // gone: Windows may have given its number to another program
    if (child.pid) {
      try { exec(path.join(winSystemDir(env), 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000, windowsHide: true }); return; }
      catch { /* already gone, or taskkill could not run */ }
    }
  } else if (child.pid) { try { process.kill(-child.pid, signal); return; } catch { /* no group (fake spawn) or already gone */ } }
  try { child.kill(signal); } catch { /* already gone */ }
}
