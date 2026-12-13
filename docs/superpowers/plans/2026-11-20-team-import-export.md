# Team files (export, import, restore starter team) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let Chris export chosen agents to one JSON file, let a colleague import it through a safe preview, and use the same preview to restore the built-in starter team.

**Architecture:** A pure module `src/team/file.js` builds and checks the file. `src/team/import.js` compares a parsed file with the board and applies the person's choices in one transaction. `src/team/io.js` saves the file to Downloads and reads the built-in `starter.team.json`. Three routes in `src/api.js` expose it. Two drawers on the Agents page drive it. No schema change.

**Tech Stack:** Node 22 (`node:test`, `node:sqlite`), React 19 + vitest, the existing `makeApi` route style.

Spec: `docs/superpowers/specs/2026-11-20-team-import-export-design.md`. Do this plan **before** `2026-11-20-agent-personas.md`: the persona plan puts its text into the starter file this plan creates.

Conventions for every task: work in a worktree (`git worktree add ../claude-board-wt-team -b feat/team-files`), write the failing test first, run it, then the code. Use `rtk proxy npx vitest run ...` for vitest and `rtk proxy grep` for grep (the rtk hook hides counts). Commit after each task with a conventional message; commits end with the session's Co-Authored-By line.

## File map

| File | Action | Responsibility |
|---|---|---|
| `src/team/file.js` | create | format constants, limits, `normalizeAgent`, `parseTeamFile`, `buildTeamFile`, `parentsFirst`, `TeamFileError` |
| `src/team/import.js` | create | `previewTeam`, `applyTeam`, `looserReasons` |
| `src/team/io.js` | create | `saveTeamFile`, `starterTeamText` |
| `src/team/starter.team.json` | create | the five starter agents in file format |
| `src/seed.js` | modify | `seedOrgChart` reads the starter file; `SEED_ORG` removed |
| `src/api.js` | modify | three `/api/team/*` routes, `team` option on `makeApi` |
| `test/helpers.js` | modify | `downloads` and `reveal` options on `testApp` |
| `web/src/pages/agents/TeamExport.jsx`, `TeamImport.jsx` | create | the two drawers |
| `web/src/pages/Agents.jsx` | modify | three buttons and the drawers |
| tests | create | `test/team-file.test.js`, `team-import.test.js`, `team-starter.test.js`, `team-api.test.js`, `web/src/pages/agents/TeamExport.test.jsx`, `TeamImport.test.jsx` |

---

### Task 1: Build, parse and check a team file

**Files:**
- Create: `src/team/file.js`
- Test: `test/team-file.test.js`

- [ ] **Step 1: Write the failing tests**

```js
// test/team-file.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run } from '../src/db.js';
import { buildTeamFile, parseTeamFile, normalizeAgent, parentsFirst, TeamFileError, FORMAT, VERSION, LIMITS } from '../src/team/file.js';

function db() { return openDb(':memory:'); }
function add(d, name, extra = {}) {
  const cols = { name, role: 'r', system_prompt: '## Mission\nx', skills: '["a"]', emoji: '🛠️', area: 'both', ...extra };
  const k = Object.keys(cols);
  return Number(run(d, `INSERT INTO agents (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...Object.values(cols)).lastInsertRowid);
}
const file = (agents, extra = {}) => JSON.stringify({ format: FORMAT, version: VERSION, agents, ...extra });
const refuses = (text, re) => assert.throws(() => parseTeamFile(text), (e) => e instanceof TeamFileError && re.test(e.message));

test('build writes names, not ids, and leaves machine-specific fields out', () => {
  const d = db();
  const boss = add(d, 'Boss', { default_repo: '/Users/x/repo', source: 'seed', source_ref: 'abc123' });
  const w = add(d, 'Worker', { reports_to: boss, default_model: 'sonnet', permission_mode: 'acceptEdits', allowed_tools: '["Read"]', max_budget_usd: 2 });
  const f = buildTeamFile(d, [boss, w], { appVersion: '1.2.3', now: () => new Date('2026-11-20T10:00:00Z') });
  assert.equal(f.format, FORMAT); assert.equal(f.version, VERSION); assert.equal(f.app_version, '1.2.3'); assert.equal(f.exported_at, '2026-11-20T10:00:00.000Z');
  assert.deepEqual(f.agents.map((a) => a.name), ['Boss', 'Worker']);
  assert.equal(f.agents[1].reports_to, 'Boss');
  assert.deepEqual(f.agents[1].permissions, { permission_mode: 'acceptEdits', allowed_tools: ['Read'], max_budget_usd: 2 });
  const text = JSON.stringify(f);
  for (const bad of ['default_repo', '/Users/x/repo', 'source_ref', 'abc123', '"id"']) assert.ok(!text.includes(bad), bad);
});

test('build drops a reporting line whose manager is not selected, and writes parents first', () => {
  const d = db();
  const boss = add(d, 'Boss');
  const w = add(d, 'Worker', { reports_to: boss });
  const alone = buildTeamFile(d, [w]);
  assert.equal(alone.agents[0].reports_to, '');
  const both = buildTeamFile(d, [w, boss]); // asked child first
  assert.deepEqual(both.agents.map((a) => a.name), ['Boss', 'Worker']);
  assert.throws(() => buildTeamFile(d, []), TeamFileError);
});

test('a built file parses back to the same agents', () => {
  const d = db();
  const boss = add(d, 'Boss', { directs_only: 1, default_model: 'opus' });
  add(d, 'Worker', { reports_to: boss, active: 0 });
  const f = buildTeamFile(d, [1, 2].map((n) => n));
  const p = parseTeamFile(JSON.stringify(f));
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.agents.map((a) => [a.name, a.reports_to, a.directs_only, a.active, a.default_model]),
    [['Boss', '', true, true, 'opus'], ['Worker', 'Boss', false, false, '']]);
});

test('parse refuses what is not a usable team file, in plain words', () => {
  refuses('', /empty/);
  refuses('not json', /not valid JSON/);
  refuses('{"a":1}', /not a Claude Board team file/);
  refuses(file([{ name: 'A' }], { version: 2 }), /version 2.*Update Claude Board/);
  refuses(file([]), /no agents/);
  refuses(file([{ name: 'A' }, { name: 'a' }]), /two agents are called/);
  refuses(file([{ role: 'x' }]), /no name/);
  refuses(file(Array.from({ length: LIMITS.agents + 1 }, (_, i) => ({ name: `A${i}` }))), /limit is 50/);
  refuses(' '.repeat(LIMITS.bytes + 1), /larger than 2 MB/);
  refuses(file(['text']), /not an object/);
});

test('normalize keeps only what it knows and says what it dropped', () => {
  const problems = [];
  const a = normalizeAgent({
    name: '  Eng\u0000ineer ', role: 'R'.repeat(400), emoji: '🛠️', area: 'mars', persona: 'p'.repeat(25000), skills: ['a', 5, 'b'], default_model: 'gpt-9',
    reports_to: 'Boss', directs_only: 'yes', active: false, id: 7, default_repo: '/x', secret: 'z',
    permissions: { permission_mode: 'bypassPermissions', allowed_tools: ['Read', 'Bash(git *)', '-rf', 'bad tool!'], max_budget_usd: -3 },
  }, problems);
  assert.equal(a.name, 'Engineer'); assert.equal(a.role.length, LIMITS.role); assert.equal(a.area, 'both'); assert.equal(a.persona.length, 20000);
  assert.deepEqual(a.skills, ['a', 'b']); assert.equal(a.default_model, ''); assert.equal(a.directs_only, false); assert.equal(a.active, false);
  assert.deepEqual(a.permissions, { permission_mode: '', allowed_tools: ['Read', 'Bash(git *)'], max_budget_usd: null });
  assert.ok(!('id' in a) && !('default_repo' in a) && !('secret' in a));
  const said = problems.join('\n');
  for (const re of [/model "gpt-9"/, /permission mode "bypassPermissions"/, /allowed tool "-rf"/, /allowed tool "bad tool!"/, /budget/, /persona cut/]) assert.match(said, re);
});

