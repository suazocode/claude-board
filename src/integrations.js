// The list at the top of Settings: every tool the board can read, and how each stands right now. Nothing here calls out.
//   off          not connected, or switched off (has_login says a key is still saved)
//   needs_setup  switched on, but something is missing; `detail` says what
//   unchecked    read through Claude, and not checked since the app started
//   connected | error   from its last check
import { getSettings } from './settings.js';

const list = (s) => { try { const l = JSON.parse(s || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };

export function integrations({ db, inbox = null, comms = {}, jira = null, monday = null }) {
  const s = getSettings(db);
  const row = (id, { via = 'code', login = false, missing = '', account = '', error = '', checked = null }) => {
    const on = s[`use_${id}`] === '1';
    const state = !on ? 'off' : missing ? 'needs_setup' : error ? 'error' : via === 'claude' && !checked ? 'unchecked' : 'connected';
    return { id, on, state, via, has_login: login, account: account || '', detail: state === 'needs_setup' ? missing : state === 'error' ? error : '', checked_at: checked };
  };
  const out = [];
  if (inbox) {
    const m = inbox.summary(), token = inbox.secretsInfo().slack_token, claude = s.slack_source === 'claude' || (s.slack_source === 'auto' && !token.set);
    out.push(row('slack', { via: claude ? 'claude' : 'code', login: token.set, missing: !claude && !token.set ? 'Add a Slack token' : '', account: m.user?.name, error: m.last_error, checked: m.fetched_at }));
  }
  if (comms.teams) { const m = comms.teams.summary(); out.push(row('teams', { via: 'claude', account: m.user, error: m.last_error, checked: m.fetched_at })); }
  if (comms.gmail) {
    const m = comms.gmail.summary(), claude = m.source === 'claude';
    out.push(row('gmail', { via: claude ? 'claude' : 'code', login: !!comms.gmail.secretsInfo?.().gmail_password.set, missing: m.configured ? '' : m.last_error || 'Add an app password', account: m.user, error: m.last_error, checked: m.fetched_at }));
  }
  if (jira) {
    const m = jira.summary(), token = jira.secretsInfo().jira_token;
    out.push(row('jira', { login: token.set, missing: !s.jira_base_url ? 'Add your Jira site' : !s.jira_email ? 'Add your email' : !token.set ? m.last_error || 'Add an API token' : '', account: token.user?.displayName, error: m.last_error, checked: m.last_sync ?? null }));
  }
  if (monday) {
    const m = monday.summary(), token = monday.secretsInfo().monday_token;
    out.push(row('monday', { login: token.set, missing: !token.set ? m.last_error || 'Add an API token' : !list(s.monday_boards).length ? 'Pick at least one board' : '', account: token.user?.name, error: m.last_error, checked: m.last_sync ?? null }));
  }
  return out;
}
