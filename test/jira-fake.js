// test/jira-fake.js: a fake fetch and fixtures for Jira tests. Nothing here touches the network.
import { DatabaseSync } from 'node:sqlite';
import { initDb, run } from '../src/db.js';

export const SITE = 'https://acme.atlassian.net';
export const TOKEN = 'ATATT-test-token-value';
export const NOW_MS = Date.parse('2026-12-01T12:00:00Z');
export const ME = { accountId: 'me', displayName: 'Chris' };

export const reply = (body, { status = 200, headers = {} } = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });
export const fakeSecrets = (token) => ({ available: true, store: new Map(token ? [['jira_token', token]] : []), async get(k) { return this.store.get(k) || ''; }, async set(k, v) { this.store.set(k, v); }, async del(k) { this.store.delete(k); } });
export const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A database with the Jira settings written (empty strings stay empty: they are rows, not defaults).
export function freshDb({ site = SITE, email = 'chris@example.com' } = {}) {
  const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys = ON;'); initDb(db);
  run(db, "INSERT INTO settings (key, value) VALUES ('jira_base_url', ?), ('jira_email', ?)", site, email);
  return db;
}

// routes: { 'GET /path' | 'POST /path' | '/path': body | { __status, __body } | (entry) => body }. Read live, so a test can change it mid-way.
// Every request is logged as { method, path, query, body, auth, redirect, contentType }. A POST that answers a body answers 201.
export function jiraFetch(routes = {}, log = []) {
  return async (url, init) => {
    const table = { '/rest/api/3/myself': ME, '/rest/api/3/search/jql': { issues: [] }, ...routes };
    const u = new URL(url);
    const entry = { method: init.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body: init.body ? JSON.parse(init.body) : null, auth: init.headers.authorization, redirect: init.redirect, contentType: init.headers['content-type'] ?? null };
    log.push(entry);
    let r = table[`${init.method} ${u.pathname}`] ?? table[u.pathname];
    if (typeof r === 'function') r = await r(entry);
    if (r === undefined) return reply({ errorMessages: [`unstubbed ${init.method} ${u.pathname}`] }, { status: 404 });
    if (r && r.__status) return reply(r.__body ?? {}, { status: r.__status });
    return reply(r, { status: init.method === 'POST' ? 201 : 200 });
  };
}

export const PROJECT = { issueTypes: [
  { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
  { id: '10001', name: 'Task', subtask: false, hierarchyLevel: 0 },
  { id: '10002', name: 'Story', subtask: false, hierarchyLevel: 0 },
  { id: '10003', name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
] };
export const parentIssue = (key, typeName = 'Story', subtask = false) => ({ key, fields: { issuetype: { id: '10002', name: typeName, subtask }, project: { key: key.split('-')[0] } } });

// AC-10 is a Story, AC-20 an Epic, AC-30 a Jira sub-task. The POST makes AC-900, AC-901... (next.n counts up on each success).
export function standardRoutes(next = { n: 900 }) {
  return {
    'GET /rest/api/3/issue/AC-10': parentIssue('AC-10', 'Story'),
    'GET /rest/api/3/issue/AC-20': parentIssue('AC-20', 'Epic'),
    'GET /rest/api/3/issue/AC-30': parentIssue('AC-30', 'Sub-task', true),
    'GET /rest/api/3/project/AC': PROJECT,
    'POST /rest/api/3/issue': () => ({ id: String(next.n), key: `AC-${next.n++}` }),
  };
}

// An issue as the assigned-to-me search returns it.
export const issueRow = (key, over = {}) => ({ key, fields: { summary: `Summary ${key}`, description: null, status: { name: 'To Do', statusCategory: { key: 'new' } }, priority: { name: 'Medium' },
  issuetype: { name: 'Sub-task' }, labels: [], assignee: ME, updated: '2026-12-01T10:00:00.000+0000', ...over } });
