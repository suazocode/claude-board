// The checks a watch can run. An agent that parks a ticket names ONE of a handful of check types; the board runs it
// itself. There is deliberately no shell and no general program: an earlier design accepted shell-style commands filtered
// by per-program rules, and a review found ways to write files, start programs and read secrets through allowed
// programs (sort --compress-program, uniq OUT, git fetch --upload-pack, gh api -iXPOST, ps showing the board token...).
// A check here is parsed into one of the types below and either answered in JavaScript (file and process checks) or
// run as `gh` with arguments the board builds, never ones the agent supplies.
//
//   file-exists PATH             passes when the file or folder exists
//   file-missing PATH            passes when it does not
//   file-contains PATH "TEXT"    passes when the text appears in the last 1 MB of the file (plain text, no pattern)
//   pid-exited PID               passes when that process no longer exists
//   gh-pr-checks NUMBER OWNER/REPO   passes when no check on the pull request is still pending; the output says if any failed
//   gh-run-done RUN_ID OWNER/REPO    passes when the GitHub Actions run has completed, whatever its conclusion
//
// File paths must lie inside the run's working folder or a temp folder, so a check cannot probe the rest of the disk.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { killTree, treeSpawnOptions, isWin, envVar, findWinExe, winSystemDir } from './platform.js';

export const OUTPUT_CHARS = 4000;
export const CHECK_TIMEOUT_MS = 30000;
const READ_TAIL_BYTES = 1024 * 1024;
const MAX_CHECK_CHARS = 1000;

export const ALLOWED_HELP = 'A check is one of: `file-exists PATH`, `file-missing PATH`, `file-contains PATH "TEXT"` (plain text in the last 1 MB), `pid-exited PID`, `gh-pr-checks NUMBER OWNER/REPO` (passes when no check on the PR is still pending, and says which failed), `gh-run-done RUN_ID OWNER/REPO` (passes when the Actions run has completed). PATH must be inside the working folder or a temp folder. For a build, start it detached and have it write a flag file when it finishes, or check its log for the final line.';

// Splits a check into words. Single or double quotes group words; there are no escapes and no expansions of any kind.
export function tokenize(input) {
  const s = String(input ?? '');
  if (!s.trim()) throw new Error('the check is empty');
  if (s.length > MAX_CHECK_CHARS) throw new Error(`the check is longer than ${MAX_CHECK_CHARS} characters`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(s) || /[\r\n]/.test(s)) throw new Error('the check has a control character or a line break');
  const out = [];
  let cur = '', has = false, quote = '';
  for (const ch of s) {
    if (quote) { if (ch === quote) quote = ''; else cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; has = true; continue; }
    if (ch === ' ' || ch === '\t') { if (has || cur) { out.push(cur); cur = ''; has = false; } continue; }
    cur += ch; has = true;
  }
  if (quote) throw new Error('a quote is not closed');
  if (has || cur) out.push(cur);
  return out;
}

const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;
const DIGITS = /^[1-9][0-9]{0,11}$/;
const noArgs = (args, n, usage) => (args.length === n ? null : `usage: ${usage}`);

const TYPES = {
  'file-exists': { usage: 'file-exists PATH', check: (a) => noArgs(a, 1, 'file-exists PATH') },
  'file-missing': { usage: 'file-missing PATH', check: (a) => noArgs(a, 1, 'file-missing PATH') },
  'file-contains': { usage: 'file-contains PATH "TEXT"', check: (a) => noArgs(a, 2, 'file-contains PATH "TEXT"') || (a[1] ? null : 'the text to look for is empty') },
  'pid-exited': { usage: 'pid-exited PID', check: (a) => noArgs(a, 1, 'pid-exited PID') || (DIGITS.test(a[0]) && Number(a[0]) > 1 ? null : 'PID must be a process number') },
  'gh-pr-checks': { usage: 'gh-pr-checks NUMBER OWNER/REPO', check: (a) => noArgs(a, 2, 'gh-pr-checks NUMBER OWNER/REPO') || (DIGITS.test(a[0]) ? null : 'NUMBER must be the pull request number') || (REPO.test(a[1]) ? null : 'REPO must look like owner/name') },
  'gh-run-done': { usage: 'gh-run-done RUN_ID OWNER/REPO', check: (a) => noArgs(a, 2, 'gh-run-done RUN_ID OWNER/REPO') || (DIGITS.test(a[0]) ? null : 'RUN_ID must be the run number') || (REPO.test(a[1]) ? null : 'REPO must look like owner/name') },
};

