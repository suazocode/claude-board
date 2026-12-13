// src/team/file.js
// A team file is plain JSON describing agents. Everything in a file from outside is untrusted: parseTeamFile keeps only the fields it
// knows, checks every value against the same rules the runner uses, and reports each thing it dropped in plain words.
import { all } from '../db.js';
import { MODELS } from '../models.js';
import { PERMISSION_MODES, TOOL_PATTERN, MAX_SYSTEM_PROMPT_CHARS } from '../runner/policy.js';

export const FORMAT = 'claude-board-team';
export const VERSION = 1;
export const LIMITS = { bytes: 2000000, agents: 50, name: 80, role: 300, emoji: 16, skills: 60, skill: 120, tools: 60, tool: 200 };
const AREAS = ['work', 'home', 'both'];

export class TeamFileError extends Error {}

const clean = (s, max) => String(s ?? '').replace(/\0/g, '').slice(0, max); // keeps newlines: personas are multi-line
const oneLine = (s, max) => clean(s, max).replace(/[\r\n\t]+/g, ' ').trim();
const list = (v, max, each) => (Array.isArray(v) ? v : []).filter((x) => typeof x === 'string').map((x) => oneLine(x, each)).filter(Boolean).slice(0, max);

// One agent as it appears in a file and after checking. `problems` collects what was dropped or changed.
export function normalizeAgent(raw, problems = []) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TeamFileError('an agent entry is not an object');
  const name = oneLine(raw.name, LIMITS.name);
  if (!name) throw new TeamFileError('an agent has no name');
  const note = (m) => problems.push(`${name}: ${m}`);
  const model = typeof raw.default_model === 'string' ? raw.default_model : '';
  if (model && !MODELS.includes(model)) note(`model "${oneLine(model, 20)}" is not one this board knows; left blank`);
  if (String(raw.persona ?? '').length > MAX_SYSTEM_PROMPT_CHARS) note(`persona cut to ${MAX_SYSTEM_PROMPT_CHARS} characters`);
  const p = raw.permissions && typeof raw.permissions === 'object' && !Array.isArray(raw.permissions) ? raw.permissions : {};
  const mode = typeof p.permission_mode === 'string' ? p.permission_mode : '';
  const modeOk = PERMISSION_MODES.includes(mode);
  if (!modeOk) note(`permission mode "${oneLine(mode, 30)}" not accepted; dropped`);
  if (Array.isArray(p.allowed_tools)) for (const t of p.allowed_tools) if (typeof t !== 'string') note('an allowed tool that is not text was dropped');
  const tools = list(p.allowed_tools, LIMITS.tools, LIMITS.tool).filter((t) => {
    const ok = !t.startsWith('-') && TOOL_PATTERN.test(t);
    if (!ok) note(`allowed tool "${t.slice(0, 60)}" not accepted; dropped`);
    return ok;
  });
  // Only a plain number counts: true, text, lists and objects are all refused (Number() would turn some of them into dollars).
  const hasBudget = p.max_budget_usd !== null && p.max_budget_usd !== undefined;
  const budget = hasBudget ? p.max_budget_usd : null;
  const budgetOk = !hasBudget || (typeof budget === 'number' && Number.isFinite(budget) && budget >= 0);
  if (!budgetOk) note('budget is not a number of dollars; dropped');
  return {
    name,
    role: oneLine(raw.role, LIMITS.role),
    emoji: oneLine(raw.emoji, LIMITS.emoji),
    area: AREAS.includes(raw.area) ? raw.area : 'both',
    persona: clean(raw.persona, MAX_SYSTEM_PROMPT_CHARS),
    skills: list(raw.skills, LIMITS.skills, LIMITS.skill),
    default_model: MODELS.includes(model) ? model : '',
    reports_to: oneLine(raw.reports_to, LIMITS.name),
    directs_only: raw.directs_only === true,
    active: raw.active !== false,
    permissions: { permission_mode: modeOk ? mode : '', allowed_tools: tools, max_budget_usd: hasBudget && budgetOk ? budget : null },
  };
}

