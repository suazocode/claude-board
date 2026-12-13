import { spawn } from 'node:child_process';
import { runGh, checkEnv } from '../runner/watch-check.js';
import { PR_URL } from './infer.js';

// Parses a canonical PR URL into { owner, repo, number } or null. Never trusts anything but the strict pattern.
export function parsePr(ref) { const m = [...String(ref).matchAll(PR_URL)][0]; return m && m[0] === ref ? { owner: m[1], repo: m[2], number: m[3] } : null; }

// What gh printed -> { state, label, review, checks }. isDraft wins over OPEN; the check roll-up counts SUCCESS/NEUTRAL/SKIPPED
// as pass, FAILURE/ERROR/TIMED_OUT/CANCELLED/ACTION_REQUIRED as fail, anything else as pending.
export function readPr(json) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  const raw = String(j.state || '').toUpperCase();
  const state = raw === 'MERGED' ? 'merged' : raw === 'CLOSED' ? 'closed' : j.isDraft ? 'draft' : 'open';
  const checks = { pass: 0, fail: 0, pending: 0 };
  for (const c of Array.isArray(j.statusCheckRollup) ? j.statusCheckRollup : []) {
    const v = String(c.conclusion || c.state || c.status || '').toUpperCase();
    if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(v)) checks.pass++;
    else if (['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(v)) checks.fail++;
    else checks.pending++;
  }
  return { state, label: String(j.title || '').slice(0, 200), review: String(j.reviewDecision || ''), checks };
}

// One gh call. Resolves { ok: true, ...readPr } or { ok: false, error }. Never throws.
export async function fetchPr(ref, { timeoutMs = 30000, spawnImpl = spawn, env = checkEnv() } = {}) {
  const pr = parsePr(ref);
  if (!pr) return { ok: false, error: 'not a pull request link' };
  const r = await runGh(['pr', 'view', pr.number, '--repo', `${pr.owner}/${pr.repo}`, '--json', 'state,isDraft,title,reviewDecision,statusCheckRollup'], { timeoutMs, spawnImpl, env });
  if (r.error) return { ok: false, error: r.error };
  if (r.code !== 0) return { ok: false, error: `gh could not read ${pr.owner}/${pr.repo}#${pr.number}: ${(r.output.split('\n')[0] || `exit ${r.code}`).slice(0, 200)}` };
  try { return { ok: true, ...readPr(r.output) }; } catch { return { ok: false, error: 'gh answered with something that is not JSON' }; }
}