test('a reporting line to nobody in the file is dropped, and a loop is cut', () => {
  const p = parseTeamFile(file([{ name: 'A', reports_to: 'Ghost' }, { name: 'B', reports_to: 'C' }, { name: 'C', reports_to: 'B' }]));
  assert.equal(p.agents[0].reports_to, '');
  assert.equal(p.agents.filter((a) => a.reports_to).length, 1); // exactly one link of the B/C loop survives
  assert.match(p.problems.join('\n'), /Ghost.*not in the file/);
  assert.match(p.problems.join('\n'), /loops/);
});

test('parentsFirst orders a manager before its reports whatever the input order', () => {
  const l = parentsFirst([{ name: 'C', reports_to: 'B' }, { name: 'B', reports_to: 'A' }, { name: 'A', reports_to: '' }]);
  assert.deepEqual(l.map((a) => a.name), ['A', 'B', 'C']);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/team-file.test.js`
Expected: FAIL, `Cannot find module '../src/team/file.js'`.

- [ ] **Step 3: Write the module**

```js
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
  const tools = list(p.allowed_tools, LIMITS.tools, LIMITS.tool).filter((t) => {
    const ok = !t.startsWith('-') && TOOL_PATTERN.test(t);
    if (!ok) note(`allowed tool "${t.slice(0, 60)}" not accepted; dropped`);
    return ok;
  });
  const hasBudget = p.max_budget_usd !== null && p.max_budget_usd !== undefined && p.max_budget_usd !== '';
  const budget = hasBudget ? Number(p.max_budget_usd) : null;
  const budgetOk = !hasBudget || (Number.isFinite(budget) && budget >= 0);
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
  if (typeof text !== 'string' || !text.trim()) throw new TeamFileError('the file is empty');
  if (text.length > LIMITS.bytes) throw new TeamFileError('the file is larger than 2 MB, which is far more than any team');
  let j;
  try { j = JSON.parse(text); } catch { throw new TeamFileError('this is not a team file: it is not valid JSON'); }
  if (!j || typeof j !== 'object' || j.format !== FORMAT) throw new TeamFileError('this is not a Claude Board team file');
  if (!Number.isInteger(j.version) || j.version > VERSION) throw new TeamFileError(`this team file is version ${j.version}; this app reads up to version ${VERSION}. Update Claude Board and try again`);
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
      if (walked.has(next.name.toLowerCase())) { problems.push(`${a.name}: reporting line loops; cut`); a.reports_to = ''; break; }
      walked.add(next.name.toLowerCase());
      cur = next;
    }
  }
  return { meta: { exported_at: oneLine(j.exported_at, 40), app_version: oneLine(j.app_version, 20) }, agents, problems };
}

const parseList = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };

// The file for the chosen agent ids. A manager who is not chosen is not written (the link is dropped), and nothing machine-specific is.
export function buildTeamFile(db, ids, { appVersion = '', now = () => new Date() } = {}) {
  const want = new Set((ids || []).map(Number));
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
```

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/team-file.test.js`
Expected: PASS, 7 tests. If the "loop is cut" assertion fails, print `p.agents` and check which link was cut: exactly one of B and C must keep its `reports_to`.

- [ ] **Step 5: Commit**

```bash
git add src/team/file.js test/team-file.test.js
git commit -m "feat(team): team file format, checks and export builder"
```

---

### Task 2: Preview and apply an import

**Files:**
- Create: `src/team/import.js`
- Test: `test/team-import.test.js`

- [ ] **Step 1: Write the failing tests**

```js
// test/team-import.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { parseTeamFile, FORMAT, VERSION } from '../src/team/file.js';
import { previewTeam, applyTeam, looserReasons } from '../src/team/import.js';

const db = () => openDb(':memory:');
const add = (d, name, extra = {}) => {
  const cols = { name, role: 'r', system_prompt: 'old', skills: '[]', emoji: '', area: 'both', ...extra };
  const k = Object.keys(cols);
  return Number(run(d, `INSERT INTO agents (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...Object.values(cols)).lastInsertRowid);
};
const ag = (name, extra = {}) => ({ name, role: 'r', emoji: '', area: 'both', persona: 'old', skills: [], default_model: '', reports_to: '', directs_only: false, active: true,
  permissions: { permission_mode: '', allowed_tools: [], max_budget_usd: null }, ...extra });
const parse = (agents) => parseTeamFile(JSON.stringify({ format: FORMAT, version: VERSION, agents }));
const row = (d, name) => get(d, 'SELECT * FROM agents WHERE name = ?', name);

test('preview labels each agent new, same or different and says what differs', () => {
  const d = db();
  add(d, 'Same');
  add(d, 'Diff', { system_prompt: 'mine', skills: '["x"]' });
  const p = previewTeam(d, parse([ag('Same'), ag('Diff', { persona: 'theirs', skills: ['y'] }), ag('Fresh')]));
  assert.deepEqual(p.agents.map((a) => [a.name, a.status]), [['Same', 'same'], ['Diff', 'different'], ['Fresh', 'new']]);
  assert.deepEqual(p.agents[1].differs.sort(), ['persona', 'skills']);
  assert.equal(p.agents[1].current_persona, 'mine');
  assert.deepEqual(p.counts, { new: 1, same: 1, different: 1 });
});

test('preview flags skills this board does not have', () => {
  const d = db();
  run(d, "INSERT INTO skills (name, description, source) VALUES ('have', '', 'manual')");
  const p = previewTeam(d, parse([ag('A', { skills: ['have', 'lack'] })]));
  assert.deepEqual(p.agents[0].missing_skills, ['lack']);
});

test('looserReasons names what widens a run, and stays quiet for plan mode and read-only tools', () => {
  const d = db();
  assert.deepEqual(looserReasons(d, { permission_mode: 'plan', allowed_tools: ['Read', 'Grep'], max_budget_usd: null }), []);
  const r = looserReasons(d, { permission_mode: 'acceptEdits', allowed_tools: ['Bash(git *)', 'Edit', 'WebFetch'], max_budget_usd: 0 });
  assert.ok(r.includes('lets runs write files'));
  assert.ok(r.includes('allows shell commands'));
  assert.ok(r.some((x) => /allows other tools: Edit, WebFetch/.test(x)));
  assert.ok(r.includes('no spend cap'));
  assert.ok(looserReasons(d, { permission_mode: '', allowed_tools: [], max_budget_usd: 50 }).some((x) => /above your default of \$2/.test(x)));
});

test('add: new agents arrive with default permissions and reports resolved by name', () => {
  const d = db();
  const p = parse([ag('Boss'), ag('Worker', { reports_to: 'Boss', permissions: { permission_mode: 'acceptEdits', allowed_tools: ['Edit'], max_budget_usd: 9 } })]);
  const s = applyTeam(d, p, {});
  assert.deepEqual(s.added, ['Boss', 'Worker']);
  const w = row(d, 'Worker');
  assert.equal(w.reports_to, row(d, 'Boss').id);
  assert.equal(w.source, 'import'); assert.equal(w.default_repo, '');
  assert.equal(w.permission_mode, ''); assert.equal(w.allowed_tools, '[]'); assert.equal(w.max_budget_usd, null);
});

