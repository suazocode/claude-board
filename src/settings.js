import { all, get, run } from './db.js';

// Every key the app knows, with its default. Unknown keys are refused so a typo cannot create a silent setting.
export const SETTING_DEFAULTS = {
  claude_bin: '',          // absolute path to the claude CLI; '' until set (Settings page detects candidates)
  default_model: 'sonnet', // used when an agent and its reporting line name no model
  git_root: '',            // '' = config.gitRoot (~/Developer/git)
  watcher_sync: '0',       // '1' re-enables the Slack watcher ticket source
  use_slack: '1',          // the tools the board reads: '1' on, '0' off. Off stops the polling and hides the tool; its token and tickets stay
  use_teams: '0',          // Teams is read through Claude, and each check is a model call, so it starts off
  use_gmail: '0',
  gmail_source: 'code',             // code (IMAP with a Google app password, no tokens) | claude (Claude's Gmail connection, a model call per check)
  gmail_email: '',                  // the address that app password belongs to; written by the app, never the UI
  gmail_poll_min: '5',              // minutes between Gmail checks by code (1–60)
  use_jira: '1',
  use_monday: '0',
  slack_source: 'auto',             // auto (token if set, else Claude) | claude | token. On or off is use_slack: a stored 'off' from an older version is read as 'auto'
  slack_claude_poll_min: '120',     // minutes between Claude-connection polls (15-720): each one is a model call
  slack_claude_last: '',            // when the Claude source last finished a poll; written by the app, never the UI
  slack_poll_min: '2',              // minutes between Slack inbox polls (1–30)
  slack_mention_days: '7',          // how far back channel mentions are searched (1–30)
  comms_poll_min: '120',            // minutes between Teams checks, and Gmail checks when Claude does them (15–720)
  comms_days: '7',                  // how far back the Teams and Gmail checks look (1–30)
  teams_last: '',                   // when each was last checked; written by the app, never the UI
  gmail_last: '',
  slack_owner_id: '',               // Slack user id the cached inbox belongs to; written by the app, never the UI
  jira_email: '',                   // Atlassian account email for Basic auth with the Keychain token
  jira_poll_min: '5',               // minutes between Jira syncs (1–60)
  jira_team: '',                    // the Jira Team (field customfield_10001) this person works in, by name; '' = not chosen
  jira_sprints: '[]',               // JSON [{id, name}]: the sprints followed, so the board can filter by them
  jira_base_url: 'https://accelins.atlassian.net', // Jira key chips link to <this>/browse/KEY; '' = no links
  monday_boards: '[]',              // JSON [{id, name}]: the monday.com boards whose items assigned to me are synced
  monday_poll_min: '15',            // minutes between monday.com syncs (1–60); each is one or two calls, and a free plan allows 200 a day
  run_budget_usd: '',      // per-run cap when neither the ticket nor the agent sets one; '' = none, and none is the default
  run_publish: '1',        // '1' lets agents push branches and open PRs when the ticket calls for it; '0' tells them to stop and report. Messages are not covered: they always ask first
  run_idle_min: '20',      // a run is stopped after this many minutes with no output at all; '0' = off
  run_timeout_min: '240',  // a run is stopped after this many minutes however busy it is: the ceiling; '0' = no limit
  delegate_max_depth: '3',          // levels in a delegation chain, root included (1 = no delegation possible)
  delegate_max_children: '5',       // child runs one run may start; '0' switches delegation off
  delegate_chain_budget_usd: '',    // cap on the whole chain's spend; '' or 0 = none, and none is the default
  fable_requests: '1',              // '1' lets agents ask to run on Fable (every use still needs Chris's click); '0' makes the tool refuse
  subtask_proposals: '1',           // '1' lets agents propose splitting a ticket into subtasks (Chris approves every split); '0' makes the tool refuse
  parallel_runs: '3',               // subtask runs that go at once (1 to 8); the rest of Run all waits in a queue
  links_pr_poll_min: '10',          // minutes between PR state refreshes (0 = off, max 120)
};

// A value the app no longer offers is read as its replacement, so an old stored value never reaches the API, the hub or the Settings page.
const READ_AS = { slack_source: (v) => (v === 'off' ? 'auto' : v) };
const read = (key, value) => (Object.hasOwn(READ_AS, key) ? READ_AS[key](value) : value);

export function getSetting(db, key) {
  const r = get(db, 'SELECT value FROM settings WHERE key = ?', key);
  return read(key, r ? r.value : (SETTING_DEFAULTS[key] ?? ''));
}

export function getSettings(db) {
  const out = { ...SETTING_DEFAULTS };
  for (const r of all(db, 'SELECT key, value FROM settings')) if (r.key in SETTING_DEFAULTS) out[r.key] = read(r.key, r.value);
  return out;
}

export function setSetting(db, key, value) {
  if (!(key in SETTING_DEFAULTS)) throw new Error(`unknown setting ${key}`);
  run(db, 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value ?? ''));
}
