import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './src/config.js';
import { openDb } from './src/db.js';
import { makeApi } from './src/api.js';
import { makeSecrets } from './src/slack/secrets.js';
import { SlackInbox } from './src/slack/inbox.js';
import { ClaudeSlack } from './src/slack/claude-source.js';
import { SlackHub } from './src/slack/hub.js';
import { ClaudeInbox } from './src/comms/inbox.js';
import { GmailHub, GmailImap } from './src/gmail/inbox.js';
import { JiraSync } from './src/jira/sync.js';
import { MondaySync } from './src/monday/sync.js';
import { UsageScanner } from './src/usage/scanner.js';
import { LoginMonitor } from './src/runner/login.js';
import { seedAll, seedOrgChart, seedStarter } from './src/seed.js';
import { Share } from './src/share.js';
import { syncWatcher } from './src/sources/watcher.js';
import { createHandler } from './src/http.js';
import { getSetting } from './src/settings.js';
import { Runner } from './src/runner/runner.js';
import { WatchMonitor } from './src/runner/watch-monitor.js';
import { SubtaskQueue } from './src/runner/subtask-queue.js';
import { LinkMonitor } from './src/links/monitor.js';
import { streamRun } from './src/runner/sse.js';

const db = openDb(config.dbPath);
const firstRun = !db.prepare('SELECT 1 FROM agents LIMIT 1').get();
const watcherOn = getSetting(db, 'watcher_sync') === '1';
if (firstRun) console.log('first run: seeding', JSON.stringify(config.starter ? { starter: seedStarter(db) } : seedAll(db, config)));
else if (watcherOn) console.log('watcher sync on start:', JSON.stringify(syncWatcher(db, config.watcherState)));
else console.log('watcher sync is off (Settings)');
const org = seedOrgChart(db);
if (org) console.log(`org chart: seeded ${org} agent(s)`);

// Runs tell Electron (when it is the parent) to show a notification; standalone they just log.
const notify = (n) => { if (process.parentPort) process.parentPort.postMessage({ type: 'notify', ...n }); else console.log('notify:', n.title, '-', n.body); };
const runner = new Runner({ db, cfg: config, notify });
const secrets = makeSecrets(); // one Keychain wrapper for every token
let hub = null;
const tokenInbox = new SlackInbox({ db, secrets, enabled: () => !hub || hub.mode() === 'token' });
const claudeSlack = new ClaudeSlack({ db, bin: () => runner.bin(), workspaceRoot: config.workspaceRoot, active: () => hub.mode() === 'claude' });
const inbox = hub = new SlackHub({ db, token: tokenInbox, claude: claudeSlack });
const viaClaude = (tool, active) => new ClaudeInbox({ tool, db, bin: () => runner.bin(), workspaceRoot: config.workspaceRoot, active });
const comms = { teams: viaClaude('teams') };
comms.gmail = new GmailHub({ db, code: new GmailImap({ db, secrets, active: () => comms.gmail.enabled() && comms.gmail.mode() === 'code' }), claude: viaClaude('gmail', () => comms.gmail.mode() === 'claude') });
const jira = new JiraSync({ db, secrets, notify });
const monday = new MondaySync({ db, secrets, notify });
const usage = new UsageScanner({ db, root: config.claudeHome });
const login = new LoginMonitor({ bin: () => runner.bin() });
runner.on('event', (ev) => login.noteRun(ev)); // a run that fails or finishes updates the login banner at once
const share = new Share({ appPath: config.appPath, version: config.version, reveal: (p) => { if (process.parentPort) process.parentPort.postMessage({ type: 'reveal', path: p }); } });
const watch = new WatchMonitor({ db, runner, notify });
const subtaskQueue = new SubtaskQueue({ db, runner });
const linkMonitor = new LinkMonitor({ db });
// Revealing a file needs the app's main process: standalone (npm start) there is no parent and the route says so.
const revealPath = process.parentPort ? (p) => process.parentPort.postMessage({ type: 'reveal-path', path: p }) : null;
const api = makeApi({ db, cfg: config, runner, inbox, comms, jira, monday, usage, login, share, watch, links: linkMonitor, revealPath, subtaskQueue });
inbox.start(); // polls at once, then every slack_poll_min minutes; does nothing until a token is set
for (const c of Object.values(comms)) c.start(); // while switched on: Gmail by code every gmail_poll_min minutes; through Claude in working hours only
jira.start(); // the same, every jira_poll_min minutes; does nothing until site, email and token are set
monday.start(); // the same, every monday_poll_min minutes; does nothing until it is switched on, with a token and boards
login.start(); // asks `claude auth status` now and every 5 minutes; free, no API call
linkMonitor.start(); // PR state through gh every links_pr_poll_min minutes (0 = off); first pass 15 s after start
watch.start(); // waiting watches survive restarts; checks resume a few seconds after start, never on top of a running session
usage.start(); // first scan reads every transcript once (a minute or so), then only what was appended

// Re-read state.json whenever the watcher writes it (debounced), only while the source is switched on.
let syncTimer = null;
if (watcherOn) {
  try {
    fs.watch(path.dirname(config.watcherState), (_, file) => {
      if (file !== path.basename(config.watcherState)) return;
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => { try { syncWatcher(db, config.watcherState); } catch (e) { console.error('sync failed', e.message); } }, 1500);
    });
  } catch { console.log('watcher state folder not found; sync by hand from the UI'); }
}

const staticDir = fs.existsSync(config.webDist) ? config.webDist : null;
if (!staticDir) console.log(`no built front end at ${config.webDist}; serving /api only (run npm run web:build)`);

// Deciding a Fable request needs a secret that only the app window holds. Electron sets the flag and sends the secret over the private
// parent channel after the fork (never through argv or the environment, where an agent's shell could read it). Standalone has no separation.
const decide = { required: process.env.CLAUDE_BOARD_REQUIRE_DECIDE === '1', secret: '' };
if (process.parentPort) process.parentPort.on('message', (e) => { const m = e && e.data; if (m && m.type === 'decide-secret' && typeof m.secret === 'string' && m.secret && !decide.secret) decide.secret = m.secret; });

const server = http.createServer(createHandler({ api, decide, token: config.token, staticDir, onStream: (id, req, res) => streamRun({ runner, db, runId: id, res }), delegateAuth: (t) => runner.callerFor(t) }));
server.listen(config.port, config.host, () => {
  const { port } = server.address();
  const info = { type: 'listening', host: config.host, port, url: `http://${config.host}:${port}` };
  runner.baseUrl = info.url; // delegation is possible from here on: child MCP servers call back to this address
  console.log(`claude-board on ${info.url}${config.token ? ' (token required)' : ''}`);
  if (process.parentPort) process.parentPort.postMessage(info);
  else console.log('CLAUDE_BOARD_LISTENING ' + JSON.stringify(info));
});

// Exit at once rather than draining: long-lived streams would otherwise keep close() from completing.
function shutdown() { inbox.stop(); for (const c of Object.values(comms)) c.stop(); jira.stop(); monday.stop(); usage.stop(); login.stop(); watch.stop(); linkMonitor.stop(); subtaskQueue.close(); runner.stopAll(); server.close(); try { db.close(); } catch {} process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
