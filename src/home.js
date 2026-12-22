import { all, get, parseRow } from './db.js';
import { linkSummaries } from './links/store.js';

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isEpic = (tags) => (tags || []).some((t) => String(t).toLowerCase() === 'epic');
const RANK = { overdue: 0, today: 1, in_review: 2, in_progress: 3 };

// Today's tasks: due today or overdue (any status but done), plus everything In progress or Waiting on Chris. Tickets
// still in a From Jira or From monday.com lane are not Chris's tasks yet.
// Order: overdue, due today, waiting, in progress; then priority; then most recently updated. Epics stay on the board.
export function homeTasks(db, runner, today = localDate()) {
  const rows = all(db, `SELECT t.*, a.name AS agent_name, a.emoji AS agent_emoji,
      (SELECT r.ended_at FROM runs r WHERE r.ticket_id = t.id AND r.depth = 0 AND r.status <> 'running' ORDER BY r.id DESC LIMIT 1) AS last_run_at,
      (SELECT r.cost_usd FROM runs r WHERE r.ticket_id = t.id AND r.depth = 0 AND r.status <> 'running' ORDER BY r.id DESC LIMIT 1) AS last_run_cost,
      (SELECT COUNT(*) FROM watches w WHERE w.ticket_id = t.id AND w.state = 'waiting') AS watching,
      (SELECT COUNT(*) FROM model_requests m WHERE m.ticket_id = t.id AND m.status = 'pending') AS fable_pending
    FROM tickets t LEFT JOIN agents a ON a.id = t.agent_id
    WHERE (t.status IN ('in_progress', 'in_review') OR (t.due_date <> '' AND t.due_date <= ? AND t.status <> 'done')) AND t.jira_inbox = 0`, today).map(parseRow);
  const dueState = (t) => (t.due_date && t.due_date < today ? 'overdue' : t.due_date === today ? 'today' : 'none');
  const rank = (t) => { const d = dueState(t); return d === 'none' ? RANK[t.status] ?? 4 : RANK[d]; };
  const kept = rows.filter((t) => !isEpic(t.tags));
  const sums = linkSummaries(db, kept.map((t) => t.id));
  return kept.map((t) => ({
    id: t.id, title: t.title, status: t.status, priority: t.priority, due_date: t.due_date, due_state: dueState(t),
    agent_name: t.agent_name || '', agent_emoji: t.agent_emoji || '',
    update_text: t.update_text, next_steps: t.next_steps, update_source: t.update_source, update_at: t.update_at, recap_structured: !!t.recap_structured,
    jira_key: t.jira_key, monday_url: t.monday_url, running_run_id: runner.activeRunId(t.id), watching: t.watching || 0, fable_pending: t.fable_pending || 0, links: sums.get(t.id) || [], last_run_at: t.last_run_at, last_run_cost: t.last_run_cost, updated_at: t.updated_at,
  })).sort((a, b) => rank(a) - rank(b) || a.priority - b.priority || (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
}

// Lane tickets count only under jira_inbox and monday_inbox: the board shows them in no column.
export function homeCounts(db) {
  const n = (sql) => get(db, sql).n;
  return {
    backlog: n("SELECT COUNT(*) n FROM tickets WHERE status = 'backlog' AND jira_inbox = 0"),
    in_progress: n("SELECT COUNT(*) n FROM tickets WHERE status = 'in_progress' AND jira_inbox = 0"),
    in_review: n("SELECT COUNT(*) n FROM tickets WHERE status = 'in_review' AND jira_inbox = 0"),
    done_7d: n("SELECT COUNT(*) n FROM tickets WHERE status = 'done' AND archived_at = '' AND updated_at >= datetime('now', '-7 days')"),
    jira_inbox: n("SELECT COUNT(*) n FROM tickets WHERE jira_inbox = 1 AND source <> 'monday'"),
    monday_inbox: n("SELECT COUNT(*) n FROM tickets WHERE jira_inbox = 1 AND source = 'monday'"),
  };
}

// Status changes, archive and unarchive, top-level run endings and new tickets in the last 24 hours, newest first. Run events are
// `run #N started with …`, `run #N: X delegated to Y (…)` and `run #N <status>[ ($cost)]` (runner.js); only the last
// shape counts, and not for a delegated run (depth > 0), so one delegation chain cannot fill the list.
export function homeMoved(db) {
  return all(db, `SELECT e.ticket_id, t.title, e.kind, e.detail, e.created_at FROM ticket_events e JOIN tickets t ON t.id = e.ticket_id
    WHERE e.created_at >= datetime('now', '-1 day')
      AND (e.kind IN ('status', 'created') OR (e.kind IN ('archived', 'unarchived') AND e.id IN (SELECT id FROM ticket_events WHERE kind IN ('archived', 'unarchived') AND created_at >= datetime('now', '-1 day') ORDER BY id DESC LIMIT 2)) OR (e.kind = 'run' AND e.detail NOT LIKE '% started %' AND e.detail NOT LIKE 'run #%:%'
        AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = CAST(substr(e.detail, 6) AS INTEGER) AND r.depth > 0)))
    ORDER BY e.id DESC LIMIT 10`);
}

// Root runs in progress, from the runner (a row left 'running' by a crash is not live).
export function homeRuns(db, runner) {
  return runner.activeRoots().map((r) => {
    const row = get(db, 'SELECT r.started_at, t.title, a.name AS agent_name, a.emoji AS agent_emoji FROM runs r JOIN tickets t ON t.id = r.ticket_id LEFT JOIN agents a ON a.id = r.agent_id WHERE r.id = ?', r.run_id);
    if (!row) return null;
    return { run_id: r.run_id, ticket_id: r.ticket_id, title: row.title, agent_name: row.agent_name || '', agent_emoji: row.agent_emoji || '', started_at: row.started_at, elapsed_s: Math.max(0, Math.round((Date.now() - Date.parse(`${row.started_at.replace(' ', 'T')}Z`)) / 1000)) };
  }).filter(Boolean);
}
