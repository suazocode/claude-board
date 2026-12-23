import { all, get, run, addEvent, parseRow, sqlNow, STATUSES, AREAS } from './db.js';
import { syncWatcher, watcherSummary } from './sources/watcher.js';
import { refreshSkills } from './sources/skills.js';
import { importMarkdown, importMarkdownFile, parseMarkdown } from './importers/markdown.js';
import { importPaperclipAgents } from './seed.js';
import { listAgents, agentTree, resolveModel, isDescendant } from './agents.js';
import { MODELS, DEFAULT_MODEL } from './models.js';
import { getSettings, getSetting, setSetting, SETTING_DEFAULTS } from './settings.js';
import { candidateBinaries, probeVersionAsync } from './runner/claude-bin.js';
import { PERMISSION_MODES } from './runner/policy.js';
import { RunRefused } from './runner/runner.js';
import { createWatch, WatchRefused, watchingCounts, ticketWatches } from './runner/watch-monitor.js';
import { createFableRequest, decideFableRequest, listFableRequests, cancelPendingFable, pendingRequest, pendingCounts, describeRequest, FableRefused } from './runner/fable.js';
import { SubtaskQueue } from './runner/subtask-queue.js';
import { createProposal, createFromProposal, dismissProposal, retryJira, addSubtask, listProposals, cancelPendingProposal, checkSubtasksDone, pendingProposal, describeProposal, subtaskPayload, subtaskCounts, SubtaskRefused } from './subtasks.js';
import { inferLink, LINK_KINDS } from './links/infer.js';
import { addLink, listLinks, updateLink, removeLink, linkSummaries, LinkError } from './links/store.js';
import { awaitingInput, failedRuns } from './awaiting.js';
import { homeTasks, homeCounts, homeMoved, homeRuns } from './home.js';
import { archiveTicket, unarchiveTicket, archiveMany, ArchiveRefused, MAX_BULK } from './archive.js';
import { SlackError } from './slack/client.js';
import { JiraError } from './jira/client.js';
import { MondayError } from './monday/client.js';
import { GmailError } from './gmail/imap.js';
import { integrations } from './integrations.js';
import { usageReport, WINDOWS } from './usage/report.js';
import { buildTeamFile, parseTeamFile, TeamFileError } from './team/file.js';
import { previewTeam, applyTeam } from './team/import.js';
import { saveTeamFile, starterTeamText } from './team/io.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MAX_AGENT_LINKS = 30; // links agents may record per ticket
const placedFrom = (source) => `placed from the ${source === 'monday' ? 'monday.com' : 'Jira'} lane`;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

const TICKET_FIELDS = ['title', 'body', 'area', 'status', 'priority', 'repo', 'cwd', 'jira_key', 'tags', 'update_text', 'next_steps', 'due_date', 'agent_id', 'model_override', 'status_locked', 'worker_session_id', 'worker_session_name', 'slack_thread_ts', 'slack_link', 'budget_usd', 'jira_inbox'];
const AGENT_FIELDS = ['name', 'role', 'area', 'system_prompt', 'skills', 'default_repo', 'emoji', 'active', 'default_model', 'reports_to', 'allowed_tools', 'max_budget_usd', 'permission_mode', 'directs_only'];
const MODEL_CHOICES = ['', ...MODELS];

function ticketWithAgent(db, id) {
  const t = parseRow(get(db, 'SELECT * FROM tickets WHERE id = ?', id));
  if (!t) throw new HttpError(404, 'ticket not found');
  t.agent = t.agent_id ? parseRow(get(db, 'SELECT id, name, emoji, role FROM agents WHERE id = ?', t.agent_id)) : null;
  t.agent_model = resolveModel(db, t.agent_id);
  t.resolved_model = t.model_override || resolveModel(db, t.agent_id);
  t.events = all(db, 'SELECT * FROM ticket_events WHERE ticket_id = ? ORDER BY id DESC', id);
  return t;
}

const isEpic = (t) => String(t).toLowerCase() === 'epic';
const toList = (v) => (Array.isArray(v) ? v : String(v).split(',')).map((s) => String(s ?? '').trim()).filter(Boolean);

function validateTicket(body, partial = false) {
  const out = {};
  for (const f of TICKET_FIELDS) if (f in body) out[f] = body[f];
  if (!partial && !(out.title || '').trim()) throw new HttpError(400, 'title is required');
  if ('status' in out && !STATUSES.includes(out.status)) throw new HttpError(400, `status must be one of ${STATUSES.join(', ')}`);
  if ('area' in out && !AREAS.includes(out.area)) throw new HttpError(400, `area must be one of ${AREAS.join(', ')}`);
  if ('priority' in out) { out.priority = Number(out.priority); if (![1, 2, 3].includes(out.priority)) throw new HttpError(400, 'priority must be 1, 2 or 3'); }
  if ('tags' in out) out.tags = JSON.stringify(toList(out.tags));
  for (const k of ['update_text', 'next_steps']) if (k in out) out[k] = String(out[k] ?? '').trim();
  if ('agent_id' in out) {
    { const v = out.agent_id; out.agent_id = v === '' || v == null ? null : typeof v === 'boolean' ? NaN : Number(v); }
    if (out.agent_id !== null && (!Number.isInteger(out.agent_id) || out.agent_id <= 0)) throw new HttpError(400, 'agent_id must be a positive integer or blank');
  }
  if ('model_override' in out) { out.model_override = out.model_override || ''; if (!MODEL_CHOICES.includes(out.model_override)) throw new HttpError(400, `model must be blank or one of ${MODELS.join(', ')}`); }
  if ('status_locked' in out) out.status_locked = out.status_locked ? 1 : 0;
  if ('jira_inbox' in out) { if (out.jira_inbox) throw new HttpError(400, 'jira_inbox can only be cleared; the Jira sync sets it'); out.jira_inbox = 0; }
  if ('budget_usd' in out) {
    out.budget_usd = out.budget_usd === '' || out.budget_usd == null ? null : Number(out.budget_usd);
    if (out.budget_usd !== null && !(Number.isFinite(out.budget_usd) && out.budget_usd >= 0)) throw new HttpError(400, 'budget_usd must be a number of dollars or blank');
  }
  return out;
}

// The sprints picked in Settings (JSON [{id, name}]); anything unreadable counts as none.
function followedSprints(db) {
  try { const v = JSON.parse(getSettings(db).jira_sprints || '[]'); return Array.isArray(v) ? v.filter((s) => s && typeof s.name === 'string') : []; } catch { return []; }
}

// The tools picked in Settings > Integrations.
const toolsOn = (db) => { const s = getSettings(db); return { slack: s.use_slack === '1', teams: s.use_teams === '1', gmail: s.use_gmail === '1', jira: s.use_jira === '1', monday: s.use_monday === '1' }; };

