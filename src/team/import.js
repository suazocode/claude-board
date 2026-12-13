// src/team/import.js
import { all, get, run } from '../db.js';
import { isDescendant } from '../agents.js';
import { getSetting } from '../settings.js';
import { parentsFirst, TeamFileError } from './file.js';

const parseList = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };
const sorted = (l) => [...l].sort();
const READ_ONLY = /^(Read|Glob|Grep|LS|NotebookRead)\b/;
const SHELL = /^Bash\b/;

// Why a permission block is looser than a fresh board's defaults. Plan mode and read-only tools widen nothing.
export function looserReasons(db, p) {
  const out = [];
  if (p.permission_mode === 'acceptEdits') out.push('lets runs write files');
  const tools = p.allowed_tools || [];
  if (tools.some((t) => SHELL.test(t))) out.push('allows shell commands');
  const other = tools.filter((t) => !SHELL.test(t) && !READ_ONLY.test(t));
  if (other.length) out.push(`allows other tools: ${other.slice(0, 5).join(', ')}`);
  const cap = Number(getSetting(db, 'run_budget_usd'));
  if (p.max_budget_usd === 0) out.push('no spend cap');
  else if (p.max_budget_usd != null && cap > 0 && p.max_budget_usd > cap) out.push(`spend cap $${p.max_budget_usd} is above your default of $${cap}`);
  return out;
}

// Effective spend cap in dollars: 0 means none, a blank takes the board default (itself none when blank or 0).
function effectiveCap(db, v) {
  if (v === 0) return Infinity;
  if (v == null) { const c = Number(getSetting(db, 'run_budget_usd')); return c > 0 ? c : Infinity; }
  return v;
}
const RANK = { plan: 0, '': 1, acceptEdits: 2 }; // how much a permission mode lets a run do

// Why importing `a` over the agent it would replace (`cur`, from current()) widens that agent's runs. Allowed tools removed is not looser.
export function looserThanCurrent(db, a, cur) {
  const out = [];
  const p = a.permissions; const c = cur.permissions;
  if (RANK[p.permission_mode] > RANK[c.permission_mode]) out.push(p.permission_mode === 'acceptEdits' ? 'lets runs write files' : 'drops plan mode, so runs can act instead of only planning');
  const have = new Set(c.allowed_tools);
  const added = p.allowed_tools.filter((t) => !have.has(t));
  if (added.some((t) => SHELL.test(t))) out.push('allows shell commands');
  const other = added.filter((t) => !SHELL.test(t) && !READ_ONLY.test(t));
  if (other.length) out.push(`allows other tools: ${other.slice(0, 5).join(', ')}`);
  const fileCap = effectiveCap(db, p.max_budget_usd); const curCap = effectiveCap(db, c.max_budget_usd);
  if (fileCap > curCap) out.push(fileCap === Infinity ? 'no spend cap' : `spend cap $${fileCap} is above this agent's current $${curCap}`);
  if (cur.directs_only && !a.directs_only) out.push('removes the delegate-only restriction (agent gets file/shell tools)');
  return out;
}

function current(db, row) {
  const mgr = row.reports_to != null ? get(db, 'SELECT name FROM agents WHERE id = ?', row.reports_to)?.name || '' : '';
  return { role: row.role, emoji: row.emoji, area: row.area, persona: row.system_prompt, skills: sorted(parseList(row.skills)), default_model: row.default_model,
    reports_to: mgr, directs_only: !!row.directs_only,
    permissions: { permission_mode: row.permission_mode, allowed_tools: sorted(parseList(row.allowed_tools)), max_budget_usd: row.max_budget_usd } };
}

function differences(a, cur) {
  const out = [];
  for (const f of ['role', 'emoji', 'area', 'persona', 'default_model', 'directs_only']) if (a[f] !== cur[f]) out.push(f);
  // A file with no manager says nothing about this agent's manager (Replace keeps it), so only a named manager can differ.
  if (a.reports_to && a.reports_to.toLowerCase() !== cur.reports_to.toLowerCase()) out.push('reports_to');
  if (JSON.stringify(sorted(a.skills)) !== JSON.stringify(cur.skills)) out.push('skills');
  if (JSON.stringify({ ...a.permissions, allowed_tools: sorted(a.permissions.allowed_tools) }) !== JSON.stringify(cur.permissions)) out.push('permissions');
  return out;
}

// The board agent a file agent matches: by name, ignoring letter case (the same rule the file's own duplicate check uses).
const byName = (db, name) => get(db, 'SELECT * FROM agents WHERE name = ? COLLATE NOCASE', name);

// What importing this file would do, without doing it. One entry per agent in file order.
export function previewTeam(db, parsed) {
  const known = new Set(all(db, 'SELECT name FROM skills').map((s) => s.name));
  const counts = { new: 0, same: 0, different: 0 };
  const agents = parsed.agents.map((a) => {
    const row = byName(db, a.name);
    const cur = row ? current(db, row) : null;
    const differs = cur ? differences(a, cur) : [];
    const status = !row ? 'new' : differs.length ? 'different' : 'same';
    counts[status]++;
    // Against a fresh board's defaults (a new agent, or a copy), and for a different agent also against the one Replace would overwrite.
    const looser = looserReasons(db, a.permissions);
    if (status === 'different') for (const r of looserThanCurrent(db, a, cur)) if (!looser.includes(r)) looser.push(r);
    return { ...a, status, differs, current_persona: status === 'different' ? cur.persona : '', missing_skills: a.skills.filter((s) => !known.has(s)), looser };
  });
  return { meta: parsed.meta, problems: parsed.problems, counts, agents };
}

