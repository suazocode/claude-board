import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusOf, priorityOf, issueToTicket, jiraTime } from '../src/jira/map.js';

const issue = (over = {}, f = {}) => ({ key: 'AC-10', ...over, fields: { summary: 'Fix the mart', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Rows double.' }] }] },
  status: { name: 'In Review', statusCategory: { key: 'indeterminate' } }, priority: { name: 'High' }, issuetype: { name: 'Story' }, parent: { key: 'AC-1' }, labels: ['exposure', 'gen2'],
  assignee: { accountId: 'me', displayName: 'Chris Redgrave' }, updated: '2026-11-11T10:00:00.000+0000', ...f } });

test('status mapping follows the hand-made rule, then the category', () => {
  assert.equal(statusOf('To Do', 'new'), 'backlog');
  assert.equal(statusOf('In Progress', 'indeterminate'), 'in_progress');
  assert.equal(statusOf('Up Next', 'indeterminate'), 'in_progress');
  assert.equal(statusOf('Discovery', 'indeterminate'), 'in_progress');
  assert.equal(statusOf('In Review', 'indeterminate'), 'in_review');
  assert.equal(statusOf('Done', 'done'), 'done');
  assert.equal(statusOf('Blocked', 'indeterminate'), 'in_progress'); // unknown name: by category
  assert.equal(statusOf('Open', 'new'), 'backlog');
  assert.equal(statusOf('Weird', undefined), 'backlog');
});

test('priority mapping', () => {
  assert.deepEqual(['Highest', 'High', 'Medium', 'Low', 'Lowest', undefined, 'Odd'].map(priorityOf), [1, 1, 2, 3, 3, 2, 2]);
});

test('issueToTicket builds the shape Chris used by hand', () => {
  const t = issueToTicket(issue(), 'me');
  assert.equal(t.title, 'AC-10 - Fix the mart');
  assert.equal(t.body, 'Rows double.');
  assert.deepEqual([t.status, t.priority, t.source, t.source_ref, t.jira_key], ['in_review', 1, 'jira', 'AC-10', 'AC-10']);
  assert.deepEqual(t.tags, ['Story', 'AC-1', 'exposure', 'gen2']);
  assert.deepEqual([t.jira_status, t.jira_status_category, t.jira_type, t.jira_assignee, t.jira_updated], ['In Review', 'indeterminate', 'Story', '', '2026-11-11 10:00:00']);
});

test('another assignee is recorded by name; missing bits default', () => {
  const t = issueToTicket(issue({}, { assignee: { accountId: 'other', displayName: 'Ben Smith' }, parent: undefined, labels: undefined, description: null, priority: undefined }), 'me');
  assert.deepEqual([t.jira_assignee, t.tags, t.body, t.priority], ['Ben Smith', ['Story'], '', 2]);
  assert.equal(issueToTicket(issue({}, { assignee: null }), 'me').jira_assignee, 'unassigned');
});

test('jiraTime converts ISO with offset to sqlite UTC', () => {
  assert.equal(jiraTime('2026-11-11T10:00:00.000+0100'), '2026-11-11 09:00:00');
  assert.equal(jiraTime(''), '');
  assert.equal(jiraTime('nope'), '');
});

test('Review Complete maps to waiting on Chris', () => {
  assert.equal(statusOf('Review Complete', 'indeterminate'), 'in_review');
});
