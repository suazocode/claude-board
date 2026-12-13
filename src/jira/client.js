export class JiraError extends Error {
  constructor(message, { status = 0, retryAfter = 0, code = '' } = {}) { super(message); this.status = status; this.retryAfter = retryAfter; this.code = code; }
}

// One connection to one Jira Cloud site: Basic auth (email:token), every request on the site's origin, redirects refused, a 20 second
// timeout, the token redacted from every error. Not exported: makeJiraClient hands out GET only and makeJiraCreator one fixed POST,
// so no caller can reach a general write.
function makeTransport({ baseUrl, email, token, fetchImpl = fetch }) {
  let origin;
  try { const u = new URL(baseUrl); if (u.protocol !== 'https:') throw 0; origin = u.origin; } catch { throw new Error('jira site must be an https:// URL'); }
  if (typeof email !== 'string' || !email.includes('@')) throw new Error('jira email required');
  if (typeof token !== 'string' || token.length < 8 || !/^[\x21-\x7e]+$/.test(token)) throw new Error('jira token must be at least 8 printable characters without spaces');
  const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
  const redact = (s) => String(s).split(token).join('[redacted]');
  return async function send(method, path, query = {}, body = undefined) {
    if (typeof path !== 'string' || !path.startsWith('/')) throw new JiraError('jira path must start with /');
    const url = new URL(path, origin); // '//evil.example/x' resolves to another origin and is refused below
    if (url.origin !== origin) throw new JiraError('refusing to leave the jira site');
    for (const [k, v] of Object.entries(query)) if (v != null && v !== '') url.searchParams.set(k, String(v));
    const headers = { authorization: auth, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
    let res;
    try { res = await fetchImpl(url, { method, redirect: 'error', headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) }); }
    catch (e) { throw new JiraError(`jira unreachable: ${redact(e.cause?.code || e.message)}`); }
    if (res.status === 429) throw new JiraError('jira rate limit', { status: 429, retryAfter: Math.min(Math.max(Number(res.headers.get('retry-after')) || 60, 1), 3600) });
    if (!res.ok) {
      let detail = '';
      try { const b = await res.json(); detail = [...(b.errorMessages || []), ...Object.values(b.errors || {})].map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('; '); } catch { /* no body */ }
      throw new JiraError(`jira http ${res.status}${detail ? `: ${redact(detail)}` : ''}`, { status: res.status, code: res.status === 401 || res.status === 403 ? 'auth' : '' });
    }
    try { return await res.json(); } catch { throw new JiraError('jira sent non-JSON'); }
  };
}

// get(path, query) against one Jira Cloud site. GET only.
export function makeJiraClient(opts) {
  const send = makeTransport(opts);
  return (path, query = {}) => send('GET', path, query);
}

const KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const isEpicType = (t) => String(t?.name ?? '').toLowerCase() === 'epic' || t?.hierarchyLevel === 1;
// The project's everyday task type: not a sub-task, not above task level. A type called Task wins; otherwise the first one.
const standardType = (types) => { const plain = types.filter((t) => !t.subtask && !(t.hierarchyLevel > 0)); return plain.find((t) => /^task$/i.test(String(t.name))) || plain[0]; };

// Plain text as an Atlassian document: blank lines separate paragraphs, a single newline is a line break. Blank text gives null.
export function textToAdf(text) {
  const paragraphs = String(text ?? '').replace(/\r\n?/g, '\n').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  if (!paragraphs.length) return null;
  return { type: 'doc', version: 1, content: paragraphs.map((p) => ({ type: 'paragraph', content: p.split('\n').flatMap((line, i) => [...(i ? [{ type: 'hardBreak' }] : []), { type: 'text', text: line.trimEnd() }]) })) };
}

// The one write this app makes to Jira: a new issue under a parent. It cannot update, transition, comment on or delete anything: the
// only POST is to /rest/api/3/issue, on the site's own origin, with the fields built below. The type is found by Jira's `subtask` flag,
// not by name, because sites rename them. An Epic parent gets a standard task as its child; a Jira sub-task cannot be a parent.
export function makeJiraCreator(opts) {
  const send = makeTransport(opts);
  return async function createIssue({ parentKey, summary, description = '', assigneeAccountId }) {
    if (!KEY.test(String(parentKey))) throw new JiraError('the parent is not a Jira key');
    const title = String(summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 255);
    if (!title) throw new JiraError('a Jira issue needs a summary');
    if (typeof assigneeAccountId !== 'string' || !assigneeAccountId) throw new JiraError('Jira did not say who you are; sync Jira first');
    const parent = await send('GET', `/rest/api/3/issue/${encodeURIComponent(parentKey)}`, { fields: 'issuetype,project' });
    const parentType = parent.fields?.issuetype;
    const projectKey = parent.fields?.project?.key;
    if (!parentType || !projectKey) throw new JiraError(`jira did not return the type or project of ${parentKey}`);
    if (parentType.subtask) throw new JiraError('a Jira sub-task cannot have sub-tasks');
    const project = await send('GET', `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
    const types = Array.isArray(project.issueTypes) ? project.issueTypes : [];
    const epic = isEpicType(parentType);
    const kind = epic ? standardType(types) : types.find((t) => t.subtask);
    if (!kind) throw new JiraError(`project ${projectKey} has no ${epic ? 'standard task' : 'sub-task'} type`);
    const fields = { project: { key: projectKey }, parent: { key: parentKey }, issuetype: { id: String(kind.id) }, summary: title, assignee: { accountId: assigneeAccountId } };
    const doc = textToAdf(description);
    if (doc) fields.description = doc;
    const made = await send('POST', '/rest/api/3/issue', {}, { fields });
    if (!made || !KEY.test(String(made.key))) throw new JiraError('jira did not return the new issue key');
    return { key: made.key, type: kind.name || '' };
  };
}
