import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, buildChildPrompt, RECAP_INSTRUCTIONS, MESSAGE_RULES, CHILD_MESSAGE_RULES } from '../src/runner/prompt.js';

const ticket = { id: 7, title: 'Fix the mart', body: 'Rows double.', area: 'work', priority: 1, jira_key: 'AC-1', recap: '' };
const agent = { name: 'Engineer', role: 'Builds it', skills: ['superpowers:test-driven-development'] };

test('a first run gets the full brief and the recap instructions', () => {
  const p = buildPrompt({ ticket, agent, text: 'Start with the unit test.', resume: false, comments: [{ author: 'you', body: 'earlier note' }] });
  assert.match(p, /^# Ticket #7: Fix the mart\nRows double\./);
  assert.match(p, /Recent thread:\n- you: earlier note/);
  assert.match(p, /Chris says:\nStart with the unit test\./);
  assert.match(p, /Jira: AC-1\./);
  assert.match(p, /You are Engineer \(Builds it\)\. Skills you may use: superpowers:test-driven-development\./);
  assert.match(p, /Never push a branch, open a pull request or publish anything else/);
  assert.ok(p.endsWith(RECAP_INSTRUCTIONS));
});

test('the Run button (no text) asks the agent to implement the ticket', () => {
  const p = buildPrompt({ ticket, agent, text: '', resume: false, comments: [] });
  assert.match(p, /Implement this ticket\./);
  assert.equal(p.includes('Chris says'), false);
});

test('the first prompt names the working directory and asks for a worktree', () => {
  const p = buildPrompt({ ticket, agent, text: '', resume: false, comments: [], cwd: '/git/data-domain-policy' });
  assert.match(p, /Working directory: \/git\/data-domain-policy\. If it is a git checkout, work in a git worktree/);
  assert.equal(buildPrompt({ ticket, agent, text: '', resume: false, comments: [] }).includes('Working directory'), false);
});

test('a resumed run carries comments added since the previous run, before the new message', () => {
  const p = buildPrompt({ ticket, agent, text: 'Now add the test.', resume: true, comments: [{ author: 'you', body: 'note between runs' }] });
  assert.equal(p, `Added to the thread since your last run:\n- you: note between runs\n\nNow add the test.\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`);
});

test('a resumed run sends only the new message plus the recap instructions', () => {
  const p = buildPrompt({ ticket, agent, text: 'Now add the test.', resume: true, comments: [] });
  assert.equal(p, `Now add the test.\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`);
  assert.equal(buildPrompt({ ticket, agent, text: '', resume: true, comments: [] }), `Carry on with the ticket.\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`);
});

test('a run with reports is told it can delegate and to whom', () => {
  const p = buildPrompt({ ticket, agent, text: '', resume: false, comments: [], cwd: '/git/x', reports: [{ name: 'Engineer', role: 'Builds it' }, { name: 'Tester', role: '' }] });
  assert.match(p, /You can delegate with the delegate tool to: Engineer \(Builds it\), Tester\./);
  assert.match(p, /one clear task per call/);
  assert.equal(buildPrompt({ ticket, agent, text: '', resume: false, comments: [], reports: [] }).includes('delegate tool'), false);
  // the reports line is repeated on resume, since the tool is attached per run
  assert.match(buildPrompt({ ticket, agent, text: 'go on', resume: true, comments: [], reports: [{ name: 'Engineer', role: '' }] }), /delegate tool to: Engineer\./);
});

test('a child prompt carries the task, who delegated it, the ticket header and the working directory, and no recap sections', () => {
  const p = buildChildPrompt({ ticket, agent: { name: 'Engineer', role: 'Builds it', skills: ['tdd'] }, parentAgent: 'CEO', task: 'Write the failing test first.', cwd: '/git/x', reports: [] });
  assert.match(p, /^# Task from CEO on ticket #7: Fix the mart\nWrite the failing test first\./);
  assert.match(p, /Working directory: \/git\/x\./);
  assert.match(p, /You are Engineer \(Builds it\)\. Skills you may use: tdd\./);
  assert.match(p, /Reply with what you did, what you found and anything CEO must decide/);
  assert.equal(p.includes('UPDATE:'), false);
  assert.equal(p.includes('Never push a branch'), true);
});

test('the first prompt carries the last update and next steps instead of the old recap', () => {
  const t = { ...ticket, update_text: 'PR open.', next_steps: 'merge it', update_source: 'you', update_at: '2026-11-11 10:00:00' };
  const p = buildPrompt({ ticket: t, agent, text: '', resume: false, comments: [] });
  assert.match(p, /Last update \(Chris, 2026-11-11 10:00\):\nPR open\.\nNext steps:\nmerge it\n/);
  assert.equal(buildPrompt({ ticket: { ...ticket, update_text: '', next_steps: '' }, agent, text: '', resume: false, comments: [] }).includes('Last update'), false);
  assert.match(buildPrompt({ ticket: { ...t, update_source: 'claude' }, agent, text: '', resume: false, comments: [] }), /Last update \(Claude, 2026-11-11 10:00\):/);
});

test('a resumed run gets the block only when Chris edited it', () => {
  const edited = { ...ticket, update_text: 'x', next_steps: 'do y', update_source: 'you', update_at: '2026-11-11 10:00:00' };
  assert.ok(buildPrompt({ ticket: edited, agent, text: 'go', resume: true, comments: [] }).startsWith(`Last update (Chris, 2026-11-11 10:00):\nx\nNext steps:\ndo y\n\ngo\n${MESSAGE_RULES}\n\n`));
  const own = { ...edited, update_source: 'claude' };
  assert.equal(buildPrompt({ ticket: own, agent, text: 'go', resume: true, comments: [] }), `go\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`);
});

test('publish on: the brief lets the agent push and open a PR, with guard rails; off keeps the ban; neither mentions Slack', () => {
  const on = buildPrompt({ ticket, agent, text: '', resume: false, comments: [], publish: true });
  assert.match(on, /You may publish what the ticket calls for: push your branch and open a pull request\./);
  assert.match(on, /Never force-push, and never push to main, master or the default branch\./);
  assert.match(on, /give the exact command to run by hand/);
  assert.equal(on.includes('Never push a branch'), false);
  assert.ok(on.endsWith(RECAP_INSTRUCTIONS));
  const off = buildPrompt({ ticket, agent, text: '', resume: false, comments: [], publish: false });
  assert.match(off, /Never push a branch, open a pull request or publish anything else from this task; prepare up to that step and report\./);
  assert.equal(off.includes('You may publish'), false);
  // the publish line itself says nothing about Slack: messages are the message rules' business, whatever run_publish says
  const line = (p, start) => p.split('\n').find((l) => l.startsWith(start));
  assert.equal(/slack/i.test(line(on, 'You may publish')), false);
  assert.equal(/slack/i.test(line(off, 'Never push a branch')), false);
  const child = buildChildPrompt({ ticket, agent, parentAgent: 'CEO', task: 'Push it.', cwd: '/git/x', publish: true });
  assert.match(child, /You may publish what the ticket calls for/);
  assert.equal(child.includes('Never push a branch'), false);
});

test('a resumed session is told the earlier "never publish" rule is lifted, once, and only when publishing is on', () => {
  const on = buildPrompt({ ticket, agent, text: 'Push it.', resume: true, comments: [], publish: true });
  assert.match(on, /^Push it\.\nPublishing is allowed on this task now, and this replaces any earlier "never publish" rule\. You may publish/);
  assert.ok(on.endsWith(`\n\n${RECAP_INSTRUCTIONS}`));
  assert.equal((on.match(/Publishing is allowed/g) || []).length, 1);
  const off = buildPrompt({ ticket, agent, text: 'Push it.', resume: true, comments: [] });
  assert.equal(off, `Push it.\n${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`); // only the message rules when off
});

test('first and child prompts say not to poll and to use wait_for; resumed prompts stay short', async () => {
  const { WAIT_LINE } = await import('../src/runner/prompt.js');
  const ticket = { id: 1, title: 'T', body: '', area: 'work', priority: 2 };
  const agent = { name: 'Engineer', skills: [] };
  assert.ok(buildPrompt({ ticket, agent }).includes(WAIT_LINE));
  assert.ok(buildChildPrompt({ ticket, agent, parentAgent: 'CEO', task: 'x' }).includes(WAIT_LINE));
  assert.equal(buildPrompt({ ticket, agent, text: 'go', resume: true }).includes(WAIT_LINE), false);
  assert.match(WAIT_LINE, /do not poll in this session: start it detached and call the wait_for tool, then finish your turn/);
  assert.match(buildPrompt({ ticket, agent, reports: [{ name: 'QA' }] }), /If a report's reply starts with "PARKED:", do not wait or poll yourself/);
});

test('first and child prompts tell the agent to record PRs and tests with the link tool; resumed prompts do not repeat it', async () => {
  const { LINK_LINE } = await import('../src/runner/prompt.js');
  const ticket = { id: 1, title: 'T', body: '', area: 'work', priority: 2 };
  const agent = { name: 'Engineer', skills: [] };
  assert.equal(LINK_LINE, 'When you open a pull request or run tests, record it with the link tool.');
  assert.match(buildPrompt({ ticket, agent }), /record it with the link tool/);
  assert.match(buildChildPrompt({ ticket, agent, parentAgent: 'CEO', task: 'x' }), /record it with the link tool/);
  assert.equal(buildPrompt({ ticket, agent, text: 'go', resume: true }).includes('link tool'), false);
});

const SIGNING = 'Never sign or tag a message as Claude or as an AI: no "— Claude", no "sent by Claude", no AI footer, no co-author lines in a message.';
const RULES_TEXT = `${SIGNING} Send a Slack message, email or Teams message only when the ticket or Chris's own text tells you to send it; an idea of your own, or of a manager, to send is not an instruction. Otherwise write the draft in your UPDATE and ask Chris to confirm. If a send is blocked, put the message in your UPDATE and say what blocked it. This replaces any earlier permission to post to Slack.`;
const CHILD_RULES_TEXT = (parent) => `${SIGNING} Send a Slack message, email or Teams message only when your task says Chris asked for it to be sent; otherwise put the draft in your reply to ${parent} and say it needs Chris's confirmation. If a send is blocked, put the message in your reply to ${parent} and say what blocked it. This replaces any earlier permission to post to Slack.`;

test('every message carries its message rules once: first and resumed (publish on or off) get MESSAGE_RULES, a delegated run gets CHILD_MESSAGE_RULES', () => {
  assert.equal(MESSAGE_RULES, RULES_TEXT);
  assert.equal(CHILD_MESSAGE_RULES('CEO'), CHILD_RULES_TEXT('CEO'));
  assert.equal(CHILD_MESSAGE_RULES('Lead'), CHILD_RULES_TEXT('Lead'));
  const count = (s) => (s.match(/Never sign or tag a message as Claude/g) || []).length;
  const first = buildPrompt({ ticket, agent, text: '', resume: false, comments: [] });
  assert.equal(count(first), 1);
  assert.ok(first.includes(`\n${MESSAGE_RULES}\n${RECAP_INSTRUCTIONS}`), 'after the publish line, before the recap');
  assert.equal(first.includes('ask Chris to confirm'), true);
  for (const publish of [true, false]) {
    const resumed = buildPrompt({ ticket, agent, text: 'go on', resume: true, comments: [], publish });
    assert.equal(count(resumed), 1);
    assert.ok(resumed.endsWith(`${MESSAGE_RULES}\n\n${RECAP_INSTRUCTIONS}`));
  }
  const child = buildChildPrompt({ ticket, agent, parentAgent: 'CEO', task: 'Tell the team.', cwd: '/git/x' });
  assert.equal(count(child), 1);
  assert.ok(child.includes(`${CHILD_MESSAGE_RULES('CEO')}\nReply with what you did`));
  assert.equal(child.includes(MESSAGE_RULES), false, 'the root text asks for an UPDATE, which a delegated run does not have');
  assert.equal(child.includes('UPDATE'), false);
  assert.match(child, /put the draft in your reply to CEO and say it needs Chris's confirmation\./);
});