// Managers before the agents that report to them. Agents are matched by lower-cased name; a missing manager is ignored.
export function parentsFirst(agents) {
  const byName = new Map(agents.map((a) => [a.name.toLowerCase(), a]));
  const out = []; const done = new Set();
  const visit = (a) => {
    const k = a.name.toLowerCase();
    if (done.has(k)) return;
    done.add(k);
    const p = a.reports_to ? byName.get(a.reports_to.toLowerCase()) : null;
    if (p) visit(p);
    out.push(a);
  };
  agents.forEach(visit);
  return out;
}

// Throws TeamFileError for a file that cannot be used at all; smaller problems come back in `problems`.
export function parseTeamFile(text) {
  if (typeof text === 'string' && text.length > LIMITS.bytes) throw new TeamFileError('the file is larger than 2 MB, which is far more than any team');
  if (typeof text !== 'string' || !text.trim()) throw new TeamFileError('the file is empty');
  let j;
  try { j = JSON.parse(text); } catch { throw new TeamFileError('this is not a team file: it is not valid JSON'); }
  if (!j || typeof j !== 'object' || j.format !== FORMAT) throw new TeamFileError('this is not a Claude Board team file');
  if (!Number.isInteger(j.version) || j.version < 1) throw new TeamFileError('this team file has no usable version number');
  if (j.version > VERSION) throw new TeamFileError(`this team file is version ${j.version}; this app reads up to version ${VERSION}. Update Claude Board and try again`);
  if (!Array.isArray(j.agents) || !j.agents.length) throw new TeamFileError('the file has no agents');
  if (j.agents.length > LIMITS.agents) throw new TeamFileError(`the file has ${j.agents.length} agents; the limit is ${LIMITS.agents}`);
  const problems = [];
  const agents = j.agents.map((a) => normalizeAgent(a, problems));
  const seen = new Set();
  for (const a of agents) {
    const k = a.name.toLowerCase();
    if (seen.has(k)) throw new TeamFileError(`two agents are called "${a.name}"`);
    seen.add(k);
  }
  const byName = new Map(agents.map((a) => [a.name.toLowerCase(), a]));
  for (const a of agents) {
    if (a.reports_to && !byName.has(a.reports_to.toLowerCase())) { problems.push(`${a.name}: reports to "${a.reports_to}", who is not in the file; no reporting line`); a.reports_to = ''; }
  }
  for (const a of agents) {
    const walked = new Set([a.name.toLowerCase()]);
    let cur = a;
    while (cur.reports_to) {
      const next = byName.get(cur.reports_to.toLowerCase());
      const k = next.name.toLowerCase();
      if (k === a.name.toLowerCase()) { problems.push(`${a.name}: reporting line loops; cut`); a.reports_to = ''; break; } // the walk came back to a: a closes the loop
      if (walked.has(k)) break; // a only feeds into a loop that another agent closes; that agent's own walk cuts it
      walked.add(k);
      cur = next;
    }
  }
  return { meta: { exported_at: oneLine(j.exported_at, 40), app_version: oneLine(j.app_version, 20) }, agents, problems };
}

const parseList = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };

// The file for the chosen agent ids. A manager who is not chosen is not written (the link is dropped), and nothing machine-specific is.
export function buildTeamFile(db, ids, { appVersion = '', now = () => new Date() } = {}) {
  const want = new Set((Array.isArray(ids) ? ids : []).map(Number));
  const rows = all(db, 'SELECT * FROM agents ORDER BY id').filter((a) => want.has(a.id));
  if (!rows.length) throw new TeamFileError('no agents selected');
  const nameOf = new Map(rows.map((a) => [a.id, a.name]));
  const agents = rows.map((a) => ({
    name: a.name, role: a.role, emoji: a.emoji, area: a.area, persona: a.system_prompt, skills: parseList(a.skills), default_model: a.default_model,
    reports_to: a.reports_to != null && nameOf.has(a.reports_to) ? nameOf.get(a.reports_to) : '',
    directs_only: !!a.directs_only, active: !!a.active,
    permissions: { permission_mode: a.permission_mode, allowed_tools: parseList(a.allowed_tools), max_budget_usd: a.max_budget_usd },
  }));
  return { format: FORMAT, version: VERSION, exported_at: now().toISOString(), app_version: appVersion, agents: parentsFirst(agents) };
}
