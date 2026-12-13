import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { makeApi } from '../src/api.js';
import { seedAgents } from '../src/seed.js';
import { Runner } from '../src/runner/runner.js';
import { UsageScanner } from '../src/usage/scanner.js';
import { WatchMonitor } from '../src/runner/watch-monitor.js';
import { SubtaskQueue } from '../src/runner/subtask-queue.js';

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
export const FAKE_CLAUDE = path.join(FIXTURES, 'fake-claude');

export function testCfg() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-board-'));
  fs.mkdirSync(path.join(tmp, 'git', 'data-domain-policy'), { recursive: true });
  return {
    dbPath: ':memory:', watcherState: path.join(FIXTURES, 'state.json'), paperclipRoot: path.join(tmp, 'nope'),
    claudeHome: path.join(tmp, 'nope'), gitRoot: path.join(tmp, 'git'), workspaceRoot: path.join(tmp, 'workspaces'), mcpDir: path.join(tmp, 'mcp'), tmp,
    delegatePollMs: 30,
  };
}

// `jira` is a JiraSync or a function (db) => JiraSync (the db is made here).
export function testApp({ jira = null, login = null, links = null, revealPath = null, downloads = null } = {}) {
  const cfg = testCfg();
  const db = openDb(cfg.dbPath);
  seedAgents(db);
  const runner = new Runner({ db, cfg, bin: FAKE_CLAUDE });
  const sync = typeof jira === 'function' ? jira(db) : jira;
  const usage = new UsageScanner({ db, root: cfg.claudeHome, log: () => {} });
  const watch = new WatchMonitor({ db, runner }); // not started: tests drive tick() and checkNow() themselves
  const queue = new SubtaskQueue({ db, runner });
  const linkMonitor = typeof links === 'function' ? links(db) : links; // a LinkMonitor, or (db) => LinkMonitor; none by default
  const downloadsDir = downloads || path.join(cfg.tmp, 'downloads');
  const api = makeApi({ db, cfg, runner, jira: sync, usage, login, watch, links: linkMonitor, revealPath, subtaskQueue: queue, team: { downloads: downloadsDir, reveal: () => {} } });
  return { db, cfg, api, runner, queue, jira: sync, usage, login, watch, links: linkMonitor, downloads: downloadsDir };
}

export const ended = (runner, id) => new Promise((res) => {
  const h = (ev) => { if (ev.run_id === id && ev.kind === 'end') { runner.off('event', h); res(ev); } };
  runner.on('event', h);
});
