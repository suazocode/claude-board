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
