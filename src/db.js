import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const STATUSES = ['backlog', 'in_progress', 'in_review', 'done'];
export const AREAS = ['work', 'home'];
export const SCHEMA_VERSION = 14;

// An agent's proposal to split a ticket into subtasks, and what Chris did with it. One pending row per ticket.
// items is a JSON array: { title, body, agent_id, reason, jira } and, once created, { ticket_id, jira_key, jira_error }.
export const SUBTASK_PROPOSALS_DDL = `
CREATE TABLE IF NOT EXISTS subtask_proposals (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  run_id INTEGER,                                 -- the root run that proposed (NULL for a subtask added by hand)
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'created', 'dismissed', 'cancelled')),
  items TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS subtask_proposals_ticket ON subtask_proposals (ticket_id);
CREATE UNIQUE INDEX IF NOT EXISTS subtask_proposals_one_pending ON subtask_proposals (ticket_id) WHERE status = 'pending';
`;

// An agent's request to run on a gated model (Fable), and Chris's answer. One pending row per ticket.
export const MODEL_REQUESTS_DDL = `
CREATE TABLE IF NOT EXISTS model_requests (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  run_id INTEGER,                                 -- the root run that asked
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  model TEXT NOT NULL DEFAULT 'fable' CHECK (model = 'fable'),
  reason TEXT NOT NULL,                           -- the agent's words
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'cancelled')),
  note TEXT NOT NULL DEFAULT '',                  -- Chris's note on a decision, or why it was cancelled
  from_model TEXT NOT NULL DEFAULT '',            -- the model the asking run was using
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  decided_at TEXT NOT NULL DEFAULT '',
  resumed_run_id INTEGER                          -- the run the decision started; set once, so an approval is used once
);
CREATE INDEX IF NOT EXISTS model_requests_ticket ON model_requests (ticket_id);
CREATE UNIQUE INDEX IF NOT EXISTS model_requests_one_pending ON model_requests (ticket_id) WHERE status = 'pending';
`;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT 'work',          -- work | home | both
  system_prompt TEXT NOT NULL DEFAULT '',     -- the agent's persona
  skills TEXT NOT NULL DEFAULT '[]',          -- JSON array of skill names
  default_repo TEXT NOT NULL DEFAULT '',
  emoji TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'manual',      -- manual | seed | paperclip
  source_ref TEXT NOT NULL DEFAULT '',        -- e.g. paperclip agent id
  active INTEGER NOT NULL DEFAULT 1,
  default_model TEXT NOT NULL DEFAULT '',     -- '' = inherit from reports_to; else an alias from src/models.js
  reports_to INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  allowed_tools TEXT NOT NULL DEFAULT '[]',   -- JSON array of claude tool patterns, e.g. "Bash(git *)"; [] = the CLI default
  max_budget_usd REAL,                        -- NULL = inherit the run_budget_usd setting; 0 = no cap
  permission_mode TEXT NOT NULL DEFAULT '',   -- '' = CLI default | acceptEdits | plan
  directs_only INTEGER NOT NULL DEFAULT 0,    -- 1 = no built-in tools (Bash, Edit, Write, Read...); MCP and connector tools stay
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT 'work',          -- work | home
  status TEXT NOT NULL DEFAULT 'backlog',     -- backlog | in_progress | in_review | done
  priority INTEGER NOT NULL DEFAULT 2,        -- 1 high, 2 normal, 3 low
  source TEXT NOT NULL DEFAULT 'manual',      -- manual | slack-watcher | markdown | jira | monday
  source_ref TEXT NOT NULL DEFAULT '',        -- watcher: thread ts; markdown: file#line; jira: key; monday: item id
  slack_thread_ts TEXT NOT NULL DEFAULT '',
  slack_link TEXT NOT NULL DEFAULT '',
  repo TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '',
  worktree INTEGER NOT NULL DEFAULT 0,
  worker_session_id TEXT NOT NULL DEFAULT '',
  worker_session_name TEXT NOT NULL DEFAULT '',
  watcher_status TEXT NOT NULL DEFAULT '',    -- raw status from state.json
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  model_override TEXT NOT NULL DEFAULT '',    -- '' = use the agent's resolved model
  budget_usd REAL,                           -- per-ticket cap for one run; NULL = agent's cap or the setting
  jira_key TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',            -- JSON array
  recap TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  status_locked INTEGER NOT NULL DEFAULT 0,   -- 1 = a sync may not move this ticket's status
  update_text TEXT NOT NULL DEFAULT '',       -- slice 5: what happened, where it stands (from the last run's UPDATE: block, or Chris)
  next_steps TEXT NOT NULL DEFAULT '',        -- from NEXT STEPS:, or Chris
  update_source TEXT NOT NULL DEFAULT '',     -- claude | you | '' (never set)
  update_at TEXT NOT NULL DEFAULT '',         -- UTC 'YYYY-MM-DD HH:MM:SS' the two fields last changed
  recap_structured INTEGER NOT NULL DEFAULT 1, -- 0 when the last Claude write used the final paragraph (no headings)
  jira_inbox INTEGER NOT NULL DEFAULT 0,      -- slice 6: 1 = arrived from Jira or monday.com (see source), not yet placed in a column (the "From ..." lanes)
  jira_status TEXT NOT NULL DEFAULT '',       -- Jira status name as last synced; 'not found' when the key vanished
  jira_status_category TEXT NOT NULL DEFAULT '', -- new | indeterminate | done
  jira_assignee TEXT NOT NULL DEFAULT '',     -- '' = Chris (or never synced); otherwise the display name it moved to
  jira_type TEXT NOT NULL DEFAULT '',         -- issue type name
  jira_updated TEXT NOT NULL DEFAULT '',      -- Jira's updated time, sqlite UTC shape; drives the comment refresh
  jira_comment TEXT NOT NULL DEFAULT '',      -- latest comment as text
  jira_comment_by TEXT NOT NULL DEFAULT '',
  jira_comment_at TEXT NOT NULL DEFAULT '',
  jira_synced_at TEXT NOT NULL DEFAULT '',
  jira_tracked INTEGER NOT NULL DEFAULT 0,    -- v9: imported by key, kept by the sync even when it is not assigned to me
  jira_team TEXT NOT NULL DEFAULT '',         -- v9: Jira Team field name
  jira_sprint TEXT NOT NULL DEFAULT '',       -- v9: current sprint name
  monday_url TEXT NOT NULL DEFAULT '',        -- v14: the item's page on monday.com
  monday_board TEXT NOT NULL DEFAULT '',      -- board name
  monday_status TEXT NOT NULL DEFAULT '',     -- status label as last synced; 'not found', 'archived' or 'deleted' when the item is gone
  monday_done INTEGER NOT NULL DEFAULT 0,     -- 1 = that status counts as done on the monday.com board
  monday_assignee TEXT NOT NULL DEFAULT '',   -- '' = Chris; otherwise the names it moved to, or 'unassigned'
  monday_updated TEXT NOT NULL DEFAULT '',    -- monday.com's updated time, sqlite UTC shape; drives the comment refresh
  monday_comment TEXT NOT NULL DEFAULT '',    -- latest update as text
  monday_comment_by TEXT NOT NULL DEFAULT '',
  monday_comment_at TEXT NOT NULL DEFAULT '',
  monday_synced_at TEXT NOT NULL DEFAULT '',
  archived_at TEXT NOT NULL DEFAULT '',       -- v11: UTC 'YYYY-MM-DD HH:MM:SS' it was archived from Done; '' = not archived. Cleared when the status leaves Done
  parent_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL, -- v13: the ticket this is a subtask of. Depth is one: a subtask has no subtasks (enforced in src/subtasks.js)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS tickets_source_ref ON tickets(source, source_ref) WHERE source_ref <> '';
CREATE INDEX IF NOT EXISTS tickets_parent ON tickets(parent_id);

CREATE TABLE IF NOT EXISTS ticket_events (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                         -- created | status | assigned | recap | run | sync | note
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ticket_events_ticket ON ticket_events(ticket_id);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  parent_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,   -- slice 4 delegation
  root_run_id INTEGER,                        -- top run of a delegation chain (a root run points at itself)
  depth INTEGER NOT NULL DEFAULT 0,           -- 0 = started by Chris; +1 per delegation
  task TEXT NOT NULL DEFAULT '',              -- the task text the parent handed over (child runs only)
  session_id TEXT NOT NULL DEFAULT '',        -- claude session, resumed by later runs for the same ticket + agent
  model TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',     -- running | done | failed | stopped
  prompt TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  cwd TEXT NOT NULL DEFAULT '',
  cost_usd REAL,
  budget_usd REAL,                            -- the --max-budget-usd cap the run was given (NULL = none); counts in chain spend when no cost came back
  exit_code INTEGER,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS runs_ticket ON runs(ticket_id);
CREATE INDEX IF NOT EXISTS runs_parent ON runs(parent_run_id);
CREATE INDEX IF NOT EXISTS runs_root ON runs(root_run_id);

CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author TEXT NOT NULL,                       -- you | claude | system
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,
  run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS comments_ticket ON comments(ticket_id);

CREATE TABLE IF NOT EXISTS skills (
  name TEXT PRIMARY KEY,
  description TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'scan'         -- scan | manual
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS slack_inbox (
  channel TEXT NOT NULL,
  ts TEXT NOT NULL,
  thread_ts TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,                         -- mention (earlier versions also stored dm; those rows are deleted)
  author_id TEXT NOT NULL DEFAULT '',
  author_name TEXT NOT NULL DEFAULT '',
  channel_name TEXT NOT NULL DEFAULT '',      -- channel name; '' only on rows from earlier versions
  text TEXT NOT NULL DEFAULT '',
  permalink TEXT NOT NULL DEFAULT '',
  posted_at TEXT NOT NULL,                    -- UTC 'YYYY-MM-DD HH:MM:SS' from ts
  fetched_at TEXT NOT NULL,
  replied_at TEXT,                            -- Chris answered in Slack
  dismissed_at TEXT,                          -- Chris pressed Done on the home page
  PRIMARY KEY (channel, ts)
);

CREATE TABLE IF NOT EXISTS jira_dismissed (
  key TEXT PRIMARY KEY,                       -- a Jira key Chris deleted from the board; the sync does not re-import it
  dismissed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS comms_inbox (        -- v14: Teams and Gmail messages waiting for a reply (src/comms/inbox.js)
  tool TEXT NOT NULL,                           -- teams | gmail
  item_id TEXT NOT NULL,                        -- the message's id in that tool
  place TEXT NOT NULL DEFAULT '',               -- team and channel, or the subject
  author_name TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  permalink TEXT NOT NULL DEFAULT '',
  posted_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  answered_at TEXT,                             -- no longer listed as waiting
  dismissed_at TEXT,                            -- Chris pressed Done on the home page
  PRIMARY KEY (tool, item_id)
);

CREATE TABLE IF NOT EXISTS monday_dismissed (   -- v14: the same for monday.com items
  item_id TEXT PRIMARY KEY,
  dismissed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_files (          -- v7: one row per Claude Code transcript file we have read
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL DEFAULT 0,
  mtime_ms INTEGER NOT NULL DEFAULT 0,
  offset INTEGER NOT NULL DEFAULT 0,              -- bytes already parsed; transcripts are append-only
  scanned_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS claude_calls (         -- v7: one row per API call found in the transcripts
  key TEXT PRIMARY KEY,                           -- message.id + ':' + requestId (a call is written once per content block)
  file TEXT NOT NULL,
  ts TEXT NOT NULL,                               -- ISO timestamp from the transcript
  day TEXT NOT NULL,                              -- local date YYYY-MM-DD
  model TEXT NOT NULL,
  project TEXT NOT NULL DEFAULT '',               -- the session's cwd
  session_id TEXT NOT NULL DEFAULT '',
  input INTEGER NOT NULL DEFAULT 0,
  cache_write_5m INTEGER NOT NULL DEFAULT 0,
  cache_write_1h INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cost REAL                                       -- NULL = model not priced
);
CREATE INDEX IF NOT EXISTS claude_calls_day ON claude_calls (day);
CREATE INDEX IF NOT EXISTS claude_calls_file ON claude_calls (file);
CREATE TABLE IF NOT EXISTS links (               -- v10: typed links on a ticket
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                             -- jira | pr | test | doc | file | url | note
  ref TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',                 -- pr: open|draft|merged|closed; test: pass|fail|pending; else ''
  detail TEXT NOT NULL DEFAULT '{}',              -- JSON: PR review and checks, last error
  source TEXT NOT NULL DEFAULT 'you',             -- you | auto | claude
  checked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (ticket_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS links_ticket ON links (ticket_id);
CREATE INDEX IF NOT EXISTS links_open_prs ON links (kind, state);
CREATE TABLE IF NOT EXISTS link_dismissed (       -- v10: a link deleted by hand; the recap scanner does not add it back
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  PRIMARY KEY (ticket_id, kind, ref)
);
${MODEL_REQUESTS_DDL}${SUBTASK_PROPOSALS_DDL}`;

const hasTable = (db, t) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
const needsRename = (db) => hasTable(db, 'personas') && !hasTable(db, 'agents');
const columns = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);

// Brings any older database up to this schema. Every step is guarded, so it is safe to run on every open.
// SQLite rewrites the foreign key in tickets when personas is renamed (legacy_alter_table is off by default).
export function migrate(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (needsRename(db)) db.exec('ALTER TABLE personas RENAME TO agents');
    if (hasTable(db, 'tickets') && columns(db, 'tickets').includes('persona_id')) db.exec('ALTER TABLE tickets RENAME COLUMN persona_id TO agent_id');
    if (hasTable(db, 'agents')) {
      const c = columns(db, 'agents');
      if (!c.includes('default_model')) db.exec("ALTER TABLE agents ADD COLUMN default_model TEXT NOT NULL DEFAULT ''");
      if (!c.includes('reports_to')) db.exec('ALTER TABLE agents ADD COLUMN reports_to INTEGER REFERENCES agents(id) ON DELETE SET NULL');
      if (!c.includes('allowed_tools')) db.exec("ALTER TABLE agents ADD COLUMN allowed_tools TEXT NOT NULL DEFAULT '[]'");
      if (!c.includes('max_budget_usd')) db.exec('ALTER TABLE agents ADD COLUMN max_budget_usd REAL');
    }
    if (hasTable(db, 'agents') && !columns(db, 'agents').includes('directs_only')) db.exec('ALTER TABLE agents ADD COLUMN directs_only INTEGER NOT NULL DEFAULT 0'); // v8
    if (hasTable(db, 'tickets') && columns(db, 'tickets').includes('status')) db.exec("UPDATE tickets SET status = 'in_review' WHERE status = 'waiting_on_chris'"); // v8: the column is now In Review
    if (hasTable(db, 'tickets') && !columns(db, 'tickets').includes('model_override')) db.exec("ALTER TABLE tickets ADD COLUMN model_override TEXT NOT NULL DEFAULT ''");
    if (hasTable(db, 'agents') && !columns(db, 'agents').includes('permission_mode')) db.exec("ALTER TABLE agents ADD COLUMN permission_mode TEXT NOT NULL DEFAULT ''");
    if (hasTable(db, 'tickets') && !columns(db, 'tickets').includes('budget_usd')) db.exec('ALTER TABLE tickets ADD COLUMN budget_usd REAL');
    if (hasTable(db, 'runs')) {
      const c = columns(db, 'runs');
      if (!c.includes('root_run_id')) db.exec('ALTER TABLE runs ADD COLUMN root_run_id INTEGER');
      if (!c.includes('depth')) db.exec('ALTER TABLE runs ADD COLUMN depth INTEGER NOT NULL DEFAULT 0');
      if (!c.includes('task')) db.exec("ALTER TABLE runs ADD COLUMN task TEXT NOT NULL DEFAULT ''");
      if (!c.includes('budget_usd')) db.exec('ALTER TABLE runs ADD COLUMN budget_usd REAL');
      db.exec('UPDATE runs SET root_run_id = id WHERE root_run_id IS NULL AND parent_run_id IS NULL');
    }
    if (hasTable(db, 'tickets')) {
      const c = columns(db, 'tickets');
      const fresh = !c.includes('update_text');
      if (fresh) db.exec("ALTER TABLE tickets ADD COLUMN update_text TEXT NOT NULL DEFAULT ''");
      if (!c.includes('next_steps')) db.exec("ALTER TABLE tickets ADD COLUMN next_steps TEXT NOT NULL DEFAULT ''");
      if (!c.includes('update_source')) db.exec("ALTER TABLE tickets ADD COLUMN update_source TEXT NOT NULL DEFAULT ''");
      if (!c.includes('update_at')) db.exec("ALTER TABLE tickets ADD COLUMN update_at TEXT NOT NULL DEFAULT ''");
      if (!c.includes('recap_structured')) db.exec('ALTER TABLE tickets ADD COLUMN recap_structured INTEGER NOT NULL DEFAULT 1');
      // One-off: the free-text recap becomes the update, marked as Chris's words. Only when the column was just added.
      if (fresh && c.includes('recap')) db.exec("UPDATE tickets SET update_text = recap, update_source = 'you', update_at = updated_at WHERE recap <> ''");
    }
    if (hasTable(db, 'tickets')) {
      const c = columns(db, 'tickets');
      const add = (name, ddl) => { if (!c.includes(name)) db.exec(`ALTER TABLE tickets ADD COLUMN ${name} ${ddl}`); };
      add('jira_inbox', 'INTEGER NOT NULL DEFAULT 0');
      add('jira_tracked', 'INTEGER NOT NULL DEFAULT 0'); // v9: imported by key (an epic that is not assigned to me); the sync keeps it
      add('jira_team', "TEXT NOT NULL DEFAULT ''");       // v9: the issue's Team field (customfield_10001)
      add('jira_sprint', "TEXT NOT NULL DEFAULT ''");     // v9: the issue's current sprint name (customfield_10020)
      add('archived_at', "TEXT NOT NULL DEFAULT ''");   // v11: archived from Done; the board and Home skip it
      add('parent_id', 'INTEGER REFERENCES tickets(id) ON DELETE SET NULL'); // v13: SQLite allows a REFERENCES column here because its default is NULL
      for (const n of ['jira_status', 'jira_status_category', 'jira_assignee', 'jira_type', 'jira_updated', 'jira_comment', 'jira_comment_by', 'jira_comment_at', 'jira_synced_at']) add(n, "TEXT NOT NULL DEFAULT ''");
      for (const n of ['monday_url', 'monday_board', 'monday_status', 'monday_assignee', 'monday_updated', 'monday_comment', 'monday_comment_by', 'monday_comment_at', 'monday_synced_at']) add(n, "TEXT NOT NULL DEFAULT ''"); // v14
      add('monday_done', 'INTEGER NOT NULL DEFAULT 0'); // v14
    }
    db.exec(`
CREATE TABLE IF NOT EXISTS watches (               -- v9: a check the board runs for a parked run, then resumes its session
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  agent_id INTEGER REFERENCES agents(id) ON DELETE SET NULL,   -- the agent whose session is resumed
  run_id INTEGER,                                              -- the root run that parked
  description TEXT NOT NULL,                                   -- what is being waited for, in the agent's words
  command TEXT NOT NULL,                                       -- read-only check; exit 0 = done
  every_s INTEGER NOT NULL DEFAULT 120,
  state TEXT NOT NULL DEFAULT 'waiting',                       -- waiting | passed | expired | cancelled | error
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deadline_at TEXT NOT NULL,
  last_checked_at TEXT NOT NULL DEFAULT '',
  checks INTEGER NOT NULL DEFAULT 0,
  last_output TEXT NOT NULL DEFAULT '',
  ended_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS watches_state ON watches (state);
`); // v9
    if (hasTable(db, 'settings')) db.exec("UPDATE settings SET value = '240' WHERE key = 'run_timeout_min' AND value = '30'"); // v9: the hard limit is now a ceiling, not the working limit
    db.exec('CREATE TABLE IF NOT EXISTS jira_dismissed (key TEXT PRIMARY KEY, dismissed_at TEXT NOT NULL)'); // v6 as well
    db.exec(`
CREATE TABLE IF NOT EXISTS usage_files (          -- v7: one row per Claude Code transcript file we have read
  path TEXT PRIMARY KEY,
  size INTEGER NOT NULL DEFAULT 0,
  mtime_ms INTEGER NOT NULL DEFAULT 0,
  offset INTEGER NOT NULL DEFAULT 0,              -- bytes already parsed; transcripts are append-only
  scanned_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS claude_calls (         -- v7: one row per API call found in the transcripts
  key TEXT PRIMARY KEY,                           -- message.id + ':' + requestId (a call is written once per content block)
  file TEXT NOT NULL,
  ts TEXT NOT NULL,                               -- ISO timestamp from the transcript
  day TEXT NOT NULL,                              -- local date YYYY-MM-DD
  model TEXT NOT NULL,
  project TEXT NOT NULL DEFAULT '',               -- the session's cwd
  session_id TEXT NOT NULL DEFAULT '',
  input INTEGER NOT NULL DEFAULT 0,
  cache_write_5m INTEGER NOT NULL DEFAULT 0,
  cache_write_1h INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cost REAL                                       -- NULL = model not priced
);
CREATE INDEX IF NOT EXISTS claude_calls_day ON claude_calls (day);
CREATE INDEX IF NOT EXISTS claude_calls_file ON claude_calls (file);
`); // v7
    db.exec(`
CREATE TABLE IF NOT EXISTS links (               -- v10: typed links on a ticket
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                             -- jira | pr | test | doc | file | url | note
  ref TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',                 -- pr: open|draft|merged|closed; test: pass|fail|pending; else ''
  detail TEXT NOT NULL DEFAULT '{}',              -- JSON: PR review and checks, last error
  source TEXT NOT NULL DEFAULT 'you',             -- you | auto | claude
  checked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (ticket_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS links_ticket ON links (ticket_id);
CREATE INDEX IF NOT EXISTS links_open_prs ON links (kind, state);
CREATE TABLE IF NOT EXISTS link_dismissed (       -- v10: a link deleted by hand; the recap scanner does not add it back
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  PRIMARY KEY (ticket_id, kind, ref)
);
`); // v10
    db.exec(MODEL_REQUESTS_DDL); // v12: Fable requests: the same statements SCHEMA runs, so an older file gains the table and its indexes
    db.exec(SUBTASK_PROPOSALS_DDL); // v13: the same statements SCHEMA runs; the tickets_parent index comes from SCHEMA, which runs after migrate
    // Never lower the version: a database written by newer code keeps its number.
    if (db.prepare('PRAGMA user_version').get().user_version < SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function initDb(db) {
  migrate(db);
  db.exec(SCHEMA);
}

export function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath, { timeout: 5000 });
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  // Before any migration raises user_version, keep a copy the previous code can still open. VACUUM INTO is WAL-safe.
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (dbPath !== ':memory:' && version < SCHEMA_VERSION && hasTable(db, 'tickets')) {
    const bak = `${dbPath}.pre-v${SCHEMA_VERSION}.bak`;
    // Written to a temp name then renamed, so a copy that died halfway can never pass for the backup.
    if (!fs.existsSync(bak)) { const tmp = `${bak}.tmp`; try { fs.unlinkSync(tmp); } catch { /* none */ } db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`); fs.renameSync(tmp, bak); }
  }
  initDb(db);
  return db;
}

// Small helpers so the rest of the code reads plainly.
// UTC 'YYYY-MM-DD HH:MM:SS', the shape SQLite's datetime('now') writes.
export const sqlNow = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

export function all(db, sql, ...params) { return db.prepare(sql).all(...params); }
export function get(db, sql, ...params) { return db.prepare(sql).get(...params); }
export function run(db, sql, ...params) { return db.prepare(sql).run(...params); }

export function addEvent(db, ticketId, kind, detail = '') {
  run(db, 'INSERT INTO ticket_events (ticket_id, kind, detail) VALUES (?, ?, ?)', ticketId, kind, detail);
}

export function touch(db, table, id) {
  run(db, `UPDATE ${table} SET updated_at = datetime('now') WHERE id = ?`, id);
}

export function parseRow(row) {
  if (!row) return row;
  const out = { ...row };
  for (const k of ['skills', 'tags', 'allowed_tools']) if (typeof out[k] === 'string') { try { out[k] = JSON.parse(out[k]); } catch { out[k] = []; } }
  for (const k of ['worktree', 'status_locked', 'active', 'jira_inbox', 'directs_only', 'jira_tracked']) if (k in out) out[k] = !!out[k];
  if ('archived_at' in out) out.archived = !!out.archived_at; // the flag the board and the drawer read; archived_at keeps the time
  return out;
}
