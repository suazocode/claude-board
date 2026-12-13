import { sqlNow } from '../db.js';
import { adfToText } from './adf.js';

// Jira status name -> board status (the mapping Chris used when he filled the board by hand on 2026-11-11).
export const STATUS_MAP = { 'to do': 'backlog', 'in progress': 'in_progress', 'up next': 'in_progress', discovery: 'in_progress', 'in review': 'in_review', 'review complete': 'in_review', done: 'done' };
const CATEGORY_MAP = { new: 'backlog', indeterminate: 'in_progress', done: 'done' };
export const statusOf = (name, category) => STATUS_MAP[String(name || '').toLowerCase()] || CATEGORY_MAP[category] || 'backlog';
export const priorityOf = (name) => ({ highest: 1, high: 1, medium: 2, low: 3, lowest: 3 })[String(name || '').toLowerCase()] ?? 2;
export const jiraTime = (iso) => { const ms = Date.parse(iso || ''); return Number.isNaN(ms) ? '' : sqlNow(ms); };

// Jira Cloud custom fields on this site: Team (an object with id and name) and Sprint (a list, oldest first).
export const TEAM_FIELD = 'customfield_10001';
export const SPRINT_FIELD = 'customfield_10020';
export const teamOf = (f) => f?.[TEAM_FIELD]?.name || '';
// The sprint a ticket is "in" now: the active one, else a future one, else the latest it had (closed).
export function sprintOf(f) {
  const list = Array.isArray(f?.[SPRINT_FIELD]) ? f[SPRINT_FIELD] : [];
  return (list.find((s) => s.state === 'active') || list.find((s) => s.state === 'future') || list[list.length - 1])?.name || '';
}

// The ticket-shaped view of one issue. `meId` is the token owner's accountId: an assignee that is not me is recorded by name.
export function issueToTicket(issue, meId) {
  const f = issue.fields || {};
  const assignee = f.assignee;
  return {
    title: `${issue.key} - ${String(f.summary || '').trim()}`,
    body: adfToText(f.description),
    area: 'work',
    status: statusOf(f.status?.name, f.status?.statusCategory?.key),
    priority: priorityOf(f.priority?.name),
    source: 'jira',
    source_ref: issue.key,
    jira_key: issue.key,
    tags: [f.issuetype?.name, f.parent?.key, ...(f.labels || [])].filter(Boolean),
    jira_status: f.status?.name || '',
    jira_status_category: f.status?.statusCategory?.key || '',
    jira_type: f.issuetype?.name || '',
    jira_assignee: assignee ? (assignee.accountId === meId ? '' : assignee.displayName || assignee.accountId || 'someone') : 'unassigned',
    jira_updated: jiraTime(f.updated),
    jira_team: teamOf(f),
    jira_sprint: sprintOf(f),
  };
}
