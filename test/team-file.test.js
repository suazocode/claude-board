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

test('a loop is cut only at the agent that closes it: an agent that merely feeds into a loop keeps its line', () => {
  const p = parseTeamFile(file([{ name: 'C', reports_to: 'A' }, { name: 'A', reports_to: 'B' }, { name: 'B', reports_to: 'A' }]));
  const to = Object.fromEntries(p.agents.map((a) => [a.name, a.reports_to]));
  assert.equal(to.C, 'A');
  assert.equal([to.A, to.B].filter(Boolean).length, 1); // exactly one line of the A/B loop is cut
  assert.equal(p.problems.filter((x) => /loops/.test(x)).length, 1);
});

test('version must be a whole number of at least 1', () => {
  for (const v of [0, -1, 1.5, '1', null, true]) refuses(file([{ name: 'A' }], { version: v }), /version/);
});

test('budgets are accepted only as plain non-negative numbers', () => {
  for (const bad of [true, '3', [3], { a: 1 }, -1, Infinity, '']) {
    const problems = [];
    const a = normalizeAgent({ name: 'A', permissions: { max_budget_usd: bad } }, problems);
    assert.equal(a.permissions.max_budget_usd, null, JSON.stringify(bad));
    assert.match(problems.join('\n'), /budget/, JSON.stringify(bad));
  }
  assert.equal(normalizeAgent({ name: 'A', permissions: { max_budget_usd: 0 } }).permissions.max_budget_usd, 0);
  assert.equal(normalizeAgent({ name: 'A', permissions: { max_budget_usd: 2.5 } }).permissions.max_budget_usd, 2.5);
  const none = []; normalizeAgent({ name: 'A', permissions: { max_budget_usd: null } }, none); assert.deepEqual(none, []);
});

test('allowed tools that are not text are dropped with a note', () => {
  const problems = [];
  const a = normalizeAgent({ name: 'A', permissions: { allowed_tools: ['Read', 5, { x: 1 }, null, 'Grep'] } }, problems);
  assert.deepEqual(a.permissions.allowed_tools, ['Read', 'Grep']);
  assert.equal(problems.filter((x) => /allowed tool/.test(x)).length, 3);
});