test('add with permissions ticked keeps the file permissions', () => {
  const d = db();
  applyTeam(d, parse([ag('W', { permissions: { permission_mode: 'acceptEdits', allowed_tools: ['Edit'], max_budget_usd: 9 } })]), { withPermissions: true });
  const w = row(d, 'W');
  assert.equal(w.permission_mode, 'acceptEdits'); assert.equal(w.allowed_tools, '["Edit"]'); assert.equal(w.max_budget_usd, 9);
});

test('a different agent with no choice is skipped; replace updates in place; same is untouched', () => {
  const d = db();
  const id = add(d, 'Diff', { default_repo: '/mine', active: 0, permission_mode: 'plan' });
  add(d, 'Same');
  const p = parse([ag('Diff', { persona: 'theirs', role: 'new role' }), ag('Same')]);
  let s = applyTeam(d, p, {});
  assert.deepEqual(s.skipped, ['Diff']); assert.deepEqual(s.unchanged, ['Same']);
  assert.equal(row(d, 'Diff').system_prompt, 'old');
  s = applyTeam(d, p, { choices: { Diff: 'replace' } });
  const r = row(d, 'Diff');
  assert.equal(r.id, id); assert.equal(r.system_prompt, 'theirs'); assert.equal(r.role, 'new role');
  assert.equal(r.default_repo, '/mine'); assert.equal(r.active, 0); assert.equal(r.permission_mode, 'plan'); // permissions not ticked: kept
});

test('replace with permissions ticked takes the file permissions', () => {
  const d = db();
  add(d, 'A', { permission_mode: 'plan' });
  applyTeam(d, parse([ag('A', { persona: 'p2', permissions: { permission_mode: 'acceptEdits', allowed_tools: ['Edit'], max_budget_usd: 1 } })]), { choices: { A: 'replace' }, withPermissions: true });
  assert.equal(row(d, 'A').permission_mode, 'acceptEdits');
});

test('keep both adds a numbered copy and the imported reports point at the copy', () => {
  const d = db();
  add(d, 'Boss', { system_prompt: 'mine' });
  const s = applyTeam(d, parse([ag('Boss', { persona: 'theirs' }), ag('Worker', { reports_to: 'Boss' })]), { choices: { Boss: 'copy' } });
  assert.deepEqual(s.copied, ['Boss (2)']);
  assert.equal(row(d, 'Boss').system_prompt, 'mine');
  assert.equal(row(d, 'Worker').reports_to, row(d, 'Boss (2)').id);
  const again = applyTeam(d, parse([ag('Boss', { persona: 'theirs' })]), { choices: { Boss: 'copy' } });
  assert.deepEqual(again.copied, ['Boss (3)']);
});

test('skipping a manager that exists points imported reports at the existing agent', () => {
  const d = db();
  add(d, 'Boss', { system_prompt: 'mine' });
  applyTeam(d, parse([ag('Boss', { persona: 'theirs' }), ag('Worker', { reports_to: 'Boss' })]), {});
  assert.equal(row(d, 'Worker').reports_to, row(d, 'Boss').id);
});

test('replace refuses a manager that would make a loop and says so', () => {
  const d = db();
  const boss = add(d, 'Boss');
  add(d, 'Worker', { reports_to: boss, system_prompt: 'mine' });
  // the file says Boss now reports to Worker, which would loop with the board's Worker -> Boss
  const s = applyTeam(d, parse([ag('Worker', { persona: 'theirs' }), ag('Boss', { persona: 'b2', reports_to: 'Worker' })]), { choices: { Worker: 'replace', Boss: 'replace' } });
  assert.equal(row(d, 'Boss').reports_to, null);
  assert.match(s.notes.join('\n'), /loop/);
});

test('a skipped new agent is not created and its reports have no manager', () => {
  const d = db();
  applyTeam(d, parse([ag('Boss'), ag('Worker', { reports_to: 'Boss' })]), { choices: { Boss: 'skip' } });
  assert.equal(row(d, 'Boss'), undefined);
  assert.equal(row(d, 'Worker').reports_to, null);
});

test('import is all or nothing', () => {
  const d = db();
  const p = parse([ag('A')]);
  p.agents.push({ ...p.agents[0] }); // a hand-built duplicate that parse would refuse: the second insert hits the UNIQUE name
  assert.throws(() => applyTeam(d, p, {}));
  assert.equal(all(d, "SELECT * FROM agents WHERE name = 'A'").length, 0);
});

test('the answer carries the parse notes', () => {
  const d = db();
  const p = parse([ag('A', { permissions: { permission_mode: 'bypassPermissions', allowed_tools: [], max_budget_usd: null } })]);
  assert.match(applyTeam(d, p, {}).notes.join('\n'), /bypassPermissions/);
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/team-import.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Write the module**

```js
// src/team/import.js
import { all, get, run } from '../db.js';
import { isDescendant } from '../agents.js';
import { getSetting } from '../settings.js';
import { parentsFirst } from './file.js';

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

function current(db, row) {
  const mgr = row.reports_to != null ? get(db, 'SELECT name FROM agents WHERE id = ?', row.reports_to)?.name || '' : '';
  return { role: row.role, emoji: row.emoji, area: row.area, persona: row.system_prompt, skills: sorted(parseList(row.skills)), default_model: row.default_model,
    reports_to: mgr, directs_only: !!row.directs_only,
    permissions: { permission_mode: row.permission_mode, allowed_tools: sorted(parseList(row.allowed_tools)), max_budget_usd: row.max_budget_usd } };
}

function differences(a, cur) {
  const out = [];
  for (const f of ['role', 'emoji', 'area', 'persona', 'default_model', 'reports_to', 'directs_only']) if (a[f] !== cur[f]) out.push(f);
  if (JSON.stringify(sorted(a.skills)) !== JSON.stringify(cur.skills)) out.push('skills');
  if (JSON.stringify({ ...a.permissions, allowed_tools: sorted(a.permissions.allowed_tools) }) !== JSON.stringify(cur.permissions)) out.push('permissions');
  return out;
}

// What importing this file would do, without doing it. One entry per agent in file order.
export function previewTeam(db, parsed) {
  const known = new Set(all(db, 'SELECT name FROM skills').map((s) => s.name));
  const counts = { new: 0, same: 0, different: 0 };
  const agents = parsed.agents.map((a) => {
    const row = get(db, 'SELECT * FROM agents WHERE name = ?', a.name);
    const cur = row ? current(db, row) : null;
    const differs = cur ? differences(a, cur) : [];
    const status = !row ? 'new' : differs.length ? 'different' : 'same';
    counts[status]++;
    return { ...a, status, differs, current_persona: status === 'different' ? cur.persona : '', missing_skills: a.skills.filter((s) => !known.has(s)), looser: looserReasons(db, a.permissions) };
  });
  return { meta: parsed.meta, problems: parsed.problems, counts, agents };
}

function freeName(db, name) {
  for (let n = 2; ; n++) { const c = `${name} (${n})`; if (!get(db, 'SELECT 1 FROM agents WHERE name = ?', c)) return c; }
}

const NO_PERMISSIONS = { permission_mode: '', allowed_tools: [], max_budget_usd: null };

function insertAgent(db, a, managerId, withPermissions) {
  const p = withPermissions ? a.permissions : NO_PERMISSIONS;
  return Number(run(db, `INSERT INTO agents (name, role, area, system_prompt, skills, default_repo, emoji, source, active, default_model, reports_to, allowed_tools, max_budget_usd, permission_mode, directs_only)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, a.name, a.role, a.area, a.persona, JSON.stringify(a.skills), '', a.emoji, 'import', a.active ? 1 : 0, a.default_model, managerId,
  JSON.stringify(p.allowed_tools), p.max_budget_usd, p.permission_mode, a.directs_only ? 1 : 0).lastInsertRowid);
}

