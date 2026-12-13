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
  await refusal(t.api('POST', '/api/team/export', {}, { ids: '1' }), 400, /no agents selected/);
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
  // b already has the same 8 seed agents (same), so nothing is added; change one on b to make it different
  b.db.prepare("UPDATE agents SET system_prompt = 'edited' WHERE name = 'Home Admin'").run();
  const r = await b.api('POST', '/api/team/import', {}, { text, choices: { 'Home Admin': 'replace' } });
  assert.deepEqual(r.replaced, ['Home Admin']);
  assert.notEqual(get(b.db, "SELECT system_prompt p FROM agents WHERE name = 'Home Admin'").p, 'edited');
});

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