// A free "Name (n)": not on the board (any letter case), not a name anywhere in the file, and not taken earlier in this import.
function freeName(db, name, reserved) {
  for (let n = 2; ; n++) {
    const c = `${name} (${n})`;
    if (!reserved.has(c.toLowerCase()) && !byName(db, c)) return c;
  }
}

const NO_PERMISSIONS = { permission_mode: '', allowed_tools: [], max_budget_usd: null };

// A new agent takes the file's directs_only: true only narrows it, and false is the default, so it never widens anything.
function insertAgent(db, a, managerId, withPermissions) {
  const p = withPermissions ? a.permissions : NO_PERMISSIONS;
  return Number(run(db, `INSERT INTO agents (name, role, area, system_prompt, skills, default_repo, emoji, source, active, default_model, reports_to, allowed_tools, max_budget_usd, permission_mode, directs_only)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, a.name, a.role, a.area, a.persona, JSON.stringify(a.skills), '', a.emoji, 'import', a.active ? 1 : 0, a.default_model, managerId,
  JSON.stringify(p.allowed_tools), p.max_budget_usd, p.permission_mode, a.directs_only ? 1 : 0).lastInsertRowid);
}

// manager: a board id, or undefined (the file names none, or names one that did not arrive: keep the current one).
// directs_only is a permission (it decides whether the agent gets file and shell tools), so Replace changes it only with the permissions tick.
function replaceAgent(db, id, a, manager, withPermissions, summary) {
  const keep = get(db, 'SELECT reports_to FROM agents WHERE id = ?', id).reports_to;
  let reports = manager === undefined ? keep : manager;
  if (manager !== undefined && isDescendant(db, id, manager)) {
    summary.notes.push(`${a.name}: kept its current manager, because the imported one would make a reporting loop`);
    reports = keep;
  }
  run(db, "UPDATE agents SET role = ?, area = ?, system_prompt = ?, skills = ?, emoji = ?, default_model = ?, reports_to = ?, updated_at = datetime('now') WHERE id = ?",
    a.role, a.area, a.persona, JSON.stringify(a.skills), a.emoji, a.default_model, reports, id);
  if (withPermissions) run(db, 'UPDATE agents SET allowed_tools = ?, max_budget_usd = ?, permission_mode = ?, directs_only = ? WHERE id = ?',
    JSON.stringify(a.permissions.allowed_tools), a.permissions.max_budget_usd, a.permissions.permission_mode, a.directs_only ? 1 : 0, id);
}

// Applies the person's choices in one transaction. Statuses are recomputed here from the file, never taken from the browser.
// choices: { "<agent name>": 'add' | 'skip' | 'replace' | 'copy' }. Missing means add for a new agent and skip for a different one.
export function applyTeam(db, parsed, { choices = {}, withPermissions = false } = {}) {
  const status = new Map(previewTeam(db, parsed).agents.map((p) => [p.name, p.status]));
  const summary = { added: [], replaced: [], copied: [], skipped: [], unchanged: [], notes: [...parsed.problems] };
  const idByName = new Map(); // lower-cased file name -> the board agent that file name's reports should now point at
  const reserved = new Set(parsed.agents.map((a) => a.name.toLowerCase())); // names a copy must not take
  db.exec('BEGIN');
  try {
    for (const a of parentsFirst(parsed.agents)) {
      const key = a.name.toLowerCase();
      const existing = byName(db, a.name);
      const st = status.get(a.name);
      let action = String(choices[a.name] || (st === 'new' ? 'add' : 'skip'));
      if (st === 'same') action = 'unchanged';
      else if (st === 'new' && !['add', 'skip'].includes(action)) action = 'add';
      else if (st === 'different' && !['skip', 'replace', 'copy'].includes(action)) action = 'skip';
      const wants = !!a.reports_to;
      const manager = wants ? idByName.get(a.reports_to.toLowerCase()) : undefined; // undefined: the file names no manager, or the manager did not arrive
      if (action === 'add' || action === 'copy') {
        const name = action === 'copy' ? freeName(db, a.name, reserved) : a.name;
        reserved.add(name.toLowerCase());
        idByName.set(key, insertAgent(db, { ...a, name }, manager ?? null, withPermissions));
        (action === 'add' ? summary.added : summary.copied).push(name);
      } else if (action === 'replace') {
        replaceAgent(db, existing.id, a, manager, withPermissions, summary);
        idByName.set(key, existing.id);
        summary.replaced.push(a.name);
      } else {
        if (existing) idByName.set(key, existing.id);
        (action === 'unchanged' ? summary.unchanged : summary.skipped).push(a.name);
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    if (/UNIQUE constraint failed/i.test(String(e?.message))) throw new TeamFileError('two agents would end up with the same name, so nothing was imported');
    throw e;
  }
  return summary;
}