// manager: a board id, null (no manager) or undefined (the file names one that did not arrive: keep the current one).
function replaceAgent(db, id, a, manager, withPermissions, summary) {
  let reports = manager === undefined ? get(db, 'SELECT reports_to FROM agents WHERE id = ?', id).reports_to : manager;
  if (manager != null && isDescendant(db, id, manager)) {
    summary.notes.push(`${a.name}: kept its current manager, because the imported one would make a reporting loop`);
    reports = get(db, 'SELECT reports_to FROM agents WHERE id = ?', id).reports_to;
  }
  run(db, "UPDATE agents SET role = ?, area = ?, system_prompt = ?, skills = ?, emoji = ?, default_model = ?, reports_to = ?, directs_only = ?, updated_at = datetime('now') WHERE id = ?",
    a.role, a.area, a.persona, JSON.stringify(a.skills), a.emoji, a.default_model, reports, a.directs_only ? 1 : 0, id);
  if (withPermissions) run(db, 'UPDATE agents SET allowed_tools = ?, max_budget_usd = ?, permission_mode = ? WHERE id = ?', JSON.stringify(a.permissions.allowed_tools), a.permissions.max_budget_usd, a.permissions.permission_mode, id);
}

// Applies the person's choices in one transaction. Statuses are recomputed here from the file, never taken from the browser.
// choices: { "<agent name>": 'add' | 'skip' | 'replace' | 'copy' }. Missing means add for a new agent and skip for a different one.
export function applyTeam(db, parsed, { choices = {}, withPermissions = false } = {}) {
  const status = new Map(previewTeam(db, parsed).agents.map((p) => [p.name, p.status]));
  const summary = { added: [], replaced: [], copied: [], skipped: [], unchanged: [], notes: [...parsed.problems] };
  const idByName = new Map(); // lower-cased file name -> the board agent that file name's reports should now point at
  db.exec('BEGIN');
  try {
    for (const a of parentsFirst(parsed.agents)) {
      const key = a.name.toLowerCase();
      const existing = get(db, 'SELECT id FROM agents WHERE name = ?', a.name);
      const st = status.get(a.name);
      let action = String(choices[a.name] || (st === 'new' ? 'add' : 'skip'));
      if (st === 'same') action = 'unchanged';
      else if (st === 'new' && !['add', 'skip'].includes(action)) action = 'add';
      else if (st === 'different' && !['skip', 'replace', 'copy'].includes(action)) action = 'skip';
      const wants = !!a.reports_to;
      const manager = wants ? idByName.get(a.reports_to.toLowerCase()) : null; // undefined when the manager did not arrive
      if (action === 'add' || action === 'copy') {
        const name = action === 'copy' ? freeName(db, a.name) : a.name;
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
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return summary;
}
```

- [ ] **Step 4: Run to confirm it passes**

Run: `node --no-warnings --test test/team-import.test.js`
Expected: PASS, 12 tests. If "replace refuses a manager that would make a loop" fails, check the order: `Worker` is replaced first (manager `Boss` not yet mapped: `idByName` has no Boss, so `manager` is `undefined` and Worker keeps its manager), then `Boss` is replaced with manager = Worker's id, and `isDescendant(db, Boss.id, Worker.id)` is true because Worker reports to Boss, so the note is written and Boss stays at the top (null).

- [ ] **Step 5: Commit**

```bash
git add src/team/import.js test/team-import.test.js
git commit -m "feat(team): import preview and apply with per-agent choices"
```

---

### Task 3: Save to Downloads, and the starter team as a file

**Files:**
- Create: `src/team/io.js`, `src/team/starter.team.json`
- Modify: `src/seed.js` (`seedOrgChart`, remove `SEED_ORG`)
- Test: `test/team-starter.test.js`

- [ ] **Step 1: Write the failing tests**

```js
// test/team-starter.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, all } from '../src/db.js';
import { seedOrgChart } from '../src/seed.js';
import { parseTeamFile, FORMAT } from '../src/team/file.js';
import { saveTeamFile, starterTeamText } from '../src/team/io.js';

test('the starter file parses cleanly and holds the five starter agents', () => {
  const p = parseTeamFile(starterTeamText());
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.agents.map((a) => a.name).sort(), ['Architect', 'Engineer', 'QA', 'Reviewer', 'Task Orchestrator']);
  assert.ok(p.agents.every((a) => a.persona.length > 50));
});

test('seedOrgChart builds the same org chart from the file: models, reporting lines, directs-only', () => {
  const d = openDb(':memory:');
  assert.equal(seedOrgChart(d), 5);
  const rows = Object.fromEntries(all(d, 'SELECT a.name, a.default_model m, a.directs_only dir, a.source, p.name boss FROM agents a LEFT JOIN agents p ON p.id = a.reports_to').map((r) => [r.name, r]));
  assert.equal(rows['Task Orchestrator'].boss, null); assert.equal(rows['Task Orchestrator'].dir, 1); assert.equal(rows['Task Orchestrator'].m, 'opus');
  for (const n of ['Architect', 'Engineer', 'QA', 'Reviewer']) { assert.equal(rows[n].boss, 'Task Orchestrator'); assert.equal(rows[n].dir, 0); assert.equal(rows[n].source, 'seed'); }
  assert.deepEqual([rows.Architect.m, rows.Engineer.m, rows.QA.m, rows.Reviewer.m], ['opus', 'sonnet', 'sonnet', 'opus']);
  assert.equal(seedOrgChart(d), 0); // seeded once
});

test('saveTeamFile writes a dated file, never overwrites, and reveals it', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  const shown = [];
  const file = { format: FORMAT, version: 1, agents: [{ name: 'A' }] };
  const now = () => new Date('2026-11-20T09:00:00Z');
  const a = saveTeamFile(file, { dir, reveal: (p) => shown.push(p), now });
  const b = saveTeamFile(file, { dir, reveal: () => {}, now });
  assert.equal(a.file_name, 'claude-board-team-2026-11-20.json');
  assert.equal(b.file_name, 'claude-board-team-2026-11-20 (2).json');
  assert.equal(a.count, 1); assert.deepEqual(shown, [a.path]);
  assert.deepEqual(JSON.parse(fs.readFileSync(a.path, 'utf8')), file);
});

test('a reveal that throws does not fail the save', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'team-'));
  assert.doesNotThrow(() => saveTeamFile({ format: FORMAT, version: 1, agents: [{ name: 'A' }] }, { dir, reveal: () => { throw new Error('no finder'); } }));
});
```

- [ ] **Step 2: Run to confirm it fails**

Run: `node --no-warnings --test test/team-starter.test.js`
Expected: FAIL, module not found.

- [ ] **Step 3: Create `src/team/io.js`**

```js
// src/team/io.js
import fs from 'node:fs';
import path from 'node:path';

export function starterTeamText() { return fs.readFileSync(new URL('./starter.team.json', import.meta.url), 'utf8'); }