// Returns { type, args } or throws an Error whose message says what is allowed.
export function parseCheck(command) {
  const fail = (why) => { throw new Error(`check refused: ${why}. ${ALLOWED_HELP}`); };
  let words;
  try { words = tokenize(command); } catch (e) { fail(e.message); }
  const [type, ...args] = words;
  if (!Object.hasOwn(TYPES, type)) fail(`"${type}" is not a check type`);
  const why = TYPES[type].check(args);
  if (why) fail(why);
  if (args.some((a) => a.includes('\0'))) fail('a NUL character');
  return { type, args };
}

// Error string or null; for callers that only validate.
export function checkCommand(command) {
  try { parseCheck(command); return null; } catch (e) { return e.message; }
}

// The folders a file check may look in: the run's folder and the temp folders, with symlinks resolved.
function roots(cwd) {
  const list = [cwd, os.tmpdir(), '/tmp', '/private/tmp'].filter(Boolean);
  const out = new Set();
  for (const r of list) { try { out.add(fs.realpathSync(r)); } catch { /* not there */ } }
  return [...out];
}
const inside = (p, root) => { const rel = path.relative(root, p); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };

// Resolves PATH against cwd and returns { full } when it lies inside an allowed folder, or { error }. The file may not exist
// yet (file-exists is what waits for it): its folder is resolved instead, so a symlinked folder cannot lead outside.
export function resolveInside(p, cwd) {
  if (!cwd) return { error: 'the parked run (and its folder) is no longer recorded' };
  const abs = path.resolve(cwd, p);
  let real;
  try { real = fs.realpathSync(abs); }
  catch { try { real = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)); } catch { real = abs; } }
  return roots(cwd).some((r) => inside(real, r)) ? { full: real } : { error: `${p} is outside the working folder and the temp folders` };
}

function fileContains(full, text) {
  let fd;
  try {
    fd = fs.openSync(full, 'r');
    const { size } = fs.fstatSync(fd);
    const len = Math.min(size, READ_TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    const hit = lines.find((l) => l.includes(text));
    return hit === undefined ? { pass: false, output: `"${text}" not found in the last ${len} bytes` } : { pass: true, output: hit.slice(0, 300) };
  } catch (e) { return { pass: false, output: e.code === 'ENOENT' ? 'the file does not exist yet' : `could not read the file: ${e.code || e.message}` }; }
  finally { if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* closed */ } } }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } // EPERM: it exists but belongs to someone else
}

const GH_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
export function findGh({ platform = process.platform, env = process.env } = {}) {
  if (isWin(platform)) return findWinExe('gh', [['ProgramFiles', 'GitHub CLI'], ['LOCALAPPDATA', 'Programs', 'GitHub CLI']], env);
  for (const d of GH_DIRS) { const p = path.join(d, 'gh'); try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ } }
  return '';
}

// A tiny environment: no tokens, no PATH entries from anywhere else, nothing the board was started with.
// On Windows gh also needs to be told where its login (APPDATA) and the system folders are.
const WIN_CHECK_VARS = ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'SystemRoot', 'TEMP'];
export function checkEnv(base = process.env, platform = process.platform) {
  const win = isWin(platform) ? Object.fromEntries(WIN_CHECK_VARS.map((k) => [k, envVar(base, k)]).filter(([, v]) => v)) : {};
  return { ...win, PATH: isWin(platform) ? winSystemDir(base) : GH_DIRS.join(':'), HOME: base.HOME || os.homedir(), LANG: 'C', NO_COLOR: '1', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_SPINNER_DISABLED: '1' };
}