function validateAgent(body, partial = false) {
  const out = {};
  for (const f of AGENT_FIELDS) if (f in body) out[f] = body[f];
  if (!partial && !('name' in out)) throw new HttpError(400, 'name is required');
  if ('name' in out) { out.name = String(out.name ?? '').trim(); if (!out.name) throw new HttpError(400, 'name is required'); }
  if ('area' in out && !['work', 'home', 'both'].includes(out.area)) throw new HttpError(400, 'area must be work, home or both');
  if ('skills' in out) out.skills = JSON.stringify(toList(out.skills));
  if ('allowed_tools' in out) out.allowed_tools = JSON.stringify(toList(out.allowed_tools));
  if ('active' in out) out.active = out.active ? 1 : 0;
  if ('directs_only' in out) out.directs_only = out.directs_only ? 1 : 0;
  if ('default_model' in out) { out.default_model = out.default_model || ''; if (!MODEL_CHOICES.includes(out.default_model)) throw new HttpError(400, `model must be blank or one of ${MODELS.join(', ')}`); }
  if ('reports_to' in out) {
    const v = out.reports_to;
    out.reports_to = v === '' || v == null ? null : typeof v === 'boolean' ? NaN : Number(v);
    if (out.reports_to !== null && (!Number.isInteger(out.reports_to) || out.reports_to <= 0)) throw new HttpError(400, 'reports_to must be a positive integer or blank');
  }
  if ('max_budget_usd' in out) {
    out.max_budget_usd = out.max_budget_usd === '' || out.max_budget_usd == null ? null : Number(out.max_budget_usd);
    if (out.max_budget_usd !== null && !(Number.isFinite(out.max_budget_usd) && out.max_budget_usd >= 0)) throw new HttpError(400, 'max_budget_usd must be a number of dollars or blank');
  }
  if ('permission_mode' in out) { out.permission_mode = out.permission_mode || ''; if (!PERMISSION_MODES.includes(out.permission_mode)) throw new HttpError(400, `permission mode must be blank or one of ${PERMISSION_MODES.filter(Boolean).join(', ')}`); }
  return out;
}

function checkAgentExists(db, id) {
  if (id && !get(db, 'SELECT id FROM agents WHERE id = ?', id)) throw new HttpError(400, 'agent not found');
}

// Refuses a reporting line that would loop. id is null when creating.
function checkReportsTo(db, id, reportsTo) {
  if (reportsTo == null) return;
  if (!get(db, 'SELECT id FROM agents WHERE id = ?', reportsTo)) throw new HttpError(400, 'reports_to agent not found');
  if (id != null && isDescendant(db, id, reportsTo)) throw new HttpError(400, 'an agent cannot report to itself or to one of its own reports');
}

