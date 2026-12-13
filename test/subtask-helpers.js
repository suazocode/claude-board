// test/subtask-helpers.js: helpers for the subtask suites.
import http from 'node:http';
import { createHandler } from '../src/http.js';
import { streamRun } from '../src/runner/sse.js';
import { get, run } from '../src/db.js';
import { JiraSync } from '../src/jira/sync.js';
import { testApp } from './helpers.js';
import { SITE, TOKEN, NOW_MS, fakeSecrets, jiraFetch } from './jira-fake.js';

export async function serve({ api, runner, db, token = '', decide = undefined }) {
  const server = http.createServer(createHandler({ api, token, ...(decide ? { decide } : {}), onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }), delegateAuth: (t) => runner.callerFor(t) }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  runner.baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { base: runner.baseUrl, close: () => new Promise((r) => server.close(r)) };
}
export const reviewer = (db) => get(db, "SELECT id FROM agents WHERE name = 'PR Reviewer'").id;
export const engineer = (db) => get(db, "SELECT id FROM agents WHERE name = 'Analytics Engineer'").id;
export const mkParent = (api, db, over = {}) => api('POST', '/api/tickets', {}, { title: 'Parent', area: 'work', agent_id: reviewer(db), status: 'in_progress', ...over });
export const item = (title, over = {}) => ({ title, body: `Do ${title}.`, agent_id: null, reason: 'because', jira: true, ...over });
export const propose = (db, ticketId, items, agentId = null) => Number(run(db, 'INSERT INTO subtask_proposals (ticket_id, run_id, agent_id, items) VALUES (?, 1, ?, ?)', ticketId, agentId, JSON.stringify(items)).lastInsertRowid);
// parentKey is the Jira key the card showed for the parent ('' for none); the server refuses a ticked item without it.
export const create = (api, id, items, parentKey) => api('POST', `/api/subtask-proposals/${id}/create`, {}, { items, ...(parentKey === undefined ? {} : { parent_key: parentKey }) });

// An app whose Jira is a JiraSync over a fake fetch. Call `await jira.poll()` once to make it see its token. `log` records every Jira request.
export function jiraApp({ routes = {}, log = [] } = {}) {
  const app = testApp({ jira: (db) => {
    run(db, "INSERT INTO settings (key, value) VALUES ('jira_base_url', ?), ('jira_email', ?)", SITE, 'chris@example.com');
    return new JiraSync({ db, secrets: fakeSecrets(TOKEN), fetchImpl: jiraFetch(routes, log), now: () => NOW_MS });
  } });
  return { ...app, log };
}
