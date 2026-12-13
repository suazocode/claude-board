const { app, BrowserWindow, Notification, dialog, ipcMain, session, shell, utilityProcess } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { externalHref, isAppOrigin, isRevealableDownload } = require('./policy.cjs');

const ROOT = path.join(__dirname, '..');
// Unpackaged Electron names userData after package.json's "name"; pin it so dev and the packaged app share one database.
app.setName('Claude Board');
let server = null;
let win = null;
let quitting = false;
let appUrl = '';
// Held in this process only. It goes to the server over the private channel and to the app window over IPC, never through argv or the
// environment, so a shell an agent runs cannot read it. The server refuses to decide a Fable request without it.
const decideSecret = crypto.randomBytes(24).toString('hex');

function serverEnv() {
  const userData = app.getPath('userData'); // ~/Library/Application Support/Claude Board
  return {
    ...process.env,
    PORT: '0',
    HOST: '127.0.0.1',
    CLAUDE_BOARD_TOKEN: crypto.randomBytes(24).toString('hex'),
    CLAUDE_BOARD_REQUIRE_DECIDE: '1', // a flag only: the secret itself is sent after the fork
    CLAUDE_BOARD_DB: process.env.CLAUDE_BOARD_DB || path.join(userData, 'board.db'),
    CLAUDE_BOARD_MCP: process.env.CLAUDE_BOARD_MCP || path.join(userData, 'mcp'),
    CLAUDE_BOARD_WORKSPACES: process.env.CLAUDE_BOARD_WORKSPACES || path.join(userData, 'workspaces'),
    // An installed copy seeds the generic starter team on first start, and can zip itself for a colleague.
    ...(app.isPackaged ? { CLAUDE_BOARD_STARTER: '1', CLAUDE_BOARD_APP_PATH: path.resolve(app.getPath('exe'), '..', '..', '..') } : {}),
  };
}

// Forks server.js inside Electron's own Node. Resolves with { url, token } once it is listening.
function startServer() {
  const env = serverEnv();
  const logsDir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const logPath = path.join(logsDir, 'server.log');
  const log = fs.createWriteStream(logPath, { flags: 'a' });
  server = utilityProcess.fork(path.join(ROOT, 'server.js'), [], { env, execArgv: ['--no-warnings'], stdio: ['ignore', 'pipe', 'pipe'], serviceName: 'claude-board-server' });
  server.postMessage({ type: 'decide-secret', secret: decideSecret });
  server.stdout.pipe(log, { end: false });
  server.stderr.pipe(log, { end: false });
  if (!app.isPackaged) { server.stdout.pipe(process.stdout, { end: false }); server.stderr.pipe(process.stderr, { end: false }); }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The board server did not start within 15 seconds.')), 15000);
    server.on('message', (m) => {
      if (m && m.type === 'listening') { clearTimeout(timer); resolve({ url: m.url, token: env.CLAUDE_BOARD_TOKEN }); }
      else if (m && m.type === 'notify') showNotification(m);
      else if (m && m.type === 'reveal') revealDownload(m.path);
      else if (m && m.type === 'reveal-path') revealPath(m.path);
    });
    server.on('exit', (code) => {
      clearTimeout(timer);
      server = null;
      reject(new Error(`The board server exited with code ${code}.`));
      if (win && !quitting) { dialog.showErrorBox('Claude Board', `The board server stopped (exit code ${code}). See ${logPath}.`); app.quit(); }
    });
  });
}

// Show the zip Settings just made, or a team export, in Finder. Only a .zip or claude-board-team-*.json directly inside Downloads qualifies.
function revealDownload(p) {
  if (isRevealableDownload(p, app.getPath('downloads'))) shell.showItemInFolder(p);
}

// Show a file from a ticket's Links tab in Finder. The server process already checked, but this process does not trust it:
// the path must exist and, with symlinks resolved, lie inside the home folder. showItemInFolder only selects it in Finder.
function revealPath(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) return;
  try {
    const real = fs.realpathSync(p);
    const home = fs.realpathSync(os.homedir());
    if (real === home || real.startsWith(home + path.sep)) shell.showItemInFolder(real);
  } catch { /* missing or unreadable: show nothing */ }
}

// Only hand plain web links (and Slack deep links) to the OS; ticket data can carry arbitrary strings.
function openExternal(target) { const href = externalHref(target); if (href) shell.openExternal(href); }

// Held until clicked or closed so the OS notification is not garbage collected.
const liveNotifications = new Set();

// macOS notification for a finished run; clicking it brings the window up on that ticket.
function showNotification({ title, body, ticket_id }) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: `Claude Board: ${title}`, body: String(body || '').slice(0, 120), silent: false });
  liveNotifications.add(n);
  n.on('close', () => liveNotifications.delete(n));
  n.on('click', () => { liveNotifications.delete(n); if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); if (ticket_id) win.webContents.send('open-ticket', ticket_id); });
  n.show();
}

function createWindow({ url, token }) {
  appUrl = url;
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 960, minHeight: 600,
    titleBarStyle: 'hiddenInset', backgroundColor: '#0f1216', show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      additionalArguments: [`--claude-board-token=${token}`],
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url: target }) => { openExternal(target); return { action: 'deny' }; });
  // Keep in-app navigation inside the server's origin; anything else opens in the browser.
  const keepInApp = (e, target) => { if (!isAppOrigin(target, url)) { e.preventDefault(); openExternal(target); } };
  win.webContents.on('will-navigate', keepInApp);
  win.webContents.on('will-redirect', keepInApp);
  win.on('closed', () => { win = null; });
  win.loadURL(`${url}/#home`);
}

// The page asks for the secret to decide a Fable request. Only the app window, on the server's own origin, gets it.
ipcMain.handle('decide-secret', (event) => {
  const frameUrl = event.senderFrame && event.senderFrame.url;
  if (!win || event.sender !== win.webContents || !appUrl || !frameUrl || !isAppOrigin(frameUrl, appUrl)) throw new Error('not allowed');
  return decideSecret;
});

if (!app.requestSingleInstanceLock()) { app.quit(); } else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    try { createWindow(await startServer()); }
    catch (e) { dialog.showErrorBox('Claude Board', e.message); app.quit(); }
  });
}
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { quitting = true; if (server) { server.kill(); server = null; } });
