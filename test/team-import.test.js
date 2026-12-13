// test/team-import.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, run, get, all } from '../src/db.js';
import { parseTeamFile, FORMAT, VERSION, TeamFileError } from '../src/team/file.js';
import { previewTeam, applyTeam, looserReasons } from '../src/team/import.js';
import { setSetting } from '../src/settings.js';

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
  setSetting(d, 'run_budget_usd', '2'); // the default is no cap; with one set, a bigger agent cap is named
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
  // the file says Boss now reports to Worker, while the board keeps Worker -> Boss (Worker is skipped): applying it would loop
  const s = applyTeam(d, parse([ag('Worker', { persona: 'theirs' }), ag('Boss', { persona: 'b2', reports_to: 'Worker' })]), { choices: { Boss: 'replace' } });
  assert.equal(row(d, 'Boss').reports_to, null);
  assert.equal(row(d, 'Worker').reports_to, row(d, 'Boss').id);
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
  const p = parse([ag('A'), ag('B')]);
  p.agents[1].area = null; // a hand-built bad agent that parse would never let through: the second insert hits NOT NULL, after A went in
  assert.throws(() => applyTeam(d, p, {}));
  assert.equal(all(d, "SELECT * FROM agents WHERE name IN ('A', 'B')").length, 0);
});

test('the answer carries the parse notes', () => {
  const d = db();
  const p = parse([ag('A', { permissions: { permission_mode: 'bypassPermissions', allowed_tools: [], max_budget_usd: null } })]);
  assert.match(applyTeam(d, p, {}).notes.join('\n'), /bypassPermissions/);
});

// ---- review fixes ----
const reasons = (d, p, ...rest) => looserReasons(d, p, ...rest);

test('replace changes directs_only only when permissions are ticked; new agents keep the file value', () => {
  const d = db();
  add(d, 'Boss', { directs_only: 1, system_prompt: 'mine' });
  const p = parse([ag('Boss', { persona: 'theirs', directs_only: false })]);
  applyTeam(d, p, { choices: { Boss: 'replace' } });
  assert.equal(row(d, 'Boss').directs_only, 1); assert.equal(row(d, 'Boss').system_prompt, 'theirs');
  applyTeam(d, p, { choices: { Boss: 'replace' }, withPermissions: true });
  assert.equal(row(d, 'Boss').directs_only, 0);
  applyTeam(d, parse([ag('Dir', { directs_only: true })]), {});
  assert.equal(row(d, 'Dir').directs_only, 1);
});

test('preview warns when a replace would remove the delegate-only restriction', () => {
  const d = db();
  add(d, 'Boss', { directs_only: 1 });
  const p = previewTeam(d, parse([ag('Boss', { persona: 'theirs', directs_only: false })]));
  assert.ok(p.agents[0].looser.includes('removes the delegate-only restriction (agent gets file/shell tools)'));
  assert.ok(p.agents[0].differs.includes('directs_only'));
});

test('keep both never collides with a file agent already called "Name (2)", or with an earlier copy', () => {
  const d = db();
  add(d, 'Eng', { system_prompt: 'mine' });
  const s = applyTeam(d, parse([ag('Eng', { persona: 'theirs' }), ag('Eng (2)')]), { choices: { Eng: 'copy' } });
  assert.deepEqual(s.added, ['Eng (2)']); assert.deepEqual(s.copied, ['Eng (3)']);
  assert.equal(row(d, 'Eng (2)').system_prompt, 'old'); assert.equal(row(d, 'Eng (3)').system_prompt, 'theirs');
});

test('a unique-constraint failure surfaces as a plain TeamFileError, not raw SQLite text', () => {
  const d = db();
  d.exec('CREATE UNIQUE INDEX one_role ON agents(role)');
  assert.throws(() => applyTeam(d, parse([ag('A'), ag('B')]), {}), (e) => e instanceof TeamFileError && !/SQLITE|constraint failed/i.test(e.message) && /nothing was imported/.test(e.message));
  assert.equal(all(d, 'SELECT 1 FROM agents').length, 0);
});

test('looser reasons are also worked out against the agent a replace would overwrite', () => {
  const d = db();
  add(d, 'Cap', { permission_mode: 'plan', max_budget_usd: 1, allowed_tools: '["Read"]' });
  const mk = (perm) => previewTeam(d, parse([ag('Cap', { persona: 'theirs', permissions: { permission_mode: '', allowed_tools: [], max_budget_usd: null, ...perm } })])).agents[0].looser;
  assert.ok(mk({ permission_mode: '' }).some((x) => /drops plan mode/.test(x)));
  assert.ok(mk({ max_budget_usd: 1.5 }).some((x) => /above this agent's current \$1\b/.test(x)));
  assert.ok(mk({ max_budget_usd: 0 }).includes('no spend cap'));
  assert.ok(mk({ allowed_tools: ['Read', 'Bash(git *)'] }).includes('allows shell commands'));
  // tighter than the agent today, and equal to the defaults: nothing to warn about
  assert.deepEqual(mk({ permission_mode: 'plan', max_budget_usd: 0.5, allowed_tools: [] }), []);
  // the cap raised relative to a capped agent is flagged even though it is under the board default
  add(d, 'Tight', { max_budget_usd: 0.5 });
  const t = previewTeam(d, parse([ag('Tight', { persona: 'x', permissions: { permission_mode: '', allowed_tools: [], max_budget_usd: 1.5 } })])).agents[0].looser;
  assert.ok(t.some((x) => /above this agent's current \$0\.5/.test(x)));
});

test('board names match case-insensitively in preview and replace', () => {
  const d = db();
  const id = add(d, 'engineer', { system_prompt: 'mine' });
  const p = previewTeam(d, parse([ag('Engineer', { persona: 'theirs' })]));
  assert.equal(p.agents[0].status, 'different'); assert.equal(p.agents[0].current_persona, 'mine');
  assert.equal(previewTeam(d, parse([ag('ENGINEER', { persona: 'mine' })])).agents[0].status, 'same');
  const s = applyTeam(d, parse([ag('Engineer', { persona: 'theirs' })]), { choices: { Engineer: 'replace' } });
  assert.deepEqual(s.replaced, ['Engineer']);
  assert.equal(all(d, 'SELECT 1 FROM agents').length, 1);
  assert.equal(row(d, 'engineer').id, id); assert.equal(row(d, 'engineer').system_prompt, 'theirs');
  // a copy of a differently-cased name takes a free numbered name
  const c = applyTeam(d, parse([ag('ENGINEER', { persona: 'third' })]), { choices: { ENGINEER: 'copy' } });
  assert.deepEqual(c.copied, ['ENGINEER (2)']);
  assert.equal(row(d, 'ENGINEER (2)') !== undefined, true);
});

test('replace with a file that names no manager keeps the current manager', () => {
  const d = db();
  const boss = add(d, 'Boss');
  add(d, 'Worker', { reports_to: boss, system_prompt: 'mine' });
  const s = applyTeam(d, parse([ag('Worker', { persona: 'theirs' })]), { choices: { Worker: 'replace' } });
  assert.deepEqual(s.replaced, ['Worker']);
  assert.equal(row(d, 'Worker').reports_to, boss); assert.equal(row(d, 'Worker').system_prompt, 'theirs');
  // and a file that differs only by having no manager is not "different"
  assert.equal(previewTeam(d, parse([ag('Worker', { persona: 'theirs' })])).agents[0].status, 'same');
});
