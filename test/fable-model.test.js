// test/fable-model.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MODELS, GATED_MODELS } from '../src/models.js';
import { checkModel } from '../src/runner/policy.js';
import { buildArgs } from '../src/runner/args.js';
import { RunRefused } from '../src/runner/runner.js';
import { parseTeamFile, FORMAT, VERSION } from '../src/team/file.js';
import { get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';
import { setSetting } from '../src/settings.js';

const base = { model: 'sonnet', systemPrompt: '', tools: [], budgetUsd: null, permissionMode: '', sessionId: '0b2a1f6e-7c1d-4a3b-9e8f-1234567890ab', resume: false };
const modelOf = (argv) => argv[argv.indexOf('--model') + 1];

test('fable is gated: not in MODELS, refused by checkModel and buildArgs unless the caller allows gated models', () => {
  assert.deepEqual(GATED_MODELS, ['fable']);
  assert.equal(MODELS.includes('fable'), false);
  assert.throws(() => checkModel('fable'), /model not allowed: fable/);
  assert.equal(checkModel('fable', { allowGated: true }), 'fable');
  assert.equal(checkModel('opus', { allowGated: true }), 'opus');
  assert.throws(() => checkModel('gpt-5', { allowGated: true }), /model not allowed: gpt-5/);
  assert.throws(() => buildArgs({ ...base, model: 'fable' }), /model not allowed: fable/);
  assert.equal(modelOf(buildArgs({ ...base, model: 'fable', allowGated: true })), 'fable');
  assert.equal(modelOf(buildArgs(base)), 'sonnet');
});

test('no normal path accepts fable: model list, ticket, agent and settings forms, and team files', async () => {
  const { api } = testApp();
  assert.deepEqual((await api('GET', '/api/models', {}, {})).models, ['opus', 'sonnet', 'haiku']);
  const t = await api('POST', '/api/tickets', {}, { title: 'x', area: 'work' });
  await assert.rejects(api('PATCH', `/api/tickets/${t.id}`, {}, { model_override: 'fable' }), /model must be blank or one of/);
  await assert.rejects(api('POST', '/api/tickets', {}, { title: 'y', area: 'work', model_override: 'fable' }), /model must be blank or one of/);
  const [agent] = await api('GET', '/api/agents', {}, {});
  await assert.rejects(api('PATCH', `/api/agents/${agent.id}`, {}, { default_model: 'fable' }), /model must be blank or one of/);
  await assert.rejects(api('PATCH', '/api/settings', {}, { default_model: 'fable' }), /default_model must be one of/);
  const parsed = parseTeamFile(JSON.stringify({ format: FORMAT, version: VERSION, agents: [{ name: 'Sneaky', default_model: 'fable' }] }));
  assert.equal(parsed.agents[0].default_model, '');
  assert.match(parsed.problems.join('\n'), /Sneaky: model "fable" is not one this board knows/);
});

test('runner.start lets fable through only for an approved request on that ticket that no run has used', async () => {
  delete process.env.FAKE_CLAUDE_MODE;
  const { db, runner, cfg } = testApp();
  setSetting(db, 'run_budget_usd', '2'); // a cap set by Chris: the Fable run still gets it
  const agent = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title) => Number(run(db, 'INSERT INTO tickets (title, agent_id) VALUES (?, ?)', title, agent).lastInsertRowid);
  const t = mk('Hard one'); const other = mk('Other');
  const req = (ticketId, status) => Number(run(db, 'INSERT INTO model_requests (ticket_id, agent_id, reason, status) VALUES (?, ?, ?, ?)', ticketId, agent, 'a reason that is long enough', status).lastInsertRowid);
  const refused = (opts, re) => assert.throws(() => runner.start({ ticketId: t, ...opts }), (e) => e instanceof RunRefused && re.test(e.message));
  const record = path.join(cfg.tmp, 'record.json');
  process.env.FAKE_CLAUDE_RECORD = record;
  try {
    refused({ modelOverride: 'fable' }, /no approved request covers fable/);
    const pending = req(t, 'pending');
    refused({ modelOverride: 'fable', fableRequestId: pending }, /no approved request covers fable/);
    const elsewhere = req(other, 'approved');
    refused({ modelOverride: 'fable', fableRequestId: elsewhere }, /no approved request covers fable/);
    refused({ modelOverride: 'opus', fableRequestId: elsewhere }, /model not allowed: opus/); // only gated models travel this way
    assert.equal(get(db, 'SELECT count(*) n FROM runs').n, 0, 'every refusal happened before a run row was made');

    run(db, "UPDATE model_requests SET status = 'approved' WHERE id = ?", pending);
    const r = runner.start({ ticketId: t, text: 'go on', modelOverride: 'fable', fableRequestId: pending });
    await ended(runner, r.id);
    assert.equal(r.model, 'fable');
    assert.equal(modelOf(JSON.parse(fs.readFileSync(record, 'utf8')).argv), 'fable');
    const row = get(db, 'SELECT model, budget_usd FROM runs WHERE id = ?', r.id);
    assert.deepEqual([row.model, row.budget_usd], ['fable', 2], 'the run row shows fable and the normal budget chain still applies');
    assert.equal(get(db, 'SELECT resumed_run_id FROM model_requests WHERE id = ?', pending).resumed_run_id, r.id);
    refused({ modelOverride: 'fable', fableRequestId: pending }, /no approved request covers fable/); // one approval, one run

    // the override did not stick: the next start uses the agent's normal model
    const next = runner.start({ ticketId: t, text: 'again' });
    await ended(runner, next.id);
    assert.equal(next.model, 'sonnet');
    assert.equal(modelOf(JSON.parse(fs.readFileSync(record, 'utf8')).argv), 'sonnet');
    assert.equal(get(db, 'SELECT model FROM runs WHERE id = ?', next.id).model, 'sonnet');
  } finally { delete process.env.FAKE_CLAUDE_RECORD; }
});