function update(db, table, id, fields) {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  run(db, `UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => fields[k]), id);
}

export function makeApi({ db, cfg, runner, inbox = null, comms = {}, jira = null, monday = null, usage = null, login = null, share = null, watch = null, links = null, revealPath = null, team = null, subtaskQueue = new SubtaskQueue({ db, runner }) }) {
  // Where an export is saved and how it is shown. Defaults to the Share button's Downloads folder and Finder reveal.
  const teamIo = { dir: team?.downloads ?? share?.downloads ?? path.join(os.homedir(), 'Downloads'), reveal: team?.reveal ?? share?.reveal ?? (() => {}) };
  const routes = [];
  const on = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

  on('GET', '/api/health', () => ({ ok: true, db: cfg.dbPath, watcher_state: cfg.watcherState, claude_bin: getSettings(db).claude_bin }));

  on('GET', '/api/home', () => ({ runs: homeRuns(db, runner), tasks: homeTasks(db, runner), slack: inbox ? inbox.summary() : { configured: false, user: null, items: [], fetched_at: null, last_error: '' }, counts: homeCounts(db), moved: homeMoved(db), comms: Object.values(comms).filter((c) => c.enabled()).map((c) => c.summary()), tools: toolsOn(db) }));
  const needComms = (tool) => {
    if (!Object.hasOwn(comms, tool)) throw new HttpError(404, 'no such tool');
    if (!comms[tool].enabled()) throw new HttpError(400, `${comms[tool].spec.label} is switched off in Settings`);
    return comms[tool];
  };
  on('POST', '/api/comms/:tool/refresh', ({ params }) => needComms(params.tool).poll());
  on('POST', '/api/comms/:tool/:id/dismiss', ({ params }) => { if (!needComms(params.tool).dismiss(decodeURIComponent(params.id))) throw new HttpError(404, 'message not found'); return { ok: true }; });
  const needInbox = () => { if (!inbox) throw new HttpError(503, 'Slack inbox is not available on this server'); return inbox; };
  const slackErr = (e) => { if (e instanceof SlackError) throw new HttpError(400, e.message); throw e; };
  on('POST', '/api/slack/refresh', () => needInbox().poll());
  on('POST', '/api/slack/:channel/:ts/dismiss', ({ params }) => { if (!needInbox().dismiss(params.channel, params.ts)) throw new HttpError(404, 'message not found'); return { ok: true }; });
  const NO_SECRET = { set: false, user: null, checked_at: null };
  on('GET', '/api/secrets', () => {
    if (!inbox && !jira && !monday) throw new HttpError(503, 'no secrets are managed by this server');
    return { slack_token: NO_SECRET, jira_token: NO_SECRET, ...inbox?.secretsInfo(), ...jira?.secretsInfo(), ...monday?.secretsInfo(), ...comms.gmail?.secretsInfo?.() };
  });
  on('GET', '/api/integrations', () => integrations({ db, inbox, comms, jira, monday }));
  const needGmail = () => { if (!comms.gmail?.setPassword) throw new HttpError(503, 'Gmail is not available on this server'); return comms.gmail; };
  on('PUT', '/api/secrets/gmail_password', ({ body }) => needGmail().setPassword(body ?? {}).catch((e) => { if (e instanceof GmailError) throw new HttpError(400, e.message); throw e; }));
  on('DELETE', '/api/secrets/gmail_password', async () => { await needGmail().clearPassword(); return { ok: true }; });
  on('PUT', '/api/secrets/slack_token', ({ body }) => needInbox().setToken(body.token).catch(slackErr));
  on('DELETE', '/api/secrets/slack_token', async () => { await needInbox().clearToken(); return { ok: true }; });
  const needJira = () => { if (!jira) throw new HttpError(503, 'Jira sync is not available on this server'); return jira; };
  const jiraErr = (e) => { if (e instanceof JiraError) throw new HttpError(400, e.message); throw e; };
  const needMonday = () => { if (!monday) throw new HttpError(503, 'monday.com sync is not available on this server'); return monday; };
  const mondayErr = (e) => { if (e instanceof MondayError) throw new HttpError(400, e.message); throw e; };
  on('GET', '/api/monday', () => needMonday().summary());
  on('GET', '/api/monday/boards', () => needMonday().boards().catch(mondayErr));
  on('POST', '/api/monday/sync', () => needMonday().poll());
  on('PUT', '/api/secrets/monday_token', ({ body }) => needMonday().setToken(body?.token).catch(mondayErr));
  on('DELETE', '/api/secrets/monday_token', async () => { await needMonday().clearToken(); return { ok: true }; });
  on('GET', '/api/monday/dismissed', () => all(db, 'SELECT item_id, dismissed_at FROM monday_dismissed ORDER BY dismissed_at DESC, item_id'));
  on('DELETE', '/api/monday/dismissed/:id', ({ params }) => { run(db, 'DELETE FROM monday_dismissed WHERE item_id = ?', decodeURIComponent(params.id)); return { ok: true }; });
  // Remembers something deleted from the board, so that tracker's next sync does not bring it back.
  const dismissFromSync = (source, ref) => run(db, source === 'monday' ? 'INSERT OR REPLACE INTO monday_dismissed (item_id, dismissed_at) VALUES (?, ?)' : 'INSERT OR REPLACE INTO jira_dismissed (key, dismissed_at) VALUES (?, ?)', ref, sqlNow());
  on('GET', '/api/jira', () => needJira().summary());
  // Track a Jira key whoever it is assigned to (an epic owned by someone else); the board keeps it fresh. DELETE stops tracking:
  // a ticket that is also assigned to me just loses the flag, one that is only tracked is removed (no tombstone, so tracking it again works).
  on('POST', '/api/jira/track', async ({ body }) => needJira().track(body?.key).catch(jiraErr));
  on('DELETE', '/api/jira/track/:key', ({ params }) => {
    const key = decodeURIComponent(params.key).toUpperCase();
    const t = parseRow(get(db, "SELECT * FROM tickets WHERE source = 'jira' AND source_ref = ?", key));
    if (!t) throw new HttpError(404, 'that key is not on the board');
    if (!t.jira_tracked) throw new HttpError(400, 'that ticket is not tracked');
    if (t.jira_assignee === '') { run(db, 'UPDATE tickets SET jira_tracked = 0 WHERE id = ?', t.id); return { ok: true, removed: false }; }
    run(db, 'DELETE FROM tickets WHERE id = ?', t.id);
    return { ok: true, removed: true };
  });
  on('GET', '/api/jira/teams', async () => needJira().teams().catch(jiraErr));
  on('GET', '/api/jira/sprints', async ({ query }) => needJira().sprints(query.team_id).catch(jiraErr));
  on('POST', '/api/jira/sync', () => needJira().poll());
  // The lane routes exist once per tracker and only ever touch that tracker's tickets.
  // Places lane tickets (all of them when no ids are given), with a 'placed' event on each. Placing never locks the status.
  const acceptLane = (source, body) => {
    let ids = body?.ids;
    if (ids !== undefined && ids !== null) {
      if (!Array.isArray(ids) || !ids.every((i) => Number.isInteger(i) && i > 0)) throw new HttpError(400, 'ids must be a list of ticket ids');
      if (ids.length > 500) throw new HttpError(400, 'ids is limited to 500 tickets');
      ids = [...new Set(ids)];
      if (!ids.length) return { accepted: 0 };
    }
    const lane = all(db, `SELECT id FROM tickets WHERE jira_inbox = 1 AND source = ?${ids ? ` AND id IN (${ids.map(() => '?').join(', ')})` : ''}`, source, ...(ids || []));
    for (const { id } of lane) {
      run(db, "UPDATE tickets SET jira_inbox = 0, updated_at = datetime('now') WHERE id = ?", id);
      addEvent(db, id, 'sync', placedFrom(source));
    }
    return { accepted: lane.length };
  };
  on('POST', '/api/jira/accept', ({ body }) => { needJira(); return acceptLane('jira', body); });
  on('POST', '/api/monday/accept', ({ body }) => { needMonday(); return acceptLane('monday', body); });
  // Rejects lane tickets: deletes them and remembers them (dismissFromSync) so the next sync does not bring them back.
  // Only tickets still in the lane are touched, so a placed ticket cannot be removed through here. The tracker itself is never changed.
  const rejectLane = (source, body) => {
    const ids = body?.ids;
    if (!Array.isArray(ids) || !ids.length || !ids.every((i) => Number.isInteger(i) && i > 0)) throw new HttpError(400, 'ids must be a list of ticket ids');
    if (ids.length > 500) throw new HttpError(400, 'ids is limited to 500 tickets');
    const uniq = [...new Set(ids)];
    const lane = all(db, `SELECT id, source_ref FROM tickets WHERE jira_inbox = 1 AND source = ? AND id IN (${uniq.map(() => '?').join(', ')})`, source, ...uniq);
    for (const t of lane) {
      for (const rid of runner.runsOnTicket(t.id)) runner.stop(rid);
      if (t.source_ref) dismissFromSync(source, t.source_ref);
      run(db, 'DELETE FROM tickets WHERE id = ?', t.id);
    }
    return { rejected: lane.length };
  };
  on('POST', '/api/jira/reject', ({ body }) => rejectLane('jira', body));
  on('POST', '/api/monday/reject', ({ body }) => rejectLane('monday', body));
  const needUsage = () => { if (!usage) throw new HttpError(503, 'usage scanning is not available on this server'); return usage; };
  on('GET', '/api/usage', ({ query }) => {
    const raw = query.days ?? '30';
    const days = raw === 'all' ? 'all' : Number(raw);
    if (!WINDOWS.includes(days)) throw new HttpError(400, 'days must be 7, 30, 90 or all');
    return { ...usageReport(db, { days }), scan: usage ? usage.summary() : { scanning: false, files: 0, calls: 0, last_scan_at: null, last_error: 'usage scanning is not available on this server', root: '' } };
  });
  on('POST', '/api/usage/scan', () => { const u = needUsage(); const started = !u.scanning; u.scan(); return { started }; });
  // Is claude signed in in a way board runs can use? The app shows a banner when it is not.
  on('GET', '/api/login', () => (login ? login.status() : { state: 'unknown', method: '', checked_at: null, from_run: false, command: '' }));
  on('POST', '/api/login/check', async () => { if (!login) throw new HttpError(503, 'login check is not available on this server'); return login.check(); });
  // Copying the installed app for a colleague (Settings > Share this app).
  on('GET', '/api/share', () => (share ? share.info() : { version: '', packaged: false, app_path: '', file_name: '', downloads: '', reason: 'sharing is not available on this server' }));
  on('POST', '/api/share/package', async () => {
    if (!share) throw new HttpError(503, 'sharing is not available on this server');
    try { return await share.build(); } catch (e) { throw new HttpError(e.status || 500, e.message); }
  });
  on('GET', '/api/jira/dismissed', () => all(db, 'SELECT key, dismissed_at FROM jira_dismissed ORDER BY dismissed_at DESC, key'));
  on('DELETE', '/api/jira/dismissed/:key', ({ params }) => { run(db, 'DELETE FROM jira_dismissed WHERE key = ?', decodeURIComponent(params.key)); return { ok: true }; }); // the next sync imports it again
  on('PUT', '/api/secrets/jira_token', ({ body }) => needJira().setToken(body?.token).catch(jiraErr));
  on('DELETE', '/api/secrets/jira_token', async () => { await needJira().clearToken(); return { ok: true }; });
  on('GET', '/api/board', ({ query }) => {
    const where = [], params = [];
    if (query.area && query.area !== 'all') { where.push('t.area = ?'); params.push(query.area); }
    if (query.agent_id) { where.push('t.agent_id = ?'); params.push(Number(query.agent_id)); }
    if (query.sprint) { where.push('t.jira_sprint = ?'); params.push(query.sprint); }
    if (query.q) {
      // % and _ in what you type are plain characters, not wildcards.
      const term = `%${String(query.q).replace(/[\\%_]/g, '\\$&')}%`;
      where.push("(t.title LIKE ? ESCAPE '\\' OR t.body LIKE ? ESCAPE '\\' OR t.jira_key LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM links l WHERE l.ticket_id = t.id AND (l.ref LIKE ? ESCAPE '\\' OR l.label LIKE ? ESCAPE '\\')))");
      params.push(term, term, term, term, term);
    }
    if (query.link) {
      const link = String(query.link);
      const [kind, state = ''] = link.split(':');
      if (link === 'none') where.push('NOT EXISTS (SELECT 1 FROM links l WHERE l.ticket_id = t.id)');
      else if (LINK_KINDS.includes(kind)) { where.push(`EXISTS (SELECT 1 FROM links l WHERE l.ticket_id = t.id AND l.kind = ?${state ? ' AND l.state = ?' : ''})`); params.push(kind, ...(state ? [state] : [])); }
      else throw new HttpError(400, 'link must be none, a kind, or kind:state');
    }
    // Archived tickets (Done tickets Chris cleared away) stay off the board unless ?archived=1 asks for them; then the 14-day rule
    // does not apply to them. The flag only counts on a Done ticket, so an open ticket is never hidden.
    const withArchived = query.archived === '1';
    if (!query.show_done_older) where.push(withArchived ? "(t.status <> 'done' OR t.updated_at >= datetime('now', '-14 days') OR t.archived_at <> '')" : "(t.status <> 'done' OR t.updated_at >= datetime('now', '-14 days'))");
    if (!withArchived) where.push("(t.status <> 'done' OR t.archived_at = '')");
    const sql = `SELECT t.*, a.name AS agent_name, a.emoji AS agent_emoji FROM tickets t LEFT JOIN agents a ON a.id = t.agent_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY t.priority ASC, t.updated_at DESC`;
    const watching = watchingCounts(db);
    const rawRows = all(db, sql, ...params).map(parseRow);
    const sums = linkSummaries(db, rawRows.map((r) => r.id));
    const fable = pendingCounts(db);
    const kids = subtaskCounts(db, runner, subtaskQueue);
    const waiting = awaitingInput(db);
    const failed = failedRuns(db);
    const found = rawRows.map((r) => ({ ...r, awaiting_input: waiting.has(r.id), run_failed: failed.has(r.id), watching: watching.get(r.id) || 0, fable_pending: fable.get(r.id) || 0, subtask_counts: kids.get(r.id) || null, links: sums.get(r.id) || [] }));
    // Epics are not work to place: they go straight to the Epics lane, and only while they are Chris's. The Jira sync leaves
    // jira_assignee blank for his own issues and writes the other person's name when one is reassigned.
    const lane = found.filter((r) => r.jira_inbox && !r.tags.some(isEpic)).sort((a, b) => b.id - a.id); // the From Jira and From monday.com lanes, newest first
    const rows = found.filter((r) => !r.jira_inbox);
    const epics = found.filter((r) => r.tags.some(isEpic) && (!r.jira_assignee || r.jira_tracked)); // mine, or tracked by key
    const columns = Object.fromEntries(STATUSES.map((s) => [s, []]));
    for (const r of rows) if (!r.tags.some(isEpic)) columns[r.status].push(r);
    return { columns, epics, jira_inbox: lane.filter((r) => r.source !== 'monday'), monday_inbox: lane.filter((r) => r.source === 'monday'), sprints: followedSprints(db), statuses: STATUSES, running: runner.runningTicketIds(), watcher: { ...watcherSummary(db), enabled: getSettings(db).watcher_sync === '1' }, jira: jira ? jira.summary() : null, monday: monday ? monday.summary() : null };
  });

  // Typed links. A LinkError carries its own status; the store never reads the network.
  const linkErr = (e) => { if (e instanceof LinkError) throw new HttpError(e.status, e.message); throw e; };
  const needTicket = (id) => { if (!get(db, 'SELECT 1 FROM tickets WHERE id = ?', Number(id))) throw new HttpError(404, 'ticket not found'); return Number(id); };
  on('GET', '/api/tickets/:id/links', ({ params }) => listLinks(db, needTicket(params.id)));
  on('POST', '/api/tickets/:id/links', ({ params, body }) => {
    const ticketId = needTicket(params.id);
    const inferred = inferLink(body.ref, { kind: body.kind || '', jiraSite: getSetting(db, 'jira_base_url') });
    if (!inferred.ok) throw new HttpError(400, inferred.error);
    try {
      const { link } = addLink(db, ticketId, { kind: inferred.kind, ref: inferred.ref, label: body.label ?? '', state: inferred.kind === 'pr' ? '' : (body.state ?? ''), source: 'you' });
      return link;
    } catch (e) { return linkErr(e); }
  });
  on('PATCH', '/api/links/:id', ({ params, body }) => {
    const patch = {};
    for (const f of ['label', 'state', 'kind']) if (f in body) patch[f] = body[f];
    patch.source = 'you'; // a hand edit makes the link yours: an agent's later `link` call will not overwrite it
    try { return updateLink(db, Number(params.id), patch, { jiraSite: getSetting(db, 'jira_base_url') }); } catch (e) { return linkErr(e); } // no allowPrState: GitHub owns a PR's state
  });
  const needLinks = () => { if (!links) throw new HttpError(503, 'link refresh is not available on this server'); return links; };
  on('POST', '/api/links/:id/refresh', async ({ params }) => {
    const link = get(db, 'SELECT id, kind FROM links WHERE id = ?', Number(params.id));
    if (!link) throw new HttpError(404, 'link not found');
    if (link.kind !== 'pr') throw new HttpError(400, 'only pull request links have a state');
    const r = await needLinks().refresh(link.id);
    if (!r) throw new HttpError(404, 'link not found'); // deleted while it was being read
    return r;
  });
  on('POST', '/api/tickets/:id/links/refresh', async ({ params }) => needLinks().refreshTicket(needTicket(params.id)));
  // Reveal a file link in Finder. Only an existing path whose real location (symlinks resolved) is under the home folder;
  // the app (main process) checks again and only shows it, nothing is opened or run. Standalone there is no app to ask.
  on('POST', '/api/links/:id/reveal', ({ params }) => {
    const link = get(db, 'SELECT kind, ref FROM links WHERE id = ?', Number(params.id));
    if (!link) throw new HttpError(404, 'link not found');
    if (link.kind !== 'file') throw new HttpError(400, 'only file links can be revealed');
    if (!revealPath) throw new HttpError(400, 'Reveal works in the app');
    let real;
    try { real = fs.realpathSync(link.ref); } catch { throw new HttpError(404, 'that file does not exist'); }
    let home;
    try { home = fs.realpathSync(os.homedir()); } catch { throw new HttpError(400, 'the home folder could not be read'); }
    if (real !== home && !real.startsWith(home + path.sep)) throw new HttpError(400, 'only files inside your home folder can be revealed');
    revealPath(real);
    return { ok: true };
  });
  on('DELETE', '/api/links/:id', ({ params }) => { if (!removeLink(db, Number(params.id))) throw new HttpError(404, 'link not found'); return { ok: true }; });

  on('GET', '/api/tickets', () => all(db, 'SELECT * FROM tickets ORDER BY id DESC').map(parseRow));
  on('GET', '/api/tickets/:id', ({ params }) => {
    const t = ticketWithAgent(db, Number(params.id));
    const pending = pendingRequest(db, t.id);
    const proposal = pendingProposal(db, t.id);
    // The drawer's cards read these: the Fable request, the subtask proposal, and the Subtasks section (rows, costs, Jira readiness).
    return { ...t, fable_request: pending ? describeRequest(db, runner, pending) : null, subtask_proposal: proposal ? describeProposal(db, jira, proposal) : null, ...subtaskPayload(db, runner, subtaskQueue, jira, t.id) };
  });
  // Archive: a flag on a Done ticket (src/archive.js). The bulk route answers { archived, skipped }; the single routes answer the ticket.
  const archiveCall = (fn) => { try { return fn(); } catch (e) { if (e instanceof ArchiveRefused) throw new HttpError(e.status, e.message); throw e; } };
  on('POST', '/api/tickets/archive', ({ body }) => {
    const ids = body?.ids;
    if (!Array.isArray(ids) || !ids.length || !ids.every((i) => Number.isInteger(i) && i > 0)) throw new HttpError(400, 'ids must be a list of ticket ids');
    if (ids.length > MAX_BULK) throw new HttpError(400, `ids is limited to ${MAX_BULK} tickets`);
    return archiveCall(() => archiveMany(db, runner, [...new Set(ids)]));
  });
  on('POST', '/api/tickets/:id/archive', ({ params }) => { const id = Number(params.id); archiveCall(() => archiveTicket(db, runner, id)); return ticketWithAgent(db, id); });
  on('POST', '/api/tickets/:id/unarchive', ({ params }) => { const id = Number(params.id); archiveCall(() => unarchiveTicket(db, id)); return ticketWithAgent(db, id); });
  on('POST', '/api/tickets', ({ body }) => {
    const f = validateTicket(body);
    checkAgentExists(db, f.agent_id);
    f.source = 'manual';
    const keys = Object.keys(f);
    const r = run(db, `INSERT INTO tickets (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => f[k]));
    addEvent(db, r.lastInsertRowid, 'created', 'created on the board');
    return ticketWithAgent(db, r.lastInsertRowid);
  });
  on('PATCH', '/api/tickets/:id', ({ params, body }) => {
    const id = Number(params.id);
    const before = get(db, 'SELECT * FROM tickets WHERE id = ?', id);
    if (!before) throw new HttpError(404, 'ticket not found');
    const f = validateTicket(body, true);
    checkAgentExists(db, f.agent_id);
    // Leaving Done un-archives, so an open ticket is never hidden. archived_at is not a TICKET_FIELD: a body cannot set it.
    if ('status' in f && f.status !== 'done' && before.archived_at) f.archived_at = '';
    // A status in the body places a lane ticket. Dropped on its own mapped column it is not locked; dropped on another
    // column it is (Chris chose a column other than Jira's, and the next sync must not undo it). Moving a placed
    // watcher or Jira ticket by hand locks its status for the same reason.
    if ('status' in f && before.jira_inbox) { f.jira_inbox = 0; if (f.status !== before.status && !('status_locked' in f)) f.status_locked = 1; }
    else if ('status' in f && f.status !== before.status && ['slack-watcher', 'jira', 'monday'].includes(before.source) && !('status_locked' in f)) f.status_locked = 1;
    const edited = ['update_text', 'next_steps'].filter((k) => k in f && f[k] !== before[k]);
    if (edited.length) { f.update_source = 'you'; f.update_at = sqlNow(); f.recap_structured = 1; } // the flag describes Claude's last write
    else { delete f.update_text; delete f.next_steps; } // unchanged text must not touch source or time
    update(db, 'tickets', id, f);
    if (edited.length) {
      const detail = edited.includes('update_text') ? `you: ${f.update_text.slice(0, 500)}` : `you (next steps): ${f.next_steps.slice(0, 500)}`;
      addEvent(db, id, 'recap', detail);
    }
    if ('status' in f && f.status === 'done' && before.status !== 'done') { cancelPendingFable(db, id, 'the ticket was moved to Done'); cancelPendingProposal(db, id, 'the ticket was moved to Done'); } // Stop does not cancel; Done does
    if ('status' in f && f.status !== before.status) addEvent(db, id, 'status', `${before.status} -> ${f.status}`);
    if ('status' in f && f.status === 'done' && before.status !== 'done' && before.parent_id != null) checkSubtasksDone(db, runner, before.parent_id); // the last subtask of a parent sends one notice
    if (before.jira_inbox && f.jira_inbox === 0) addEvent(db, id, 'sync', placedFrom(before.source)); // a status drop or an explicit clear
    if ('agent_id' in f && f.agent_id !== before.agent_id) {
      const a = f.agent_id ? get(db, 'SELECT name FROM agents WHERE id = ?', f.agent_id) : null;
      addEvent(db, id, 'assigned', a ? `assigned to ${a.name}` : 'unassigned');
    }
    return ticketWithAgent(db, id);
  });
  on('DELETE', '/api/tickets/:id', ({ params }) => {
    const id = Number(params.id);
    for (const rid of runner.runsOnTicket(id)) runner.stop(rid);
    const t = get(db, 'SELECT source, source_ref, jira_key FROM tickets WHERE id = ?', id);
    // A deleted ticket's Jira key is tombstoned so the next sync does not bring it back (DELETE /api/jira/dismissed/:key undoes it). That
    // covers a ticket imported from Jira (source_ref) and any board ticket that carries a key, such as a subtask made as a Jira sub-task.
    for (const key of new Set([t?.source === 'jira' ? t.source_ref : '', t?.jira_key].filter(Boolean))) dismissFromSync('jira', key);
    if (t?.source === 'monday' && t.source_ref) dismissFromSync('monday', t.source_ref);
    run(db, 'DELETE FROM tickets WHERE id = ?', id);
    return { ok: true };
  });
  on('POST', '/api/tickets/:id/events', ({ params, body }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM tickets WHERE id = ?', id)) throw new HttpError(404, 'ticket not found');
    addEvent(db, id, body.kind || 'note', String(body.detail || ''));
    return ticketWithAgent(db, id);
  });
  on('GET', '/api/tickets/:id/thread', ({ params }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM tickets WHERE id = ?', id)) throw new HttpError(404, 'ticket not found');
    return {
      comments: all(db, 'SELECT c.*, a.name AS agent_name, a.emoji AS agent_emoji FROM comments c LEFT JOIN agents a ON a.id = c.agent_id WHERE c.ticket_id = ? ORDER BY c.id', id),
      runs: all(db, 'SELECT r.id, r.agent_id, r.parent_run_id, r.root_run_id, r.depth, r.task, r.session_id, r.model, r.status, r.error, r.cost_usd, r.cwd, r.started_at, r.ended_at, a.name AS agent_name, a.emoji AS agent_emoji FROM runs r LEFT JOIN agents a ON a.id = r.agent_id WHERE r.ticket_id = ? ORDER BY r.id DESC', id),
      active_run_id: runner.activeRunId(id),
      watches: ticketWatches(db, id),
    };
  });
  // Watches: parked tickets waiting on a check (see runner/watch-monitor.js).
  on('GET', '/api/tickets/:id/watches', ({ params }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM tickets WHERE id = ?', id)) throw new HttpError(404, 'ticket not found');
    return ticketWatches(db, id);
  });
  const needWatch = () => { if (!watch) throw new HttpError(503, 'watches are not available on this server'); return watch; };
  const watchErr = (e) => { if (e instanceof WatchRefused) throw new HttpError(409, e.message); throw e; };
  on('POST', '/api/watches/:id/cancel', ({ params }) => {
    let w;
    try { w = needWatch().cancel(Number(params.id)); } catch (e) { watchErr(e); }
    if (!w) throw new HttpError(404, 'watch not found');
    return w;
  });
  on('POST', '/api/watches/:id/check', async ({ params }) => {
    let w;
    try { w = await needWatch().checkNow(Number(params.id)); } catch (e) { watchErr(e); }
    if (!w) throw new HttpError(404, 'watch not found');
    return w;
  });
  on('POST', '/api/tickets/:id/comments', ({ params, body }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM tickets WHERE id = ?', id)) throw new HttpError(404, 'ticket not found');
    const text = String(body.body || '').trim();
    if (!text) throw new HttpError(400, 'body is required');
    run(db, "INSERT INTO comments (ticket_id, author, body) VALUES (?, 'you', ?)", id, text);
    run(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", id);
    return { ok: true };
  });
  on('POST', '/api/tickets/:id/runs', ({ params, body }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM tickets WHERE id = ?', id)) throw new HttpError(404, 'ticket not found');
    const agentId = validateTicket({ agent_id: body.agent_id }, true).agent_id ?? null;
    if (agentId && !get(db, 'SELECT id FROM agents WHERE id = ?', agentId)) throw new HttpError(400, 'agent not found');
    try { const r = runner.start({ ticketId: id, agentId, text: String(body.text || '') }); return { ...r, status: 'running' }; }
    catch (e) {
      if (e instanceof RunRefused) throw new HttpError(/already in progress/.test(e.message) ? 409 : 400, e.message);
      throw new HttpError(502, `could not start claude: ${e.message}`); // spawn/mkdir failures: the run row is already marked failed
    }
  });
  on('GET', '/api/runs/:id', ({ params }) => { const r = get(db, 'SELECT * FROM runs WHERE id = ?', Number(params.id)); if (!r) throw new HttpError(404, 'run not found'); return r; });
  on('POST', '/api/runs/:id/stop', ({ params }) => ({ stopped: runner.stop(Number(params.id)) }));
  // Run all and Stop all for a parent's subtasks (see runner/subtask-queue.js). Run all spends money, so it is a UI action with the
  // board token like the Run button; it never starts a ticket that has no agent.
  const needSubtasks = (id) => { const t = needTicket(id); if (!get(db, 'SELECT 1 FROM tickets WHERE parent_id = ?', t)) throw new HttpError(400, 'this ticket has no subtasks'); return t; };
  on('POST', '/api/tickets/:id/run-all', ({ params }) => subtaskQueue.runAll(needSubtasks(params.id)));
  on('POST', '/api/tickets/:id/stop-all', ({ params }) => subtaskQueue.stopAll(needSubtasks(params.id)));
  // Fable requests. List: one ticket's history, or the pending ones. Decide: the board token only (http.js refuses a run token, and ctx.callerRunId is only ever set on /api/delegate/*).
  on('GET', '/api/model-requests', ({ query }) => {
    if (query.ticket_id !== undefined && !/^\d+$/.test(String(query.ticket_id))) throw new HttpError(400, 'ticket_id must be a whole number');
    return listFableRequests(db, runner, { ticketId: query.ticket_id === undefined ? null : Number(query.ticket_id) });
  });
  on('POST', '/api/model-requests/:id/decide', ({ ctx, params, body }) => {
    if (ctx.callerRunId != null) throw new HttpError(403, 'a run cannot decide a model request');
    try {
      const r = decideFableRequest({ db, runner, id: Number(params.id), decision: body.decision, note: body.note });
      if (!r) throw new HttpError(404, 'request not found');
      return r;
    } catch (e) { if (e instanceof FableRefused) throw new HttpError(e.status, e.message); throw e; }
  });

  // Subtask proposals. Create, Retry Jira and hand-add are Chris's: http.js refuses a run token on them and, in the app, asks for the decide
  // secret (ctx.callerRunId is only ever set on /api/delegate/*, so the checks here are a second line). Dismiss and the list are plain.
  const subtaskCall = async (fn) => { try { return await fn(); } catch (e) { if (e instanceof SubtaskRefused) throw new HttpError(e.status, e.message); throw e; } };
  const orNotFound = (v, what) => { if (!v) throw new HttpError(404, `${what} not found`); return v; };
  on('GET', '/api/subtask-proposals', ({ query }) => {
    if (query.ticket_id !== undefined && !/^\d+$/.test(String(query.ticket_id))) throw new HttpError(400, 'ticket_id must be a whole number');
    return listProposals(db, jira, { ticketId: query.ticket_id === undefined ? null : Number(query.ticket_id) });
  });
  on('POST', '/api/subtask-proposals/:id/create', ({ ctx, params, body }) => {
    if (ctx.callerRunId != null) throw new HttpError(403, 'a run cannot create subtasks');
    return subtaskCall(async () => orNotFound(await createFromProposal({ db, jira, id: Number(params.id), entries: body.items, parentKey: body.parent_key }), 'proposal'));
  });
  on('POST', '/api/subtask-proposals/:id/retry-jira', ({ ctx, params, body }) => {
    if (ctx.callerRunId != null) throw new HttpError(403, 'a run cannot create Jira issues');
    return subtaskCall(async () => orNotFound(await retryJira({ db, jira, id: Number(params.id), parentKey: body?.parent_key }), 'proposal'));
  });
  on('POST', '/api/subtask-proposals/:id/dismiss', ({ params }) => subtaskCall(async () => orNotFound(dismissProposal(db, jira, Number(params.id)), 'proposal')));
  on('POST', '/api/tickets/:id/subtasks', ({ ctx, params, body }) => {
    if (ctx.callerRunId != null) throw new HttpError(403, 'a run cannot add subtasks');
    return subtaskCall(async () => {
      const r = orNotFound(await addSubtask({ db, jira, ticketId: Number(params.id), fields: body }), 'ticket');
      return { ticket: ticketWithAgent(db, r.ticket_id), proposal_id: r.proposal_id, jira_key: r.jira_key, jira_error: r.jira_error };
    });
  });
  // Called by a run's MCP server with that run's token (ctx.callerRunId is set by http.js). Never by the UI.
  on('GET', '/api/delegate/reports', ({ ctx }) => {
    if (ctx.callerRunId == null) throw new HttpError(401, 'run token required');
    const s = runner.active.get(ctx.callerRunId);
    if (!s) throw new HttpError(410, 'the delegating run has ended');
    const a = get(db, 'SELECT name FROM agents WHERE id = ?', s.agentId);
    return { caller: { run_id: ctx.callerRunId, agent: a?.name || '', depth: s.depth }, reports: runner.reportsFor(ctx.callerRunId).map(({ name, role, emoji }) => ({ name, role, emoji })), limits: runner.limits() };
  });
  on('POST', '/api/delegate/runs', ({ ctx, body }) => {
    if (ctx.callerRunId == null) throw new HttpError(401, 'run token required');
    try { const r = runner.startChild({ parentRunId: ctx.callerRunId, agent: body.agent, task: body.task }); return { id: r.id, agent: r.agent_name, model: r.model, depth: r.depth }; }
    catch (e) {
      if (e instanceof RunRefused) throw new HttpError(400, e.message);
      throw new HttpError(502, `could not start claude: ${e.message}`);
    }
  });
  // wait_for: parks the caller's ticket on a read-only check. The watch is the root run's (only roots resume).
  on('POST', '/api/delegate/watch', ({ ctx, body }) => {
    if (ctx.callerRunId == null) throw new HttpError(401, 'run token required');
    try { return createWatch({ db, runner, callerRunId: ctx.callerRunId, description: body.description, check: body.check, every_seconds: body.every_seconds, give_up_minutes: body.give_up_minutes }); }
    catch (e) { if (e instanceof WatchRefused) throw new HttpError(400, e.message); throw e; }
  });
  // request_fable: a root run asks Chris to approve one run on Fable. Run token only; the decision is a board route (see below).
  on('POST', '/api/delegate/fable', ({ ctx, body }) => {
    if (ctx.callerRunId == null) throw new HttpError(401, 'run token required');
    try { return createFableRequest({ db, runner, callerRunId: ctx.callerRunId, reason: body.reason }); }
    catch (e) { if (e instanceof FableRefused) throw new HttpError(e.status, e.message); throw e; }
  });
  // propose_subtasks: a root run proposes splitting its ticket. Run token only; creating is a board route (see Subtask proposals below).
  on('POST', '/api/delegate/subtasks', ({ ctx, body }) => {
    if (ctx.callerRunId == null) throw new HttpError(401, 'run token required');
    try { return createProposal({ db, runner, callerRunId: ctx.callerRunId, items: body.items }); }
    catch (e) { if (e instanceof SubtaskRefused) throw new HttpError(e.status, e.message); throw e; }
  });
  // link: an agent records a PR, a test result or any other link on the ticket it works on (the root run's ticket).
  // Source 'claude'; a pull request's state is never taken from the agent; at most MAX_AGENT_LINKS per ticket.
  on('POST', '/api/delegate/link', ({ ctx, body }) => {
    if (ctx.callerRunId == null) throw new HttpError(401, 'run token required');
    const caller = runner.active.get(ctx.callerRunId);
    if (!caller) throw new HttpError(410, 'the calling run has ended');
    const root = get(db, 'SELECT ticket_id FROM runs WHERE id = ?', caller.rootId);
    if (!root) throw new HttpError(404, 'the root run was not found');
    const inferred = inferLink(body.ref, { kind: body.kind || '', jiraSite: getSetting(db, 'jira_base_url') });
    if (!inferred.ok) throw new HttpError(400, inferred.error);
    const known = get(db, 'SELECT 1 FROM links WHERE ticket_id = ? AND kind = ? AND ref = ?', root.ticket_id, inferred.kind, inferred.ref);
    if (!known && get(db, "SELECT COUNT(*) n FROM links WHERE ticket_id = ? AND source = 'claude'", root.ticket_id).n >= MAX_AGENT_LINKS) throw new HttpError(400, `this ticket already has ${MAX_AGENT_LINKS} links recorded by agents; ask Chris to clear some`);
    try {
      const added = addLink(db, root.ticket_id, { kind: inferred.kind, ref: inferred.ref, label: body.label ?? '', state: inferred.kind === 'pr' ? '' : (body.state ?? ''), source: 'claude' });
      if (!added) throw new HttpError(400, 'you removed this link from the ticket; it is not added again');
      let { link, created } = added;
      // A test an agent recorded earlier can be re-recorded with the new outcome (pending -> pass). One you or a hand
      // edit made stays as you left it.
      if (!created && link.kind === 'test' && link.source === 'claude' && (body.state || body.label)) {
        link = updateLink(db, link.id, { ...(body.state ? { state: body.state } : {}), ...(body.label ? { label: body.label } : {}) });
      }
      return { id: link.id, kind: link.kind, ref: link.ref, label: link.label, state: link.state, created };
    } catch (e) { return linkErr(e); }
  });
  on('GET', '/api/delegate/runs/:id', ({ ctx, params }) => {
    if (ctx.callerRunId == null) throw new HttpError(401, 'run token required');
    const r = get(db, 'SELECT id, status, result, error, cost_usd, parent_run_id FROM runs WHERE id = ?', Number(params.id));
    if (!r || r.parent_run_id !== ctx.callerRunId) throw new HttpError(404, 'run not found');
    return { id: r.id, status: r.status, ended: r.status !== 'running', result: r.result, error: r.error, cost_usd: r.cost_usd };
  });

  on('GET', '/api/settings', () => getSettings(db));
  on('PATCH', '/api/settings', ({ body }) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'settings body must be an object');
    const clean = {};
    for (const [k, v] of Object.entries(body)) {
      if (!(k in SETTING_DEFAULTS)) throw new HttpError(400, `unknown setting ${k}`);
      // Written by the inboxes only, so it is dropped from the body (not refused): a client saving a form it read
      // before the token changed must not fail.
      if (['slack_owner_id', 'slack_claude_last', 'teams_last', 'gmail_last', 'gmail_email'].includes(k)) continue;
      let s = String(v ?? '').trim();
      if (k === 'claude_bin' && s) {
        const bad = new HttpError(400, 'claude_bin must be an absolute path to an executable file');
        if (!path.isAbsolute(s)) throw bad;
        try { if (!fs.statSync(s).isFile()) throw bad; fs.accessSync(s, fs.constants.X_OK); } catch { throw bad; }
      }
      if (k === 'default_model' && !MODELS.includes(s)) throw new HttpError(400, `default_model must be one of ${MODELS.join(', ')}`);
      if (k === 'run_budget_usd' && s) {
        if (!(Number.isFinite(Number(s)) && Number(s) >= 0)) throw new HttpError(400, 'run_budget_usd must be a number of dollars or blank');
        s = String(Number(s));
      }
      // Capped at a day: setTimeout overflows past ~35,791 minutes and would fire at once.
      if (k === 'run_timeout_min' && !(/^\d+$/.test(s) && Number(s) <= 1440)) throw new HttpError(400, 'run_timeout_min must be a whole number of minutes, 0 (no limit) to 1440');
      if (k === 'run_idle_min' && !(/^\d+$/.test(s) && Number(s) <= 1440)) throw new HttpError(400, 'run_idle_min must be a whole number of minutes, 0 (off) to 1440');
      if (k === 'run_publish' && !['0', '1'].includes(s)) throw new HttpError(400, 'run_publish must be 0 or 1');
      if (k === 'watcher_sync' && !['0', '1'].includes(s)) throw new HttpError(400, 'watcher_sync must be 0 or 1');
      if (k === 'fable_requests' && !['0', '1'].includes(s)) throw new HttpError(400, 'fable_requests must be 0 or 1');
      if (k === 'subtask_proposals' && !['0', '1'].includes(s)) throw new HttpError(400, 'subtask_proposals must be 0 or 1');
      if (k === 'parallel_runs' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 8)) throw new HttpError(400, 'parallel_runs must be 1 to 8');
      if (k === 'delegate_max_depth' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 5)) throw new HttpError(400, 'delegate_max_depth must be 1 to 5');
      if (k === 'delegate_max_children' && !(/^\d+$/.test(s) && Number(s) <= 20)) throw new HttpError(400, 'delegate_max_children must be 0 (delegation off) to 20');
      if (k === 'delegate_chain_budget_usd' && s) {
        if (!(Number.isFinite(Number(s)) && Number(s) >= 0)) throw new HttpError(400, 'delegate_chain_budget_usd must be a number of dollars or blank');
        s = String(Number(s));
      }
      if (k === 'links_pr_poll_min' && !(/^\d+$/.test(s) && Number(s) <= 120)) throw new HttpError(400, 'links_pr_poll_min must be a whole number of minutes, 0 (off) to 120');
      if (k === 'slack_source' && !['auto', 'claude', 'token'].includes(s)) throw new HttpError(400, 'slack_source must be auto, claude or token');
      if (k === 'slack_claude_poll_min' && !(/^\d+$/.test(s) && Number(s) >= 15 && Number(s) <= 720)) throw new HttpError(400, 'slack_claude_poll_min must be 15 to 720');
      if (k === 'slack_poll_min' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 30)) throw new HttpError(400, 'slack_poll_min must be 1 to 30');
      if (k === 'slack_mention_days' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 30)) throw new HttpError(400, 'slack_mention_days must be 1 to 30');
      if (k === 'jira_team' && s) {
        let t; try { t = JSON.parse(s); } catch { t = null; }
        if (!t || typeof t.id !== 'string' || typeof t.name !== 'string' || !/^[0-9a-f-]{36}$/i.test(t.id)) throw new HttpError(400, 'jira_team must be blank or {"id": team uuid, "name": text}');
        s = JSON.stringify({ id: t.id, name: t.name.slice(0, 120) });
      }
      if (k === 'jira_sprints') {
        let l; try { l = JSON.parse(s || '[]'); } catch { l = null; }
        if (!Array.isArray(l) || l.length > 20 || l.some((x) => !x || !Number.isInteger(x.id) || typeof x.name !== 'string' || !x.name.trim())) throw new HttpError(400, 'jira_sprints must be a list of up to 20 {"id": number, "name": text}');
        s = JSON.stringify(l.map((x) => ({ id: x.id, name: x.name.trim().slice(0, 120) })));
      }
      if (['use_slack', 'use_teams', 'use_gmail', 'use_jira', 'use_monday'].includes(k) && !['0', '1'].includes(s)) throw new HttpError(400, `${k} must be 0 or 1`);
      if (k === 'gmail_source' && !['code', 'claude'].includes(s)) throw new HttpError(400, 'gmail_source must be code or claude');
      if (k === 'gmail_poll_min' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 60)) throw new HttpError(400, 'gmail_poll_min must be 1 to 60');
      if (k === 'comms_poll_min' && !(/^\d+$/.test(s) && Number(s) >= 15 && Number(s) <= 720)) throw new HttpError(400, 'comms_poll_min must be 15 to 720');
      if (k === 'comms_days' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 30)) throw new HttpError(400, 'comms_days must be 1 to 30');
      if (k === 'monday_poll_min' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 60)) throw new HttpError(400, 'monday_poll_min must be 1 to 60');
      if (k === 'monday_boards') {
        let l; try { l = JSON.parse(s || '[]'); } catch { l = null; }
        if (!Array.isArray(l) || l.length > 20 || l.some((x) => !x || typeof x.id !== 'string' || !/^\d+$/.test(x.id) || typeof x.name !== 'string')) throw new HttpError(400, 'monday_boards must be a list of up to 20 {"id": "number", "name": text}');
        s = JSON.stringify(l.map((x) => ({ id: x.id, name: x.name.trim().slice(0, 120) })));
      }
      if (k === 'jira_poll_min' && !(/^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 60)) throw new HttpError(400, 'jira_poll_min must be 1 to 60');
      if (k === 'jira_email') { s = s.toLowerCase(); if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, 'jira_email must be an email address or blank'); }
      if (k === 'jira_base_url' && s) {
        const bad = new HttpError(400, 'jira_base_url must be blank or an https:// site URL such as https://example.atlassian.net');
        let u;
        try { u = new URL(s); } catch { throw bad; }
        if (u.protocol !== 'https:' || u.search || u.hash || u.username || u.password || !['', '/'].includes(u.pathname)) throw bad;
        s = u.origin;
      }
      if (k === 'git_root' && s) {
        const bad = new HttpError(400, 'git_root must be a folder below your home, not / or the home folder itself');
        if (!path.isAbsolute(s)) throw bad;
        let real;
        try { real = fs.realpathSync(s); if (!fs.statSync(real).isDirectory()) throw bad; } catch { throw bad; }
        if (real === path.parse(real).root || real === os.homedir()) throw bad;
      }
      clean[k] = s;
    }
    const old = getSettings(db);
    db.exec('BEGIN');
    try { for (const [k, v] of Object.entries(clean)) setSetting(db, k, v); db.exec('COMMIT'); }
    catch (e) { db.exec('ROLLBACK'); throw e; }
    const now = getSettings(db);
    if (jira && (old.jira_base_url !== now.jira_base_url || old.jira_email !== now.jira_email)) jira.forget(); // the next poll asks /myself on the new site
    // A tool just switched on, or a new choice of boards, syncs now instead of at the next poll. poll() never throws.
    if (jira && old.use_jira !== now.use_jira && now.use_jira === '1') jira.poll();
    if (monday && now.use_monday === '1' && (old.use_monday !== '1' || old.monday_boards !== now.monday_boards)) monday.poll();
    if (comms.gmail?.mode?.() === 'code' && now.use_gmail === '1' && (old.use_gmail !== '1' || old.gmail_source !== 'code')) comms.gmail.poll(); // free; a check through Claude waits for Refresh or the timer
    if ('parallel_runs' in clean) subtaskQueue.pump(); // a higher limit frees slots now: queued subtasks start without waiting for a run to end
    return now;
  });
  on('POST', '/api/settings/detect-claude', async () => {
    const candidates = candidateBinaries();
    const current = getSettings(db).claude_bin;
    const first = candidates[0]?.path || '';
    const [curV, firstV] = await Promise.all([current ? probeVersionAsync(current) : '', first && first !== current ? probeVersionAsync(first) : '']);
    return { candidates, current: current ? { path: current, version: curV } : null, first_version: first ? (first === current ? curV : firstV) : '' };
  });

  on('GET', '/api/models', () => ({ models: MODELS, default: DEFAULT_MODEL }));
  const withRunning = (rows) => { const running = new Set(runner.runningAgentIds()); return rows.map((a) => ({ ...a, running: running.has(a.id) })); };
  const treeRunning = (nodes) => { const running = new Set(runner.runningAgentIds()); const mark = (n) => ({ ...n, running: running.has(n.id), children: n.children.map(mark) }); return nodes.map(mark); };
  on('GET', '/api/agents', ({ query }) => withRunning(listAgents(db, { all: query.all === '1' || query.all === 'true' })));
  on('GET', '/api/agents/tree', () => treeRunning(agentTree(db)));
  on('GET', '/api/agents/:id', ({ params }) => { const a = parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', Number(params.id))); if (!a) throw new HttpError(404, 'agent not found'); return a; });
  on('POST', '/api/agents', ({ body }) => {
    const f = validateAgent(body);
    if (get(db, 'SELECT id FROM agents WHERE name = ?', f.name)) throw new HttpError(409, 'an agent with that name exists');
    checkReportsTo(db, null, f.reports_to);
    const keys = Object.keys(f);
    const r = run(db, `INSERT INTO agents (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...keys.map((k) => f[k]));
    return parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', r.lastInsertRowid));
  });
  on('PATCH', '/api/agents/:id', ({ params, body }) => {
    const id = Number(params.id);
    if (!get(db, 'SELECT id FROM agents WHERE id = ?', id)) throw new HttpError(404, 'agent not found');
    const f = validateAgent(body, true);
    if ('name' in f && get(db, 'SELECT id FROM agents WHERE name = ? AND id <> ?', f.name, id)) throw new HttpError(409, 'an agent with that name exists');
    if ('reports_to' in f) checkReportsTo(db, id, f.reports_to);
    update(db, 'agents', id, f);
    return parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', id));
  });
  on('DELETE', '/api/agents/:id', ({ params }) => { run(db, 'DELETE FROM agents WHERE id = ?', Number(params.id)); return { ok: true }; });
  // Team files: export chosen agents, preview and import a file, or the built-in starter team ({ starter: true }).
  // TeamFileError is a plain 400; the file text is parsed again on import, so nothing the browser says about the preview is trusted.
  const teamCall = (fn) => { try { return fn(); } catch (e) { if (e instanceof TeamFileError) throw new HttpError(400, e.message); throw e; } };
  const teamText = (body) => (body.starter === true ? starterTeamText() : String(body.text ?? ''));
  on('POST', '/api/team/export', ({ body }) => teamCall(() => saveTeamFile(buildTeamFile(db, body.ids, { appVersion: cfg.version || '' }), teamIo)));
  on('POST', '/api/team/preview', ({ body }) => teamCall(() => previewTeam(db, parseTeamFile(teamText(body)))));
  on('POST', '/api/team/import', ({ body }) => teamCall(() => applyTeam(db, parseTeamFile(teamText(body)), { choices: body.choices && typeof body.choices === 'object' ? body.choices : {}, withPermissions: body.with_permissions === true })));

  on('GET', '/api/skills', () => all(db, 'SELECT * FROM skills ORDER BY name'));
  on('POST', '/api/skills/refresh', () => ({ count: refreshSkills(db, cfg.claudeHome) }));
  on('POST', '/api/skills', ({ body }) => { const name = String(body.name || '').trim(); if (!name) throw new HttpError(400, 'name required'); run(db, "INSERT OR IGNORE INTO skills (name, description, source) VALUES (?, ?, 'manual')", name, String(body.description || '')); return { ok: true }; });

  on('POST', '/api/sync/watcher', () => syncWatcher(db, cfg.watcherState));
  on('POST', '/api/sync/paperclip', () => ({ imported: importPaperclipAgents(db, cfg.paperclipRoot) }));

  on('POST', '/api/import/markdown', ({ body }) => {
    const area = body.area === 'home' ? 'home' : 'work';
    if (body.path) return { ...importMarkdownFile(db, String(body.path), { defaultArea: area }), path: body.path };
    if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'send text or path');
    return importMarkdown(db, body.text, { defaultArea: area, sourceName: body.name || `paste-${Date.now()}` });
  });
  on('POST', '/api/import/markdown/preview', ({ body }) => parseMarkdown(String(body.text || ''), { defaultArea: body.area === 'home' ? 'home' : 'work', sourceName: body.name || 'paste' }));

  return async function handle(method, pathname, query, body, ctx = {}) {
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = pathname.match(r.re);
      if (!m) continue;
      return r.handler({ params: m.groups || {}, query, body: body || {}, ctx });
    }
    throw new HttpError(404, `no route ${method} ${pathname}`);
  };
}

export { HttpError };