// Runs gh with fixed arguments, capped output and a hard deadline: when the deadline passes gh and
// anything it started are killed and the promise resolves at once, whether or not the pipes have closed.
export function runGh(args, { timeoutMs, spawnImpl, env }) {
  return new Promise((resolve) => {
    const bin = findGh();
    if (!bin) return resolve({ code: null, output: '', error: 'gh (the GitHub command line) is not installed' });
    let out = '', finished = false, p;
    const finish = (r) => { if (finished) return; finished = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => { killTree(p, 'SIGKILL'); finish({ code: null, output: out.trim(), error: `gh did not answer within ${Math.round(timeoutMs / 1000)} s` }); }, timeoutMs);
    try { p = spawnImpl(bin, args, { cwd: os.tmpdir(), env, stdio: ['ignore', 'pipe', 'pipe'], ...treeSpawnOptions(), shell: false }); }
    catch (e) { return finish({ code: null, output: '', error: `could not start gh: ${e.code || e.message}` }); }
    const add = (c) => { out = (out + c).slice(-OUTPUT_CHARS * 2); };
    p.stdout.setEncoding('utf8'); p.stdout.on('data', add);
    p.stderr.setEncoding('utf8'); p.stderr.on('data', add);
    p.on('error', (e) => finish({ code: null, output: '', error: `could not start gh: ${e.code || e.message}` }));
    p.on('close', (code) => finish({ code, output: out.trim().slice(-OUTPUT_CHARS), error: '' }));
  });
}

// Runs a check. Resolves { code, output, error }: code 0 means the thing is done, 1 not yet, null when the check could not
// be run; error says why in that case.
export async function runWatchCheck(command, { cwd, env = checkEnv(), timeoutMs = CHECK_TIMEOUT_MS, spawnImpl = spawn } = {}) {
  let parsed;
  try { parsed = parseCheck(command); } catch (e) { return { code: null, output: '', error: e.message }; }
  const { type, args } = parsed;
  const done = (pass, output) => ({ code: pass ? 0 : 1, output, error: '' });
  if (type === 'pid-exited') { const gone = !alive(Number(args[0])); return done(gone, gone ? `process ${args[0]} has exited` : `process ${args[0]} is still running`); }
  if (type === 'gh-pr-checks') {
    const r = await runGh(['pr', 'checks', args[0], '--repo', args[1]], { timeoutMs, spawnImpl, env });
    if (r.error) return r;
    // gh exits 0 when every check passed, 1 when one failed, 8 while any is pending. Done means no longer pending, so the agent
    // is resumed on a failure too and can act on it; the output says which.
    if (r.code === 0) return { ...r, output: `all checks passed\n${r.output}` };
    if (r.code === 1) return { ...r, code: 0, output: `some checks FAILED\n${r.output}` };
    if (r.code === 8) return { ...r, code: 1 };
    return { code: null, output: r.output, error: `gh could not read the checks: ${r.output.split('\n')[0] || `exit ${r.code}`}` };
  }
  if (type === 'gh-run-done') {
    const r = await runGh(['run', 'view', args[0], '--repo', args[1], '--json', 'status,conclusion'], { timeoutMs, spawnImpl, env });
    if (r.error || r.code !== 0) return r.error ? r : { code: null, output: r.output, error: `gh could not read the run: ${r.output.split('\n')[0] || `exit ${r.code}`}` };
    try {
      const j = JSON.parse(r.output);
      return done(j.status === 'completed', `status=${j.status}${j.conclusion ? ` conclusion=${j.conclusion}` : ''}`);
    } catch { return { code: null, output: r.output, error: 'gh answered with something that is not JSON' }; }
  }
  const where = resolveInside(args[0], cwd);
  if (where.error) return { code: null, output: '', error: where.error };
  const exists = fs.existsSync(where.full);
  if (type === 'file-exists') return done(exists, exists ? `${args[0]} exists` : `${args[0]} does not exist yet`);
  if (type === 'file-missing') return done(!exists, exists ? `${args[0]} still exists` : `${args[0]} is gone`);
  const r = fileContains(where.full, args[1]);
  return done(r.pass, r.output);
}
