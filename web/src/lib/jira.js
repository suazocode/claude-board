// Base URL of the Jira site; Jira key chips link to <base>/browse/<KEY>. '' switches links off.
let base = 'https://accelins.atlassian.net';
export function setJiraBase(url) { base = String(url ?? '').replace(/\/+$/, ''); }
export function jiraBase() { return base; }
export function jiraUrl(key) { const k = String(key ?? '').trim(); return base && /^[A-Z][A-Z0-9]+-\d+$/i.test(k) ? `${base}/browse/${k.toUpperCase()}` : ''; }
