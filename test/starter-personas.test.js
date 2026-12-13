// test/starter-personas.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTeamFile } from '../src/team/file.js';
import { starterTeamText } from '../src/team/io.js';
import { HEADINGS, missingHeadings } from '../src/team/persona-template.js';

const agents = parseTeamFile(starterTeamText()).agents;
const each = (fn) => { for (const a of agents) fn(a); };

test('the starter team is still the five agents with the same models and reporting lines', () => {
  assert.deepEqual(agents.map((a) => a.name).sort(), ['Architect', 'Engineer', 'QA', 'Reviewer', 'Task Orchestrator']);
  const by = Object.fromEntries(agents.map((a) => [a.name, a]));
  assert.deepEqual([by['Task Orchestrator'].default_model, by.Architect.default_model, by.Engineer.default_model, by.QA.default_model, by.Reviewer.default_model], ['opus', 'opus', 'sonnet', 'sonnet', 'opus']);
  assert.equal(by['Task Orchestrator'].directs_only, true);
  for (const n of ['Architect', 'Engineer', 'QA', 'Reviewer']) assert.equal(by[n].reports_to, 'Task Orchestrator');
});

test('every persona has the five headings, once each, in order', () => {
  each((a) => {
    assert.deepEqual([...a.persona.matchAll(/^## (.+)$/gm)].map((m) => m[1]), HEADINGS, a.name);
    assert.deepEqual(missingHeadings(a.persona), [], a.name);
  });
});

test('every persona is between 1,500 and 4,000 characters', () => {
  each((a) => assert.ok(a.persona.length >= 1500 && a.persona.length <= 4000, `${a.name} is ${a.persona.length}`));
});

test('personas are generic: no company, repo or warehouse names', () => {
  each((a) => assert.doesNotMatch(a.persona, /accelins|accelerant|data-domain|snowflake|\bdbt\b/i, a.name));
});

test('personas do not repeat what the task message already says', () => {
  each((a) => {
    assert.doesNotMatch(a.persona, /wait_for|link tool|NEXT STEPS|delegate tool/, a.name);
    if (a.name !== 'Task Orchestrator') assert.doesNotMatch(a.persona, /UPDATE/, a.name);
  });
});

test('anything about publishing defers to the task message', () => {
  each((a) => { if (/\bpush\b|pull request|\bPR\b/i.test(a.persona)) assert.match(a.persona, /task message/i, a.name); });
});

test('messages follow the ask-first rule, not the publishing rule', () => {
  each((a) => assert.doesNotMatch(a.persona, /post a message|push or post/i, a.name));
  const by = Object.fromEntries(agents.map((a) => [a.name, a.persona]));
  assert.match(by['Task Orchestrator'], /quote the ticket's or Chris's instruction in the brief so the report may send; otherwise have the report hand back a draft/);
  for (const n of ['Engineer', 'QA']) assert.match(by[n], /send a message only when your task says Chris asked for it/i, n);
});

test('the Orchestrator has no tools and says so; it never tells itself to touch code or run commands', () => {
  const o = agents.find((a) => a.name === 'Task Orchestrator');
  assert.match(o.persona, /never write code, edit files or run commands/i);
  assert.doesNotMatch(o.persona, /\byou (read|open|edit|write|run|check out) (the )?(code|files?|repo|diff|tests?|commands?|shell)\b/i);
});

test('the Orchestrator never uses connector tools itself', () => {
  const o = agents.find((a) => a.name === 'Task Orchestrator');
  assert.match(o.persona, /never use a connector tool \(Slack, email, Teams, Jira, Miro and the like\) yourself/i);
  assert.ok(o.persona.length <= 4000);
});

test('the Reviewer only reads and ends with one of three exact verdicts', () => {
  const r = agents.find((a) => a.name === 'Reviewer');
  assert.match(r.persona, /do not edit files, commit or publish/i);
  assert.match(r.persona, /exactly one of: ready, ready with fixes, not ready/);
});
