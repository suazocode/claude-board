// test/subtask-prompt.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, buildChildPrompt, SUBTASK_LINE } from '../src/runner/prompt.js';
import { setSetting } from '../src/settings.js';
import { get, run } from '../src/db.js';
import { testApp, ended } from './helpers.js';

const ticket = { id: 5, title: 'Big', body: 'b', area: 'work', priority: 2, jira_key: '', update_text: '', next_steps: '', update_source: '' };
const agent = { name: 'Orchestrator', role: 'Lead', skills: [] };

test('the line is the spec text', () => {
  assert.equal(SUBTASK_LINE, 'If this ticket is too big for one agent, you may call propose_subtasks to split it into parts that run side by side. Chris approves the split; do not use it for small tickets.');
});

test('a first message carries it when asked to; a resumed message and a delegated message never do', () => {
  assert.ok(buildPrompt({ ticket, agent, subtasks: true }).split('\n').includes(SUBTASK_LINE));
  assert.equal(buildPrompt({ ticket, agent }).includes('propose_subtasks'), false);
  assert.equal(buildPrompt({ ticket, agent, subtasks: false }).includes('propose_subtasks'), false);
  assert.equal(buildPrompt({ ticket, agent, resume: true, subtasks: true }).includes('propose_subtasks'), false);
  assert.equal(buildChildPrompt({ ticket, agent, parentAgent: 'Boss', task: 'do it' }).includes('propose_subtasks'), false);
});

test('the runner adds it to the first run on an ordinary ticket when subtask proposals are on, not to the resume, not on a subtask, not when off', async () => {
  const { api, db, runner } = testApp();
  runner.baseUrl = 'http://127.0.0.1:1'; // listening: the tool exists (the fake CLI never calls it here)
  const agentId = get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
  const mk = (title) => api('POST', '/api/tickets', {}, { title, area: 'work', agent_id: agentId });
  const prompt = (id) => get(db, 'SELECT prompt FROM runs WHERE id = ?', id).prompt;
  const go = async (id, text) => { const r = await api('POST', `/api/tickets/${id}/runs`, {}, { text }); await ended(runner, r.id); return prompt(r.id); };
  const t = await mk('On');
  assert.ok((await go(t.id, 'start')).split('\n').includes(SUBTASK_LINE));
  assert.equal((await go(t.id, 'carry on')).includes('propose_subtasks'), false, 'the session already holds it');
  const child = await mk('A subtask');
  run(db, 'UPDATE tickets SET parent_id = ? WHERE id = ?', t.id, child.id);
  assert.equal((await go(child.id, 'start')).includes('propose_subtasks'), false);
  setSetting(db, 'subtask_proposals', '0');
  const off = await mk('Off');
  assert.equal((await go(off.id, 'start')).includes('propose_subtasks'), false);
});
