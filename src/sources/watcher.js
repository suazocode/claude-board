// Read-only view of the Slack task watcher's state.json. Never writes to it.
import fs from 'node:fs';
import { all, get, run, addEvent, touch } from '../db.js';
import { clearArchive } from '../archive.js';

const JIRA_RE = /\bAC-\d+\b/i;

// watcher status -> board status
export const STATUS_MAP = {
  starting: 'backlog',
  awaiting_repo: 'in_review',
  running: 'in_progress',
  done: 'done',
  failed: 'in_review',
};

export function readWatcherState(statePath) {
  if (!fs.existsSync(statePath)) return null;
  return JSON.parse(fs.readFileSync(statePath, 'utf8'));
}

export function threadLink(state, ts) {
  const base = state.workspace_url;
  if (!base) return '';
  return `${base}/archives/${state.channel_id}/p${ts.replace('.', '')}`;
}

function titleOf(text, sessionName) {
  if (sessionName) return sessionName;
  const first = (text || '').split('\n').find((l) => l.trim()) || 'Untitled Slack task';
  return first.replace(/^\*+|\*+$/g, '').trim().slice(0, 90);
}

// Only used the first time a thread is seen; after that the area is Chris's to change.
export function guessArea(text) {
  const t = text || '';
  if (/^\s*\*?personal\b/i.test(t)) return 'home';
  if (/\b(shelfline|trading tool|portfolio|second brain|obsidian)\b/i.test(t)) return 'home';
  return 'work';
}

// Turn one state.json thread into the shape of a board ticket.
export function threadToTicket(state, ts, th) {
  const text = th.text || '';
  const jira = text.match(JIRA_RE);
  return {
    title: titleOf(text, th.session_name),
    body: text,
    area: guessArea(text),
    status: STATUS_MAP[th.status] || 'backlog',
    source: 'slack-watcher',
    source_ref: ts,
    slack_thread_ts: ts,
    slack_link: threadLink(state, ts),
    repo: th.repo || '',
    cwd: th.cwd || '',
    worktree: th.worktree ? 1 : 0,
    worker_session_id: th.session_id || '',
    worker_session_name: th.session_name || '',
    watcher_status: th.status || '',
    jira_key: jira ? jira[0].toUpperCase() : '',
    created_at: new Date(Number(ts.split('.')[0]) * 1000).toISOString().replace('T', ' ').slice(0, 19),
  };
}

// Upsert every thread as a ticket. Fields the watcher owns are refreshed on each sync;
// title, area, agent, recap, tags and a locked status are left as Chris set them.
export function syncWatcher(db, statePath) {
  const state = readWatcherState(statePath);
  if (!state) return { ok: false, reason: `no state file at ${statePath}`, created: 0, updated: 0 };
  let created = 0, updated = 0;
  const entries = Object.entries(state.threads || {}).sort((a, b) => Number(a[0]) - Number(b[0]));
  for (const [ts, th] of entries) {
    const t = threadToTicket(state, ts, th);
    const existing = get(db, "SELECT * FROM tickets WHERE source = 'slack-watcher' AND source_ref = ?", ts);
    if (!existing) {
      const r = run(db, `INSERT INTO tickets (title, body, area, status, source, source_ref, slack_thread_ts, slack_link,
        repo, cwd, worktree, worker_session_id, worker_session_name, watcher_status, jira_key, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        t.title, t.body, t.area, t.status, t.source, t.source_ref, t.slack_thread_ts, t.slack_link,
        t.repo, t.cwd, t.worktree, t.worker_session_id, t.worker_session_name, t.watcher_status, t.jira_key, t.created_at);
      addEvent(db, r.lastInsertRowid, 'sync', `imported from slack-watcher thread ${ts} (watcher status ${t.watcher_status})`);
      created++;
      continue;
    }
    const changes = [];
    const fields = ['repo', 'cwd', 'worktree', 'worker_session_id', 'worker_session_name', 'watcher_status', 'slack_link'];
    for (const f of fields) if ((existing[f] ?? '') !== t[f]) changes.push(f);
    if (!existing.jira_key && t.jira_key) changes.push('jira_key');
    const statusMoves = !existing.status_locked && existing.status !== t.status;
    if (!changes.length && !statusMoves) continue;
    run(db, `UPDATE tickets SET repo=?, cwd=?, worktree=?, worker_session_id=?, worker_session_name=?, watcher_status=?, slack_link=?,
      jira_key = CASE WHEN jira_key = '' THEN ? ELSE jira_key END,
      status = CASE WHEN status_locked = 1 THEN status ELSE ? END, updated_at = datetime('now') WHERE id = ?`,
      t.repo, t.cwd, t.worktree, t.worker_session_id, t.worker_session_name, t.watcher_status, t.slack_link, t.jira_key, t.status, existing.id);
    if (statusMoves) addEvent(db, existing.id, 'status', `${existing.status} -> ${t.status} (watcher status ${t.watcher_status})`);
    if (statusMoves && t.status !== 'done') clearArchive(db, existing.id); // reopened by the watcher: an open ticket is never hidden
    if (changes.length) addEvent(db, existing.id, 'sync', `watcher fields refreshed: ${changes.join(', ')}`);
    updated++;
  }
  run(db, "INSERT INTO settings (key, value) VALUES ('last_watcher_sync', datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  return { ok: true, created, updated, threads: entries.length, channel_id: state.channel_id };
}

export function watcherSummary(db) {
  const last = get(db, "SELECT value FROM settings WHERE key = 'last_watcher_sync'");
  const counts = all(db, "SELECT watcher_status AS s, COUNT(*) AS n FROM tickets WHERE source = 'slack-watcher' GROUP BY watcher_status");
  return { last_sync: last?.value || null, by_watcher_status: Object.fromEntries(counts.map((r) => [r.s, r.n])) };
}