// Writes the file to `dir` as claude-board-team-YYYY-MM-DD.json (a number is added if that exists). 'wx' means it never overwrites.
export function saveTeamFile(file, { dir, reveal = () => {}, now = () => new Date() }) {
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now().toISOString().slice(0, 10);
  let dest;
  for (let n = 1; ; n++) {
    dest = path.join(dir, `claude-board-team-${stamp}${n > 1 ? ` (${n})` : ''}.json`);
    try { fs.writeFileSync(dest, `${JSON.stringify(file, null, 2)}\n`, { flag: 'wx' }); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  try { reveal(dest); } catch { /* showing it in Finder is a courtesy */ }
  return { path: dest, file_name: path.basename(dest), count: file.agents.length };
}
```

- [ ] **Step 4: Create `src/team/starter.team.json`** with the five agents exactly as `SEED_ORG` in `src/seed.js` has them today (same persona text; the personas plan replaces it later). Fields per agent: `name`, `role`, `emoji`, `area: "both"`, `persona` (from `system_prompt`), `skills`, `default_model`, `reports_to` (the manager's name or `""`), `directs_only`, `active: true`, `permissions: { "permission_mode": "", "allowed_tools": [], "max_budget_usd": null }`. Top level: `"format": "claude-board-team"`, `"version": 1`, `"exported_at": ""`, `"app_version": ""`. Order: Task Orchestrator, Architect, Engineer, QA, Reviewer. Copy each persona string by script so no character changes:

```bash
node --input-type=module -e "
import fs from 'node:fs';
const src = fs.readFileSync('src/seed.js','utf8');
const block = src.slice(src.indexOf('const SEED_ORG = ['), src.indexOf('export function seedOrgChart'));
const SEED_ORG = eval(block.replace('const SEED_ORG =','(').replace(/;\s*$/,')').replace(/\/\/[^\n]*/g,''));
const agents = SEED_ORG.map((a) => ({ name: a.name, role: a.role, emoji: a.emoji, area: 'both', persona: a.system_prompt, skills: a.skills || [], default_model: a.default_model, reports_to: a.reports_to || '', directs_only: !!a.directs_only, active: true, permissions: { permission_mode: '', allowed_tools: [], max_budget_usd: null } }));
fs.writeFileSync('src/team/starter.team.json', JSON.stringify({ format: 'claude-board-team', version: 1, exported_at: '', app_version: '', agents }, null, 2) + '\n');
console.log(agents.length);
"
```
Expected output: `5`. Open the file and check the Orchestrator's `directs_only` is `true` and its `reports_to` is `""`.

- [ ] **Step 5: Change `seedOrgChart` in `src/seed.js`** and delete the `SEED_ORG` array and its comment (keep the "Parents before children" note, now in `parentsFirst`):

```js
import { parseTeamFile, parentsFirst } from './team/file.js';
import { starterTeamText } from './team/io.js';

// The starter org chart comes from src/team/starter.team.json (the same format a team export uses). Seeded once, gated by a settings marker,
// so renaming or deleting these is never undone.
export function seedOrgChart(db) {
  if (get(db, "SELECT 1 FROM settings WHERE key = 'org_chart_seeded'")) return 0;
  let n = 0;
  for (const a of parentsFirst(parseTeamFile(starterTeamText()).agents)) {
    if (get(db, 'SELECT id FROM agents WHERE name = ?', a.name)) continue;
    const parent = a.reports_to ? get(db, 'SELECT id FROM agents WHERE name = ?', a.reports_to) : null;
    run(db, 'INSERT INTO agents (name, role, area, system_prompt, skills, default_repo, emoji, source, default_model, reports_to, directs_only) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      a.name, a.role, a.area, a.persona, JSON.stringify(a.skills), '', a.emoji, 'seed', a.default_model, parent?.id ?? null, a.directs_only ? 1 : 0);
    n++;
  }
  run(db, "INSERT OR REPLACE INTO settings (key, value) VALUES ('org_chart_seeded', '1')");
  return n;
}
```

- [ ] **Step 6: Run the new tests and the existing seed and API tests**

Run: `node --no-warnings --test test/team-starter.test.js test/agents.test.js test/api.test.js`
Expected: PASS. Run `rtk proxy grep -rn "SEED_ORG" src test` and expect no matches.

- [ ] **Step 7: Confirm packaging includes the JSON**

Run: `rtk proxy grep -n '"src/\*\*"' package.json`
Expected: one match. `src/**` includes `starter.team.json`; the packaged-app check in Task 6 confirms it on disk.

- [ ] **Step 8: Commit**

```bash
git add src/team/io.js src/team/starter.team.json src/seed.js test/team-starter.test.js
git commit -m "feat(team): starter team as a file; save to Downloads"
```

---

### Task 4: Routes

**Files:**
- Modify: `src/api.js` (three routes, `team` option), `test/helpers.js`
- Test: `test/team-api.test.js`

- [ ] **Step 1: Read `makeApi`'s signature**

Run: `rtk proxy grep -n "export function makeApi" src/api.js`. Open that line: it destructures `{ db, cfg, runner, ... share, ... }`. Add `team` to the destructure. After the destructure add:

```js
// Where an export is saved and how it is shown. Defaults to the Share button's Downloads folder and Finder reveal.
const teamIo = { downloads: team?.downloads ?? share?.downloads ?? path.join(os.homedir(), 'Downloads'), reveal: team?.reveal ?? share?.reveal ?? (() => {}) };
```
(`path` and `os` may need importing at the top of the file; check first.)

- [ ] **Step 2: Extend `testApp` in `test/helpers.js`**: add `downloads = null` to its options, pass `team: { downloads: downloads || path.join(cfg.tmp, 'downloads'), reveal: () => {} }` to `makeApi`, and return `downloads: path.join(cfg.tmp, 'downloads')` if none was given.

- [ ] **Step 3: Write the failing tests**

```js
// test/team-api.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { testApp } from './helpers.js';
import { seedOrgChart } from '../src/seed.js';
import { get } from '../src/db.js';

const refusal = (p, status, re) => assert.rejects(p, (e) => e.status === status && re.test(e.message));
const dir = (d) => path.join(d.cfg.tmp, 'downloads');

test('export writes the chosen agents to Downloads and answers with the path', async () => {
  const t = testApp();
  const ids = (await t.api('GET', '/api/agents', {}, {})).slice(0, 2).map((a) => a.id);
  const r = await t.api('POST', '/api/team/export', {}, { ids });
  assert.equal(r.count, 2); assert.ok(fs.existsSync(r.path)); assert.ok(r.path.startsWith(dir(t)));
  const f = JSON.parse(fs.readFileSync(r.path, 'utf8'));
  assert.equal(f.format, 'claude-board-team'); assert.equal(f.agents.length, 2);
});

test('export refuses an empty selection with a plain 400', async () => {
  const t = testApp();
  await refusal(t.api('POST', '/api/team/export', {}, { ids: [] }), 400, /no agents selected/);
  await refusal(t.api('POST', '/api/team/export', {}, {}), 400, /no agents selected/);
});

test('preview of a pasted file labels agents; a bad file is a 400 with the reason', async () => {
  const t = testApp();
  const ids = (await t.api('GET', '/api/agents', {}, {})).map((a) => a.id);
  const { path: p } = await t.api('POST', '/api/team/export', {}, { ids });
  const text = fs.readFileSync(p, 'utf8');
  const pre = await t.api('POST', '/api/team/preview', {}, { text });
  assert.equal(pre.counts.same, ids.length);
  await refusal(t.api('POST', '/api/team/preview', {}, { text: 'nope' }), 400, /not valid JSON/);
  await refusal(t.api('POST', '/api/team/preview', {}, {}), 400, /empty/);
});

test('import adds into a fresh board and applies the choices it is sent', async () => {
  const a = testApp();
  const ids = (await a.api('GET', '/api/agents', {}, {})).map((x) => x.id);
  const text = fs.readFileSync((await a.api('POST', '/api/team/export', {}, { ids })).path, 'utf8');
  const b = testApp();
  run0(b.db);
  // b already has the same 8 seed agents (same), so nothing is added; change one on b to make it different
  b.db.prepare("UPDATE agents SET system_prompt = 'edited' WHERE name = 'Home Admin'").run();
  const r = await b.api('POST', '/api/team/import', {}, { text, choices: { 'Home Admin': 'replace' } });
  assert.deepEqual(r.replaced, ['Home Admin']);
  assert.notEqual(get(b.db, "SELECT system_prompt p FROM agents WHERE name = 'Home Admin'").p, 'edited');
});
function run0() {}

test('starter: true previews and imports the built-in team, adding what is missing', async () => {
  const t = testApp();
  const pre = await t.api('POST', '/api/team/preview', {}, { starter: true });
  assert.equal(pre.counts.new, 5);
  const r = await t.api('POST', '/api/team/import', {}, { starter: true });
  assert.equal(r.added.length, 5);
  assert.equal(get(t.db, "SELECT p.name n FROM agents a JOIN agents p ON p.id = a.reports_to WHERE a.name = 'Engineer'").n, 'Task Orchestrator');
  const again = await t.api('POST', '/api/team/preview', {}, { starter: true });
  assert.equal(again.counts.same, 5);
});

test('the permissions tick decides whether file permissions arrive', async () => {
  const t = testApp();
  const text = JSON.stringify({ format: 'claude-board-team', version: 1, agents: [{ name: 'P1', permissions: { permission_mode: 'acceptEdits', allowed_tools: ['Edit'], max_budget_usd: 3 } }, { name: 'P2', permissions: { permission_mode: 'acceptEdits', allowed_tools: ['Edit'], max_budget_usd: 3 } }] });
  await t.api('POST', '/api/team/import', {}, { text: text.replace('P2', 'P2x'), with_permissions: false });
  await t.api('POST', '/api/team/import', {}, { text: text.replace('P1', 'P1y'), with_permissions: true });
  assert.equal(get(t.db, "SELECT permission_mode m FROM agents WHERE name = 'P1'").m, '');
  assert.equal(get(t.db, "SELECT permission_mode m FROM agents WHERE name = 'P1y'").m, 'acceptEdits');
});
```
(Remove the empty `run0` helper and its call when writing the file; they are left out of the final version. The point of that test is: export from one board, import into another, apply a choice.)

- [ ] **Step 4: Run to confirm it fails**

Run: `node --no-warnings --test test/team-api.test.js`
Expected: FAIL, `no route POST /api/team/export`.

- [ ] **Step 5: Add the routes** next to the other `/api/agents` routes in `src/api.js`, with these imports at the top:

```js
import { buildTeamFile, parseTeamFile, TeamFileError } from './team/file.js';
import { previewTeam, applyTeam } from './team/import.js';
import { saveTeamFile, starterTeamText } from './team/io.js';
```
```js
  // Team files: export chosen agents, preview and import a file, or the built-in starter team ({ starter: true }).
  // TeamFileError is a plain 400; the file text is parsed again on import, so nothing the browser says about the preview is trusted.
  const teamCall = (fn) => { try { return fn(); } catch (e) { if (e instanceof TeamFileError) throw new HttpError(400, e.message); throw e; } };
  const teamText = (body) => (body.starter === true ? starterTeamText() : String(body.text ?? ''));
  on('POST', '/api/team/export', ({ body }) => teamCall(() => saveTeamFile(buildTeamFile(db, body.ids, { appVersion: cfg.version || '' }), teamIo)));
  on('POST', '/api/team/preview', ({ body }) => teamCall(() => previewTeam(db, parseTeamFile(teamText(body)))));
  on('POST', '/api/team/import', ({ body }) => teamCall(() => applyTeam(db, parseTeamFile(teamText(body)), { choices: body.choices && typeof body.choices === 'object' ? body.choices : {}, withPermissions: body.with_permissions === true })));
```

- [ ] **Step 6: Run to confirm it passes**

Run: `node --no-warnings --test test/team-api.test.js` then the whole Node suite: `npm run test 2>&1 | tail -5` is slow; use `node --no-warnings --test "test/*.test.js"`.
Expected: all PASS.

- [ ] **Step 7: Commit**

```bash
git add src/api.js test/helpers.js test/team-api.test.js
git commit -m "feat(team): export, preview and import routes"
```

---

### Task 5: The Agents page: export drawer, import drawer, restore

**Files:**
- Create: `web/src/pages/agents/TeamExport.jsx`, `web/src/pages/agents/TeamImport.jsx`
- Modify: `web/src/pages/Agents.jsx`
- Test: `web/src/pages/agents/TeamExport.test.jsx`, `TeamImport.test.jsx`, additions to `Agents.test.jsx`

- [ ] **Step 1: Write the failing tests**

```jsx
// web/src/pages/agents/TeamExport.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TeamExport from './TeamExport.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const AGENTS = [
  { id: 1, name: 'Boss', emoji: '🎩', role: 'Directs', active: true },
  { id: 2, name: 'Worker', emoji: '', role: 'Builds', active: true },
  { id: 3, name: 'Old', emoji: '', role: '', active: false },
];
afterEach(() => vi.unstubAllGlobals());

test('active agents start ticked; Export sends the ticked ids and shows the saved path', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok({ path: '/Users/x/Downloads/claude-board-team-2026-11-20.json', file_name: 'claude-board-team-2026-11-20.json', count: 1 }); }));
  render(<ToastProvider><TeamExport agents={AGENTS} onClose={() => {}} /></ToastProvider>);
  expect(screen.getByLabelText('Boss').checked).toBe(true);
  expect(screen.getByLabelText('Old').checked).toBe(false);
  fireEvent.click(screen.getByLabelText('Worker')); // untick
  fireEvent.click(screen.getByRole('button', { name: /Export 1 agent$/ }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Downloads\/claude-board-team/));
  const [url, init] = calls[0];
  expect(url).toBe('/api/team/export');
  expect(JSON.parse(init.body)).toEqual({ ids: [1] });
});

test('Export is disabled when nothing is ticked', () => {
  vi.stubGlobal('fetch', vi.fn());
  render(<ToastProvider><TeamExport agents={AGENTS} onClose={() => {}} /></ToastProvider>);
  fireEvent.click(screen.getByLabelText('Boss')); fireEvent.click(screen.getByLabelText('Worker'));
  expect(screen.getByRole('button', { name: /^Export 0 agents$/ }).disabled).toBe(true);
});
```

```jsx
// web/src/pages/agents/TeamImport.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TeamImport from './TeamImport.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const A = (o) => ({ name: 'A', role: 'r', emoji: '', default_model: '', reports_to: '', skills: [], missing_skills: [], directs_only: false, persona: 'imported text', current_persona: '', differs: [], looser: [], status: 'new',
  permissions: { permission_mode: '', allowed_tools: [], max_budget_usd: null }, ...o });
const PRE = { meta: {}, problems: ['Reviewer: allowed tool "-rf" not accepted; dropped'], counts: { new: 1, same: 1, different: 1 }, agents: [
  A({ name: 'Fresh' }),
  A({ name: 'Same', status: 'same' }),
  A({ name: 'Diff', status: 'different', differs: ['persona', 'skills'], persona: 'their words', current_persona: 'my words', missing_skills: ['lack'],
    permissions: { permission_mode: 'acceptEdits', allowed_tools: ['Bash(git *)'], max_budget_usd: 0 }, looser: ['lets runs write files', 'allows shell commands', 'no spend cap'] }),
] };
afterEach(() => vi.unstubAllGlobals());

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init.body ? JSON.parse(init.body) : null]);
    if (String(url) === '/api/team/preview') return ok(PRE);
    return ok({ added: ['Fresh'], replaced: ['Diff'], copied: [], skipped: [], unchanged: ['Same'], notes: [] });
  }));
  return calls;
}
const mount = (props = {}) => render(<ToastProvider><TeamImport starter onClose={() => {}} onDone={() => {}} {...props} /></ToastProvider>);

test('starter mode previews at once, with a label and a default choice for each agent', async () => {
  const calls = stub();
  mount();
  expect(await screen.findByText('Fresh')).toBeTruthy();
  expect(calls[0]).toEqual(['/api/team/preview', { starter: true }]);
  expect(screen.getByText('New')).toBeTruthy(); expect(screen.getByText('Same as yours')).toBeTruthy(); expect(screen.getByText('Different from yours')).toBeTruthy();
  expect(screen.getByLabelText('Choice for Fresh').value).toBe('add');
  expect(screen.getByLabelText('Choice for Diff').value).toBe('skip');
  expect(screen.queryByLabelText('Choice for Same')).toBeNull();
  expect(screen.getByText(/allowed tool "-rf" not accepted/)).toBeTruthy();
});

test('a different agent shows what differs, missing skills, and both persona texts on request', async () => {
  stub(); mount();
  await screen.findByText('Diff');
  expect(screen.getByText(/persona, skills/)).toBeTruthy();
  expect(screen.getByText(/not installed here: lack/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show persona for Diff' }));
  expect(screen.getByText('their words')).toBeTruthy(); expect(screen.getByText('my words')).toBeTruthy();
});

test('looser permissions are warned about and sent only when the box is ticked', async () => {
  const calls = stub(); mount();
  await screen.findByText('Diff');
  expect(screen.getByText(/lets runs write files/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Choice for Diff'), { target: { value: 'replace' } });
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/team/import')).toBe(true));
  let body = calls.find(([u]) => u === '/api/team/import')[1];
  expect(body).toEqual({ starter: true, choices: { Fresh: 'add', Diff: 'replace', Same: 'skip' }, with_permissions: false });
  fireEvent.click(screen.getByLabelText(/Also import permissions/));
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await waitFor(() => expect(calls.filter(([u]) => u === '/api/team/import').length).toBe(2));
  body = calls.filter(([u]) => u === '/api/team/import')[1][1];
  expect(body.with_permissions).toBe(true);
});

test('file mode reads the chosen file, previews it and sends its text on import', async () => {
  const calls = stub();
  mount({ starter: false });
  const file = new File(['{"format":"claude-board-team"}'], 'team.json', { type: 'application/json' });
  fireEvent.change(screen.getByLabelText('Team file'), { target: { files: [file] } });
  await screen.findByText('Fresh');
  expect(calls[0]).toEqual(['/api/team/preview', { text: '{"format":"claude-board-team"}' }]);
  fireEvent.click(screen.getByRole('button', { name: 'Import' }));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/team/import')).toBe(true));
  expect(calls.find(([u]) => u === '/api/team/import')[1].text).toBe('{"format":"claude-board-team"}');
});

test('a refused file shows the reason and no table', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, status: 400, statusText: 'Bad', json: () => Promise.resolve({ error: 'this is not a Claude Board team file' }) })));
  mount({ starter: false });
  fireEvent.change(screen.getByLabelText('Team file'), { target: { files: [new File(['x'], 'x.json')] } });
  expect(await screen.findByText('this is not a Claude Board team file')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Import' })).toBeNull();
});
```

Add to `Agents.test.jsx` one test: the header has `Export team…`, `Import team…` and `Restore starter team` buttons; clicking Export opens the drawer titled "Export team"; clicking Restore opens "Restore starter team" and calls `/api/team/preview` with `{ starter: true }`. Use the file's existing `stub()` and extend its URL switch with `if (u === '/api/team/preview') return ok({ meta: {}, problems: [], counts: { new: 0, same: 0, different: 0 }, agents: [] });`.

- [ ] **Step 2: Run to confirm they fail**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages/agents/TeamExport.test.jsx web/src/pages/agents/TeamImport.test.jsx`
Expected: FAIL, modules not found.

- [ ] **Step 3: Create `TeamExport.jsx`**

```jsx
import { useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import Drawer from '../../components/Drawer.jsx';

export default function TeamExport({ agents, onClose }) {
  const toast = useToast();
  const [ticked, setTicked] = useState(() => new Set(agents.filter((a) => a.active).map((a) => a.id)));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const flip = (id) => setTicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const go = async () => {
    if (busy || !ticked.size) return;
    setBusy(true);
    try { setDone(await api('POST', '/api/team/export', { ids: [...ticked] })); } catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const footer = <button type="button" className="btn-primary" onClick={go} disabled={busy || !ticked.size}>{`Export ${ticked.size} agent${ticked.size === 1 ? '' : 's'}`}</button>;
  return (
    <Drawer title="Export team" onClose={onClose} footer={footer}>
      <p className="mb-2 text-sm text-muted">Writes one file you can send to a colleague. It holds each agent's name, role, persona, skills, model, reporting line and permissions. It never holds tickets, run history, settings, tokens or folder paths.</p>
      <p className="mb-3 text-xs text-muted">The persona text is shared as it is. Leave out any agent whose persona has company names or rules you do not want to share.</p>
      {agents.map((a) => (
        <label key={a.id} className="flex items-center gap-2 py-1 text-sm">
          <input type="checkbox" checked={ticked.has(a.id)} onChange={() => flip(a.id)} aria-label={a.name} />
          <span>{`${a.emoji || ''} ${a.name}`.trim()}</span>
          {!a.active && <span className="text-xs text-muted">(inactive)</span>}
          <span className="truncate text-xs text-muted">{a.role}</span>
        </label>
      ))}
      {done && <p role="status" className="mt-3 break-all text-sm">{`Saved ${done.count} agent${done.count === 1 ? '' : 's'} to ${done.path}`}</p>}
    </Drawer>
  );
}
```

- [ ] **Step 4: Create `TeamImport.jsx`**

```jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import Drawer from '../../components/Drawer.jsx';
import { Pill } from '../../components/Pill.jsx';

const LABEL = { new: 'New', same: 'Same as yours', different: 'Different from yours' };
const readText = (file) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(new Error('could not read that file')); r.readAsText(file); });
const hasPermissions = (p) => !!p.permission_mode || p.allowed_tools.length > 0 || p.max_budget_usd != null;
const said = (r) => [['added', r.added], ['replaced', r.replaced], ['kept as copies', r.copied], ['skipped', r.skipped]].filter(([, l]) => l.length).map(([w, l]) => `${l.length} ${w}`).join(', ') || 'nothing changed';

// starter: no file, the built-in starter team is previewed straight away (Restore starter team).
export default function TeamImport({ starter = false, onClose, onDone }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [pre, setPre] = useState(null);
  const [choice, setChoice] = useState({});
  const [withPerms, setWithPerms] = useState(false);
  const [shown, setShown] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const source = (t) => (starter ? { starter: true } : { text: t });

  const load = useCallback(async (t) => {
    setError(''); setPre(null);
    try {
      const p = await api('POST', '/api/team/preview', starter ? { starter: true } : { text: t });
      setPre(p);
      setChoice(Object.fromEntries(p.agents.map((a) => [a.name, a.status === 'new' ? 'add' : 'skip'])));
    } catch (e) { setError(e.message); }
  }, [starter]);
  useEffect(() => { if (starter) load(''); }, [starter, load]);

  const pick = async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try { const t = await readText(f); setText(t); await load(t); } catch (err) { setError(err.message); }
  };
  const flip = (name) => setShown((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try { const r = await api('POST', '/api/team/import', { ...source(text), choices: choice, with_permissions: withPerms }); toast(`Imported: ${said(r)}`); onDone(r); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  const anyPerms = !!pre?.agents.some((a) => hasPermissions(a.permissions));
  const footer = pre ? <button type="button" className="btn-primary" onClick={go} disabled={busy}>Import</button> : null;
  return (
    <Drawer title={starter ? 'Restore starter team' : 'Import team'} onClose={onClose} footer={footer}>
      {!starter && <label className="mb-3 block text-sm">Team file <input type="file" accept=".json,application/json" aria-label="Team file" onChange={pick} className="mt-1 block text-xs" /></label>}
      {error && <p className="mb-2 text-sm text-p1">{error}</p>}
      {!pre && !error && starter && <p className="text-sm text-muted">Loading…</p>}
      {pre && (
        <>
          <p className="mb-2 text-xs text-muted">Nothing changes until you press Import. Read each persona first: it steers an agent that can run tools on this Mac.</p>
          {pre.problems.length > 0 && <ul className="mb-3 list-disc pl-5 text-xs text-muted">{pre.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          {pre.agents.map((a) => (
            <div key={a.name} className="mb-3 rounded-lg border border-line p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">{`${a.emoji || ''} ${a.name}`.trim()}</span>
                <Pill tone="src">{LABEL[a.status]}</Pill>
                <span className="text-xs text-muted">{a.default_model || 'inherits model'}{a.reports_to ? `, reports to ${a.reports_to}` : ''}, {a.skills.length} skill{a.skills.length === 1 ? '' : 's'}</span>
                <span className="flex-1" />
                {a.status !== 'same' && (
                  <select aria-label={`Choice for ${a.name}`} className="input w-auto" value={choice[a.name]} onChange={(e) => setChoice((c) => ({ ...c, [a.name]: e.target.value }))}>
                    {a.status === 'new'
                      ? [<option key="add" value="add">Add</option>, <option key="skip" value="skip">Skip</option>]
                      : [<option key="skip" value="skip">Skip</option>, <option key="replace" value="replace">Replace yours</option>, <option key="copy" value="copy">Keep both</option>]}
                  </select>
                )}
              </div>
              {a.role && <p className="mt-1 text-xs text-muted">{a.role}</p>}
              {a.status === 'different' && <p className="mt-1 text-xs">Differs in: {a.differs.join(', ')}</p>}
              {a.missing_skills.length > 0 && <p className="mt-1 text-xs text-muted">{`Skills not installed here: ${a.missing_skills.join(', ')}`}</p>}
              {a.looser.length > 0 && <p className="mt-1 text-xs text-p1">Permissions in the file are looser than your defaults: {a.looser.join('; ')}.</p>}
              <button type="button" className="mt-1 text-xs text-accent" aria-label={`Show persona for ${a.name}`} onClick={() => flip(a.name)}>{shown.has(a.name) ? 'Hide persona' : 'Show persona'}</button>
              {shown.has(a.name) && (
                <div className={a.status === 'different' ? 'mt-1 grid grid-cols-2 gap-2' : 'mt-1'}>
                  {a.status === 'different' && <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-black/5 p-2 text-xs">{a.current_persona}</pre>}
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-black/5 p-2 text-xs">{a.persona}</pre>
                </div>
              )}
            </div>
          ))}
          {anyPerms && <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={withPerms} onChange={(e) => setWithPerms(e.target.checked)} /> Also import permissions (modes, allowed tools, spend caps)</label>}
        </>
      )}
    </Drawer>
  );
}
```
Note the persona for a "different" agent shows "yours" on the left and "theirs" on the right: add a small column caption if the test run shows it confusing (`Yours` and `Imported`), as plain `<div className="text-xs text-muted">` lines above each pre.

- [ ] **Step 5: Edit `Agents.jsx`**: add `import TeamExport from './agents/TeamExport.jsx'; import TeamImport from './agents/TeamImport.jsx';`, a state `const [dialog, setDialog] = useState(null); // 'export' | 'import' | 'starter'`, three buttons before "Rescan skills" in the header bar:

```jsx
        <button type="button" className="btn" onClick={() => setDialog('export')}>Export team…</button>
        <button type="button" className="btn" onClick={() => setDialog('import')}>Import team…</button>
        <button type="button" className="btn" onClick={() => setDialog('starter')}>Restore starter team</button>
```
and, next to the `AgentDrawer` render:

```jsx
      {dialog === 'export' && <TeamExport agents={agents} onClose={() => setDialog(null)} />}
      {(dialog === 'import' || dialog === 'starter') && <TeamImport key={dialog} starter={dialog === 'starter'} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load(); }} />}
```

- [ ] **Step 6: Run to confirm they pass**

Run: `rtk proxy npx vitest run --config web/vite.config.js web/src/pages`
Expected: PASS (the summary line prints "files, tests passed"). Fix any label mismatch by changing the component text, not the test, unless the test text is wrong.

- [ ] **Step 7: Commit**

```bash
git add web/src/pages/agents web/src/pages/Agents.jsx web/src/pages/Agents.test.jsx
git commit -m "feat(web): export, import and restore starter team on the Agents page"
```

---

### Task 6: Real check, docs, build, install

- [ ] **Step 1: Round trip on real data.** From the worktree, copy the live database read-only into a scratch file (`sqlite3 "$HOME/Library/Application Support/Claude Board/board.db" ".backup /private/tmp/claude-501/team-check.db"`), start a server on a scratch copy (`npm start` with the env var the README names for the database path and a spare port; check README "Run it" for the exact variables), call `POST /api/team/export` with every agent id, then start a second scratch server on a fresh database and `POST /api/team/preview` with the file text. Expected: every agent shows `new` except the five starter names already seeded there as `same` or `different`. Report the counts. Then `POST /api/team/import` and compare agent counts and persona text byte for byte against the source.
- [ ] **Step 2: Browser check in the preview pane** (scratch server): open `#agents`, press Export team, tick two agents, Export, confirm the file exists in the scratch Downloads folder; press Import team and pick it; confirm the preview labels and that a persona shows on request; press Restore starter team and confirm New/Same/Different labels. Take a screenshot of the preview.
- [ ] **Step 3: README.** Add a "Team files" section: what export holds, what it never holds, the preview, the three choices, the permissions tick, the Restore starter team button. Link the spec.
- [ ] **Step 4: Full suites.** `node --no-warnings --test "test/*.test.js"` and `rtk proxy npx vitest run --config web/vite.config.js`. Expect all pass; the one known flaky web test (`ThreadPanel`) may need a second run, and a second failure is a real failure.
- [ ] **Step 5: Independent review.** Dispatch one reviewer subagent (opus) on `git diff main...feat/team-files` with this brief: check that nothing in the parse path can write outside `agents`, that `bypassPermissions` can never arrive, that the Downloads write cannot overwrite or escape the folder, that Replace can never loop reporting lines, and that the browser's preview is never trusted on import. Fix findings test-first.
- [ ] **Step 6: Merge and install.** Fast-forward merge to main. No database change and no migration, so no database backup is needed, but take one anyway if the app is running (`sqlite3 ... ".backup"`). `npm run dist`, confirm `release/mac-arm64/Claude Board.app/Contents/Resources/app/src/team/starter.team.json` exists (the app has `asar: false`), quit the app only when no runs or watches are running, install, relaunch.
- [ ] **Step 7: Memory.** Update `project-claude-board-desktop.md` with one line: team files shipped, date, where the starter file lives.
