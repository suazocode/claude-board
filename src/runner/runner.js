import { spawn, execFileSync } from 'node:child_process';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { get, run as dbRun, all, parseRow, addEvent } from '../db.js';
import { resolveModel } from '../agents.js';
import { GATED_MODELS } from '../models.js';
import { getSetting } from '../settings.js';
import { buildArgs } from './args.js';
import { resolveCwd, checkPrompt, UUID } from './policy.js';
import { childEnv, resolveBinary } from './claude-bin.js';
import { killTree, treeSpawnOptions, isWin, findWinExe, winSystemDir } from './platform.js';
import { parseLine, makeLineSplitter } from './stream.js';
import { buildPrompt, buildChildPrompt } from './prompt.js';
import { checkDelegation, childBudget } from './limits.js';
import { writeMcpConfig, removeMcpConfig } from './mcp-config.js';
import { applyRecap } from './recap.js';
import { detectLinks } from '../links/detect.js';

export const MCP_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mcp-server.js');

// Claude's own wording when its login is missing or lapsed; the retry below only fires on these.
const AUTH_FAILURE = /not logged in|please run \/login|invalid api key|oauth token (has )?(expired|revoked)|authentication_error/i;
export const isAuthFailure = (text) => AUTH_FAILURE.test(String(text || ''));
const AUTH_RETRY_MS = [3000, 15000, 45000];

// A ticket's scratch folder gets a git repository of its own. claude looks for the enclosing repository at start-up, and when the
// folder sits inside a big one (a home folder that is itself a repository, with OneDrive and Library in it) the start-up stalls
// for minutes; measured: over 60 s inside the home repo, 7 s with a repo of its own. Best effort: no git, no repo.
const GIT_CANDIDATES = ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app/Contents/Developer/usr/bin/git'];
export function findGit({ platform = process.platform, env = process.env } = {}) {
  if (isWin(platform)) return findWinExe('git', [['ProgramFiles', 'Git', 'cmd'], ['LOCALAPPDATA', 'Programs', 'Git', 'cmd']], env);
  return GIT_CANDIDATES.find((g) => fs.existsSync(g)) || '';
}
export function ensureScratchRepo(dir) {
  try {
    if (fs.existsSync(path.join(dir, '.git'))) return true;
    const git = findGit();
    if (!git) return false;
    execFileSync(git, ['init', '-q'], { cwd: dir, timeout: 10000, stdio: 'ignore', windowsHide: true, env: { PATH: isWin() ? winSystemDir() : '/usr/bin:/bin', HOME: os.homedir(), GIT_CONFIG_NOSYSTEM: '1' } });
    return true;
  } catch { return false; }
}

export class RunRefused extends Error {}
const refuse = (fn) => { try { return fn(); } catch (e) { throw e instanceof RunRefused ? e : new RunRefused(e.message); } };
const STALE = 'the board stopped while this run was in progress';
const CHILD_SUMMARY = 'SELECT r.id, r.parent_run_id, r.depth, r.model, r.status, r.cost_usd, r.task, r.error, a.name AS agent_name, a.emoji AS agent_emoji FROM runs r LEFT JOIN agents a ON a.id = r.agent_id WHERE r.id = ?';

// Owns every claude child process. One root run per ticket at a time; a root run may start child runs
// (delegation) on the same ticket. Emits 'event' with { run_id, ticket_id, kind: init | tool | text | result |
// end | child, ... } for the SSE stream; child events are emitted under the root run's id.
export class Runner extends EventEmitter {
  constructor({ db, cfg, bin = '', spawnImpl = spawn, notify = () => {}, baseUrl = '' }) {
    super();
    this.setMaxListeners(200);
    this.db = db; this.cfg = cfg; this.binOverride = bin; this.spawnImpl = spawnImpl; this.notify = notify;
    this.detectLinks = detectLinks; // replaceable in tests: a failure here must never fail a run
    this.baseUrl = baseUrl;   // set by server.js once it is listening; delegation is off until then
    this.active = new Map();  // run id -> state (see #launch)
    this.tokens = new Map();  // delegation token -> run id
    // Runs left 'running' by a crash or a hard quit have no process any more; close them.
    for (const s of all(db, "SELECT id, ticket_id, agent_id FROM runs WHERE status = 'running'")) {
      dbRun(db, "UPDATE runs SET status = 'failed', error = ?, ended_at = datetime('now') WHERE id = ?", STALE, s.id);
      dbRun(db, 'INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, ?, ?, ?, ?)', s.ticket_id, 'system', s.agent_id, s.id, `Run failed: ${STALE}`);
    }
    // No run is active yet, so any config file left in the folder is from a crash; its token is dead anyway.
    try { for (const n of fs.readdirSync(cfg.mcpDir)) if (n.endsWith('.json')) fs.unlinkSync(path.join(cfg.mcpDir, n)); } catch { /* no folder */ }
  }

