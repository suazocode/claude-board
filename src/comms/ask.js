import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { childEnv } from '../runner/claude-bin.js';
import { killTree, treeSpawnOptions } from '../runner/platform.js';
import { ensureScratchRepo } from '../runner/runner.js';

export const WORK_HOURS = [6, 20]; // local hours in which the timers poll; the Refresh buttons work any time
export const inHours = (ms) => { const h = new Date(ms).getHours(); return h >= WORK_HOURS[0] && h < WORK_HOURS[1]; };

// The command line of a read-only question: cheap model, no built-in tools, only the named connector tools, the connector's write tools
// denied by name on top (a -p run denies what is not allowed, but a user's own settings may allow more), an answer in a fixed shape.
export const askArgs = ({ allow, deny, schema }) => ['-p', '--output-format', 'json', '--model', 'haiku', '--no-session-persistence', '--tools', '', '--max-budget-usd', '0.75',
  '--allowedTools', ...allow, '--disallowedTools', ...deny, '--json-schema', JSON.stringify(schema)];

function runClaude({ bin, args, prompt, dir, tool, timeoutMs, spawnImpl }) {
  return new Promise((resolve, reject) => {
    let out = '', err = '', done = false, p;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
    const timer = setTimeout(() => { killTree(p, 'SIGKILL'); finish(reject, new Error(`Claude took longer than 4 minutes to read ${tool}; try Refresh again later`)); }, timeoutMs);
    try { p = spawnImpl(bin, args, { cwd: dir, env: childEnv(), stdio: ['pipe', 'pipe', 'pipe'], ...treeSpawnOptions(), shell: false }); }
    catch (e) { return finish(reject, new Error(`could not start Claude: ${e.code || e.message}`)); }
    p.stdout.setEncoding('utf8'); p.stdout.on('data', (c) => { out = (out + c).slice(-2000000); });
    p.stderr.setEncoding('utf8'); p.stderr.on('data', (c) => { err = (err + c).slice(-4000); });
    p.on('error', (e) => finish(reject, new Error(`could not start Claude: ${e.code || e.message}`)));
    p.on('close', (code) => finish(resolve, { out, err, code }));
    p.stdin.on('error', () => {}); p.stdin.end(prompt);
  });
}

// Asks Claude one question through a claude.ai connector and returns { payload, cost }. `tool` is the name in the messages, `connector` the
// name under Claude Settings > Connectors, `folder` the scratch folder. Throws an Error whose message says what to do.
export async function askClaude({ bin, workspaceRoot, folder, args, prompt, tool, connector = tool, timeoutMs = 4 * 60000, spawnImpl = spawn }) {
  const file = typeof bin === 'function' ? bin() : bin;
  if (!file || !fs.existsSync(file)) throw new Error('the Claude program was not found: open Settings and press Detect');
  const dir = path.join(path.resolve(workspaceRoot), folder);
  fs.mkdirSync(dir, { recursive: true });
  ensureScratchRepo(dir);
  const { out, err, code } = await runClaude({ bin: file, args, prompt, dir, tool, timeoutMs, spawnImpl });
  let j;
  try { j = JSON.parse(out); } catch { throw new Error(`Claude did not answer (exit ${code}${err ? `: ${err.trim().split('\n').pop().slice(0, 160)}` : ''})`); }
  const cost = j.total_cost_usd ?? null;
  const fail = (message) => Object.assign(new Error(message), { cost });
  if (j.is_error) {
    const text = String(j.result || '');
    throw fail(/not logged in/i.test(text) ? 'Claude is not signed in: sign in again, then press Refresh' : `Claude stopped: ${text.slice(0, 200) || 'unknown error'}`);
  }
  if ((j.permission_denials || []).length) throw fail(`Claude is not allowed to read ${tool} here: connect ${connector} under Claude Settings > Connectors, then press Refresh`);
  let payload = j.structured_output;
  if (!payload) { try { payload = JSON.parse(j.result); } catch { /* reported below */ } }
  if (!payload) throw fail(`${tool} is not connected to Claude, or it answered in an unexpected form: connect ${connector} under Claude Settings > Connectors, then press Refresh`);
  return { payload, cost };
}
