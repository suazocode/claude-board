// test/fable-prompt.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, buildChildPrompt, FABLE_LINE } from '../src/runner/prompt.js';
import { setSetting } from '../src/settings.js';
import { get } from '../src/db.js';
import { testApp, ended } from './helpers.js';

const ticket = { id: 5, title: 'Hard', body: 'b', area: 'work', priority: 2, jira_key: '', update_text: '', next_steps: '', update_source: '' };
const agent = { name: 'Orchestrator', role: 'Lead', skills: [] };

test('the line is the spec text', () => {
  assert.equal(FABLE_LINE, 'If a task needs more capability than your model has, you may call request_fable with a plain reason. Chris decides; do not ask casually.');
});

test('a first message carries it when asked to, a resumed message and a delegated message never do', () => {
  assert.ok(buildPrompt({ ticket, agent, fable: true }).split('\n').includes(FABLE_LINE));
  assert.equal(buildPrompt({ ticket, agent }).includes('request_fable'), false);
  assert.equal(buildPrompt({ ticket, agent, fable: false }).includes('request_fable'), false);
  assert.equal(buildPrompt({ ticket, agent, resume: true, fable: true }).includes('request_fable'), false);
  assert.equal(buildChildPrompt({ ticket, agent, parentAgent: 'Boss', task: 'do it' }).includes('request_fable'), false);
});

test('the runner adds it to the first run on a ticket when Fable requests are on, not to the resume, and not when they are off', async () => {
  const { api, db, runner } = testApp();
  runner.baseUrl = 'http://127.0.0.1:1'; // listening: the tool exists (the fake CLI never calls it here)
  const agentId = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title) => api('POST', '/api/tickets', {}, { title, area: 'work', agent_id: agentId });
  const prompt = (id) => get(db, 'SELECT prompt FROM runs WHERE id = ?', id).prompt;
  const t = await mk('On');
  const first = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'start' });
  await ended(runner, first.id);
  assert.ok(prompt(first.id).split('\n').includes(FABLE_LINE));
  const again = await api('POST', `/api/tickets/${t.id}/runs`, {}, { text: 'carry on' });
  await ended(runner, again.id);
  assert.equal(prompt(again.id).includes('request_fable'), false, 'the session already holds it');
  setSetting(db, 'fable_requests', '0');
  const off = await mk('Off');
  const run = await api('POST', `/api/tickets/${off.id}/runs`, {}, { text: 'start' });
  await ended(runner, run.id);
  assert.equal(prompt(run.id).includes('request_fable'), false);
});