  bin() { return this.binOverride || resolveBinary(getSetting(this.db, 'claude_bin')); }
  publish() { return getSetting(this.db, 'run_publish') === '1'; }
  // Agents may be told about request_fable: the board is listening (so the tool exists) and Settings allows it.
  fableOn() { return !!this.baseUrl && getSetting(this.db, 'fable_requests') === '1'; }
  // Agents may be told about propose_subtasks: the board is listening (so the tool exists) and Settings allows it.
  subtasksOn() { return !!this.baseUrl && getSetting(this.db, 'subtask_proposals') === '1'; }
  isScratch(cwd) { return !!cwd && String(cwd).startsWith(path.resolve(this.cfg.workspaceRoot) + path.sep); }
  activeRunId(ticketId) { for (const [id, s] of this.active) if (s.ticketId === ticketId && s.parentId == null) return id; return null; }
  runningTicketIds() { return [...new Set([...this.active.values()].map((s) => s.ticketId))]; }
  runningAgentIds() { return [...new Set([...this.active.values()].map((s) => s.agentId).filter((x) => x != null))]; }
  runsOnTicket(ticketId) { return [...this.active].filter(([, s]) => s.ticketId === ticketId).map(([id]) => id); }
  activeRoots() { return [...this.active].filter(([, s]) => s.parentId == null).map(([id, s]) => ({ run_id: id, ticket_id: s.ticketId, agent_id: s.agentId })); }
  callerFor(token) { return token ? this.tokens.get(token) ?? null : null; }
  reportsOf(agentId) { return all(this.db, 'SELECT id, name, role, emoji FROM agents WHERE reports_to = ? AND active = 1 ORDER BY name', agentId); }
  // The reports a run was launched with: empty when delegation was off or too deep for it then.
  reportsFor(runId) { const s = this.active.get(runId); return s ? s.reports : []; }
  limits() {
    const n = (k) => Number(getSetting(this.db, k)) || 0;
    return { maxDepth: n('delegate_max_depth') || 1, maxChildren: n('delegate_max_children'), chainBudget: n('delegate_chain_budget_usd') };
  }
  canDelegate(depth) { const { maxDepth, maxChildren } = this.limits(); return !!this.baseUrl && maxChildren > 0 && depth + 1 < maxDepth; }
  // Active runs anywhere below runId (children, grandchildren...), from the rows so an ended middle link still connects.
  descendants(runId) {
    const ids = all(this.db, 'WITH RECURSIVE d(id) AS (SELECT id FROM runs WHERE parent_run_id = ? UNION ALL SELECT r.id FROM runs r JOIN d ON r.parent_run_id = d.id) SELECT id FROM d', runId).map((r) => r.id);
    return ids.filter((id) => this.active.has(id));
  }
  // What the chain has spent or reserved. Ended runs count their cost, or their cap when no cost came back
  // (stopped, timed out or crashed before the CLI's result line). Active runs reserve their whole cap, the root's
  // own cap included on purpose: conservative, per the plan's decisions. An uncapped run reserves 0.
  chainCost(rootId) {
    const ended = get(this.db, "SELECT COALESCE(SUM(COALESCE(cost_usd, budget_usd, 0)), 0) c FROM runs WHERE root_run_id = ? AND status <> 'running'", rootId).c;
    const reserved = [...this.active.values()].filter((s) => s.rootId === rootId).reduce((n, s) => n + (s.budget || 0), 0);
    return Math.round((ended + reserved) * 100) / 100;
  }
  childSummary(runId) { return get(this.db, CHILD_SUMMARY, runId); }
  // Output from a run counts as activity for it and for every run above it: a parent waiting on a delegate call is silent itself.
  #touch(runId) {
    const now = Date.now();
    for (let id = runId, n = 0; id != null && n < 20; n++) {
      const s = this.active.get(id);
      if (!s) break;
      s.lastOutput = now;
      id = s.parentId;
    }
  }
  // NULL inherits (ticket, then agent, then the setting); 0 means explicitly no cap (args.js drops <= 0).
  ownBudget(ticket, agent) {
    const pick = (v) => (v == null ? undefined : v);
    const setting = Number(getSetting(this.db, 'run_budget_usd'));
    return pick(ticket.budget_usd) ?? pick(agent.max_budget_usd) ?? (Number.isFinite(setting) && setting > 0 ? setting : null);
  }

  // A root run, started by Chris from the thread or the card.
  // modelOverride: a gated model for this launch only (Fable). It needs fableRequestId, an approved request on this ticket that no run has used.
  // author: who the message comes from in the thread ('system' when the board resumes a parked ticket).
  start({ ticketId, agentId = null, text = '', author = 'you', modelOverride = '', fableRequestId = null }) {
    const db = this.db;
    const ticket = parseRow(get(db, 'SELECT * FROM tickets WHERE id = ?', ticketId));
    if (!ticket) throw new RunRefused('ticket not found');
    if (this.runsOnTicket(ticketId).length) throw new RunRefused('a run is already in progress for this ticket');
    const aid = agentId ?? ticket.agent_id ?? get(db, "SELECT id FROM agents WHERE name IN ('Task Orchestrator', 'CEO') ORDER BY name = 'Task Orchestrator' DESC LIMIT 1")?.id ?? null;
    const agent = aid ? parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', aid)) : null;
    if (!agent) throw new RunRefused('pick an agent first');
    const gated = modelOverride ? this.#gatedModel(ticketId, modelOverride, fableRequestId) : '';
    const model = gated || ticket.model_override || resolveModel(db, agent.id);
    const gitRoot = getSetting(db, 'git_root') || this.cfg.gitRoot;
    const cwd = refuse(() => resolveCwd({ cwd: ticket.cwd, repo: ticket.repo || agent.default_repo, gitRoot, workspaceRoot: this.cfg.workspaceRoot, ticketId }));
    // The session to continue: the latest root run that finished, or that a run limit cut short (its session is intact on disk).
    let previous = get(db, `SELECT id, session_id FROM runs WHERE ticket_id = ? AND agent_id = ? AND session_id <> '' AND cwd = ? AND parent_run_id IS NULL
      AND (status = 'done' OR (status = 'failed' AND (error LIKE 'no output for%' OR error LIKE 'ran past the%'))) ORDER BY id DESC LIMIT 1`, ticketId, agent.id, cwd);
    if (previous && !UUID.test(previous.session_id)) previous = null;
    const resume = !!previous;
    const sessionId = resume ? previous.session_id : crypto.randomUUID();
    // First message: the last few comments for context. Resume: only comments added by hand since the previous run.
    const comments = resume
      ? all(db, "SELECT author, body FROM comments WHERE ticket_id = ? AND run_id IS NULL AND author <> 'system' AND id > (SELECT COALESCE(MAX(id), 0) FROM comments WHERE run_id = ?) ORDER BY id", ticketId, previous.id)
      : all(db, 'SELECT author, body FROM comments WHERE ticket_id = ? ORDER BY id DESC LIMIT 6', ticketId).reverse();
    const reports = this.canDelegate(0) ? this.reportsOf(agent.id) : [];
    const prompt = refuse(() => checkPrompt(buildPrompt({ ticket, agent, text, resume, comments, cwd, reports, publish: this.publish(), scratch: this.isScratch(cwd), fable: this.fableOn(), subtasks: this.subtasksOn() && !ticket.parent_id })));
    const launched = this.#launch({ ticket, agent, model, cwd, prompt, budget: this.ownBudget(ticket, agent), sessionId, resume, parentId: null, rootId: null, depth: 0, task: '', text, author, reports, delegatedBy: '', gated: !!gated });
    // The approval is spent the moment the run exists, so it cannot start a second one.
    if (gated) dbRun(db, 'UPDATE model_requests SET resumed_run_id = ? WHERE id = ?', launched.id, fableRequestId);
    return launched;
  }

  // A gated model runs only for one approved request on this ticket that no run has used yet.
  #gatedModel(ticketId, model, requestId) {
    if (!GATED_MODELS.includes(model)) throw new RunRefused(`model not allowed: ${model}`);
    const ok = requestId != null && get(this.db, "SELECT 1 FROM model_requests WHERE id = ? AND ticket_id = ? AND model = ? AND status = 'approved' AND resumed_run_id IS NULL", requestId, ticketId, model);
    if (!ok) throw new RunRefused(`no approved request covers ${model} on this ticket`);
    return model;
  }

  // A child run, asked for by a running parent through the delegate tool. Same ticket, same folder, fresh session.
  startChild({ parentRunId, agent: agentName, task }) {
    const db = this.db;
    const parent = this.active.get(parentRunId);
    if (!parent || parent.ended) throw new RunRefused('the delegating run is no longer active');
    const name = String(agentName ?? '').trim();
    const t = String(task ?? '').trim();
    if (!t) throw new RunRefused('task is empty');
    if (!parent.reports.length) throw new RunRefused('this run cannot delegate');
    const hit = parent.reports.find((a) => a.name.toLowerCase() === name.toLowerCase());
    if (!hit) throw new RunRefused(`${name || '(blank)'} is not one of your direct reports`);
    const agent = parseRow(get(db, 'SELECT * FROM agents WHERE id = ?', hit.id));
    const { maxDepth, maxChildren, chainBudget } = this.limits();
    const children = get(db, 'SELECT count(*) n FROM runs WHERE parent_run_id = ?', parentRunId).n;
    const chainCost = this.chainCost(parent.rootId);
    const why = checkDelegation({ depth: parent.depth, maxDepth, children, maxChildren, chainCost, chainBudget });
    if (why) throw new RunRefused(why);
    const ticket = parseRow(get(db, 'SELECT * FROM tickets WHERE id = ?', parent.ticketId));
    if (!ticket) throw new RunRefused('ticket not found');
    const parentAgent = get(db, 'SELECT name FROM agents WHERE id = ?', parent.agentId)?.name || 'your manager';
    const depth = parent.depth + 1;
    const reports = this.canDelegate(depth) ? this.reportsOf(agent.id) : [];
    const prompt = refuse(() => checkPrompt(buildChildPrompt({ ticket, agent, parentAgent, task: t, cwd: parent.cwd, reports, publish: this.publish(), scratch: this.isScratch(parent.cwd) })));
    // The report's own model and cap: the ticket's overrides are for the root run.
    const budget = childBudget({ own: agent.max_budget_usd ?? (Number(getSetting(db, 'run_budget_usd')) || null), chainBudget, chainCost });
    return this.#launch({ ticket, agent, model: resolveModel(db, agent.id), cwd: parent.cwd, prompt, budget, sessionId: crypto.randomUUID(), resume: false, parentId: parentRunId, rootId: parent.rootId, depth, task: t, text: '', reports, delegatedBy: parentAgent });
  }

  #launch({ ticket, agent, model, cwd, prompt, budget, sessionId, resume, parentId, rootId, depth, task, text, author = 'you', reports, delegatedBy, gated = false }) {
    const db = this.db;
    const bin = this.bin();
    if (!bin || !fs.existsSync(bin)) throw new RunRefused('claude binary not set or missing: open Settings');
    const minutes = Number(getSetting(db, 'run_timeout_min'));
    // Two limits: the ceiling is wall clock for one process; the idle limit fires after a stretch with no output at all
    // (a root waiting on a delegate call counts its children's output). cfg.ceilingMs / cfg.idleMs override them in tests.
    const ceilingMs = this.cfg.ceilingMs ?? Math.max(minutes, 0) * 60000;
    const idleMs = this.cfg.idleMs ?? Math.max(Number(getSetting(db, 'run_idle_min')) || 0, 0) * 60000;
    const asMin = (ms) => Math.round((ms / 60000) * 100) / 100;
    // A delegate call lasts as long as the child run: let it outlast the run timeout so neither the CLI nor the MCP server cuts it short.
    const delegateMs = ((Math.max(minutes, 0) || 180) + 5) * 60000;
    // Every run gets its own token and MCP config once the board is listening: wait_for for all, delegate only with reports.
    const token = this.baseUrl ? crypto.randomBytes(24).toString('hex') : '';
    const mcpConfig = token
      ? writeMcpConfig({ dir: path.resolve(this.cfg.mcpDir), name: sessionId, serverScript: MCP_SERVER, execPath: process.execPath, baseUrl: this.baseUrl, token, pollMs: this.cfg.delegatePollMs || 1500, maxMs: delegateMs })
      : '';
    // Anything that throws between writing the config and the spawn must not leave the file (and its token) behind.
    let args, runId;
    try {
      args = refuse(() => buildArgs({ model, systemPrompt: agent.system_prompt, tools: agent.allowed_tools, budgetUsd: budget, permissionMode: agent.permission_mode, sessionId, resume, mcpConfig, delegate: reports.length > 0, directsOnly: !!agent.directs_only, allowGated: gated, fable: parentId == null, subtasks: parentId == null }));
      // Only the board's own workspace folders are created; a repo folder must already exist.
      if (this.isScratch(cwd)) { fs.mkdirSync(cwd, { recursive: true }); ensureScratchRepo(cwd); }
      else if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new RunRefused(`repo folder not found: ${cwd}`);
      const r = dbRun(db, 'INSERT INTO runs (ticket_id, agent_id, parent_run_id, root_run_id, depth, task, session_id, model, status, prompt, cwd, budget_usd) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', ticket.id, agent.id, parentId, rootId, depth, task, sessionId, model, 'running', prompt, cwd, budget ?? null);
      runId = Number(r.lastInsertRowid);
      if (rootId == null) dbRun(db, 'UPDATE runs SET root_run_id = ? WHERE id = ?', runId, runId);
      if (text.trim()) dbRun(db, 'INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, ?, ?, ?, ?)', ticket.id, author, agent.id, runId, text.trim());
      addEvent(db, ticket.id, 'run', parentId != null ? `run #${runId}: ${delegatedBy} delegated to ${agent.name} (${model})` : `run #${runId} started with ${agent.name} (${model})${resume ? ', resuming the session' : ''}`);
    } catch (e) { removeMcpConfig(mcpConfig); throw e; }
    const root = rootId ?? runId;

    const env = childEnv(process.env);
    if (mcpConfig) env.MCP_TOOL_TIMEOUT = String(delegateMs);
    const state = { child: null, ticketId: ticket.id, agentId: agent.id, parentId, rootId: root, depth, cwd, budget, token, mcpConfig, reports, text: '', stderr: '', result: null, ended: false, stopped: false, stopReason: '', limit: '', lastOutput: Date.now(), idleTimer: null };
    this.active.set(runId, state);
    if (token) this.tokens.set(token, runId);
    const emit = (ev) => this.emit('event', { run_id: runId, ticket_id: ticket.id, ...ev });
    const authDelays = this.cfg.authRetryMs || AUTH_RETRY_MS;
    state.authTries = 0; state.retryTimer = null;
    // Starts one claude process for this run. The first call throws if it cannot start (start() reports that to the caller);
    // later calls come from the auth retry timer, so they close the run instead of throwing.
    const begin = () => {
      state.text = ''; state.stderr = ''; state.result = null;
      let child;
      // treeSpawnOptions: the child is started so that killTree can end it with its children, so Stop and shutdown can take its tool children (builds, dbt) with it.
      try { child = this.spawnImpl(bin, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], ...treeSpawnOptions() }); }
      catch (e) {
        this.finish(runId, { status: 'failed', error: e.message });
        throw e;
      }
      state.child = child;
      let timer = null;
      // Ends the process for a limit; the close handler then records the reason. SIGKILL follows if SIGTERM is ignored.
      const overLimit = (reason) => {
        if (state.ended || state.stopped || state.limit) return;
        state.limit = reason;
        killTree(child, 'SIGTERM');
        const k = setTimeout(() => { if (!state.ended) killTree(child, 'SIGKILL'); }, 5000);
        k.unref?.();
      };
      // One timer, re-armed for what is left when it fires early: output only moves state.lastOutput (see #touch).
      const armIdle = () => {
        if (!(idleMs > 0)) return;
        const left = state.lastOutput + idleMs - Date.now();
        state.idleTimer = setTimeout(() => {
          state.idleTimer = null;
          if (state.ended) return;
          if (Date.now() - state.lastOutput >= idleMs) overLimit(`no output for ${asMin(idleMs)} min (idle limit)`);
          else armIdle();
        }, Math.max(left, 5));
      };
      const clearTimers = () => { if (timer) clearTimeout(timer); if (state.idleTimer) { clearTimeout(state.idleTimer); state.idleTimer = null; } };
      try {
        const onLine = makeLineSplitter((line) => {
          const ev = parseLine(line);
          if (!ev) return;
          if (ev.kind === 'text') state.text += ev.text;
          if (ev.kind === 'result') state.result = ev;
          emit(ev);
        });
        // A spawn that fails late (EMFILE/ENFILE) hands back a child with no stdio and never emits close; the catch below closes the run.
        child.stdout.setEncoding('utf8'); child.stdout.on('data', (c) => { this.#touch(runId); onLine(c); });
        child.stderr.setEncoding('utf8'); child.stderr.on('data', (c) => { this.#touch(runId); state.stderr = (state.stderr + c).slice(-20000); });
        timer = ceilingMs > 0 ? setTimeout(() => overLimit(`ran past the ${asMin(ceilingMs)} min ceiling`), ceilingMs) : null;
        state.lastOutput = Date.now();
        armIdle();
        child.on('error', (e) => { clearTimers(); this.finish(runId, { status: 'failed', error: e.message }); });
        child.on('close', (code) => {
          onLine.flush();
          clearTimers();
          const res = state.result;
          if (state.stopped) this.finish(runId, { status: 'stopped', error: state.stopReason || 'stopped by Chris', result: state.text, exit_code: code });
          else if (state.limit) this.finish(runId, { status: 'failed', error: state.limit, result: state.text, exit_code: code });
          else if (res && res.ok) this.finish(runId, { status: 'done', result: res.text || state.text, cost_usd: res.cost_usd, session_id: UUID.test(String(res.session_id)) ? res.session_id : sessionId, exit_code: code });
          else {
            const error = res?.error || state.stderr.trim().split('\n').slice(-5).join('\n') || `claude exited with code ${code}`;
            // "Not logged in" is often momentary (the CLI refreshing its login while another claude does the same, a locked
            // keychain right after wake). Nothing ran yet, so run it again a few times before reporting a failure.
            if (isAuthFailure(error) && !state.text.trim() && state.authTries < authDelays.length) {
              const wait = authDelays[state.authTries++];
              emit({ kind: 'text', text: `(Claude reported it was not logged in; trying again in ${Math.round(wait / 1000)}s, attempt ${state.authTries + 1})\n` });
              state.retryTimer = setTimeout(() => {
                state.retryTimer = null;
                if (state.ended || state.stopped) return;
                try { begin(); } catch (e) { console.error('run retry failed', e); }
              }, wait);
              state.retryTimer.unref?.();
              return;
            }
            const tried = state.authTries ? `: still failing after ${state.authTries + 1} tries, in a terminal run claude and type /login, then run this again` : '';
            this.finish(runId, { status: 'failed', error: isAuthFailure(error) ? `Claude is not logged in${tried} (${error})` : error, result: state.text, cost_usd: res?.cost_usd ?? null, exit_code: code });
          }
        });
        child.stdin.on('error', () => {}); // the child may exit before reading stdin (e.g. bad binary); the close handler reports it
        child.stdin.end(prompt);
      } catch (e) {
        clearTimers();
        killTree(child, 'SIGKILL');
        this.finish(runId, { status: 'failed', error: `could not start claude: ${e.message}` });
        throw e;
      }
    };
    begin();
    if (parentId != null) this.emit('event', { run_id: root, ticket_id: ticket.id, kind: 'child', child: this.childSummary(runId) });
    return { id: runId, ticket_id: ticket.id, agent_id: agent.id, agent_name: agent.name, model, session_id: sessionId, cwd, resume, depth, parent_run_id: parentId };
  }

  finish(runId, { status, result = '', error = '', cost_usd = null, session_id = null, exit_code = null, notify = true }) {
    const state = this.active.get(runId);
    if (!state || state.ended) return;
    state.ended = true;
    if (state.retryTimer) { clearTimeout(state.retryTimer); state.retryTimer = null; }
    if (state.idleTimer) { clearTimeout(state.idleTimer); state.idleTimer = null; }
    this.active.delete(runId);
    if (state.token) this.tokens.delete(state.token);
    removeMcpConfig(state.mcpConfig);
    // Children never outlive their parent: whatever ended this run ends theirs.
    for (const id of this.descendants(runId)) this.stop(id, 'parent run ended');
    const db = this.db;
    let ticketId = state.ticketId;
    try {
      dbRun(db, "UPDATE runs SET status = ?, result = ?, error = ?, cost_usd = ?, exit_code = ?, session_id = COALESCE(?, session_id), ended_at = datetime('now') WHERE id = ?", status, result, error, cost_usd, exit_code, session_id, runId);
      const row = get(db, 'SELECT * FROM runs WHERE id = ?', runId);
      if (!row) { this.emit('event', { run_id: runId, ticket_id: ticketId, kind: 'end', status, error: 'ticket deleted' }); return; }
      ticketId = row.ticket_id;
      const body = status === 'done' ? (result || '(no text)') : `Run ${status}: ${error}${result ? `\n\n${result}` : ''}`;
      dbRun(db, 'INSERT INTO comments (ticket_id, author, agent_id, run_id, body) VALUES (?, ?, ?, ?, ?)', ticketId, status === 'done' ? 'claude' : 'system', row.agent_id, runId, body);
      addEvent(db, ticketId, 'run', `run #${runId} ${status}${cost_usd != null ? ` ($${Number(cost_usd).toFixed(2)})` : ''}`);
      if (status === 'done' && state.depth === 0) applyRecap(db, ticketId, result);
      if (status === 'done' && state.depth === 0) { try { this.detectLinks(db, ticketId, result); } catch (e) { console.error('link detect failed', e); } }
      dbRun(db, "UPDATE tickets SET updated_at = datetime('now') WHERE id = ?", ticketId);
    } catch (e) {
      console.error('run finish failed', e);
    }
    this.emit('event', { run_id: runId, ticket_id: ticketId, kind: 'end', status, error, cost_usd });
    if (state.parentId != null) { this.emit('event', { run_id: state.rootId, ticket_id: ticketId, kind: 'child', child: this.childSummary(runId) }); return; } // children do not notify
    if (notify) {
      try {
        const t = get(db, 'SELECT title FROM tickets WHERE id = ?', ticketId);
        this.notify({ title: status === 'done' ? 'Run finished' : `Run ${status}`, body: t?.title || '', ticket_id: ticketId });
      } catch (e) { console.error('run notify failed', e); }
    }
  }

  // Stops a run and everything below it. The reason lands in runs.error.
  stop(runId, reason = 'stopped by Chris') {
    const s = this.active.get(runId);
    if (!s) return false;
    if (s.stopped) return true; // already stopping: keep the first reason, no second SIGKILL timer
    for (const id of this.descendants(runId)) this.stop(id, reason);
    s.stopped = true; s.stopReason = reason;
    if (s.retryTimer) { this.finish(runId, { status: 'stopped', error: reason, result: s.text }); return true; } // between login retries no process is running
    killTree(s.child, 'SIGTERM');
    const t = setTimeout(() => { if (!s.ended) killTree(s.child, 'SIGKILL'); }, 5000);
    t.unref?.();
    return true;
  }

  // On quit: kill every child and close its row now, because the process may exit before 'close' fires.
  stopAll({ reason = 'board shut down' } = {}) {
    for (const [id, s] of [...this.active]) {
      s.stopped = true; s.stopReason = reason;
      killTree(s.child, 'SIGTERM');
      killTree(s.child, 'SIGKILL'); // the process exits right after this; nothing waits for a graceful stop
      this.finish(id, { status: 'stopped', error: reason, result: s.text, notify: false });
    }
  }
}
