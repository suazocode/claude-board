# Slice 1: Electron Shell and React UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn claude-board into a macOS desktop app: an Electron window that runs the existing Node + SQLite server and shows a rebuilt React + Tailwind front end with the same board, persona and import features as today.

**Architecture:** Electron's main process forks `server.js` as a utility process with `PORT=0` and a per-launch token; the server reports its port back over `process.parentPort`, and the window loads the app from that server, so the UI and API share one origin. The React app (Vite, Tailwind v4, hash routing, no router library) calls the same JSON API as the old plain-JS front end. The server still runs standalone with `npm start` for tests and browser development.

**Tech Stack:** Node 26 (`node:sqlite`, `node:test`), Electron 45, Vite 8, React 19, Tailwind 4 (`@tailwindcss/vite`), Vitest + jsdom + Testing Library, electron-builder.

**Spec:** `docs/superpowers/specs/2026-11-10-claude-board-desktop-design.md` (this plan covers build-order item 1 only).

---

## File structure

Created:

| Path | Responsibility |
|---|---|
| `src/http.js` | HTTP request handler: token check, `/api` dispatch, static files. Testable without a socket. |
| `test/http.test.js` | Token, 404 and static-file behaviour over a real listening socket. |
| `web/index.html` | Vite entry page. |
| `web/vite.config.js` | Vite + React + Tailwind + Vitest config, dev proxy to port 3210. |
| `web/src/main.jsx` | React root. |
| `web/src/styles.css` | Tailwind import, colour tokens (light/dark), `.btn` / `.input` / `.label` classes. |
| `web/src/App.jsx` | Shell: sidebar nav, theme toggle, Cmd+K, routes to a page. |
| `web/src/api.js` | `fetch` wrapper that adds base URL and bearer token from `window.claudeBoard`. |
| `web/src/lib/router.js` | `parseHash`, `useRoute`, `navigate`. |
| `web/src/lib/theme.js` | `useTheme` (light/dark, stored in localStorage, `.dark` on `<html>`). |
| `web/src/lib/format.js` | `fmtTs`. |
| `web/src/lib/toast.jsx` | `ToastProvider`, `useToast`. |
| `web/src/components/Drawer.jsx` | Right-hand sliding panel with Escape to close. |
| `web/src/components/Segmented.jsx` | All / Work / Home style button group. |
| `web/src/components/CommandPalette.jsx` | Cmd+K: jump to ticket, new ticket, go to page. |
| `web/src/pages/Board.jsx` | Board page: filters, columns, drag to move, opens the ticket drawer. |
| `web/src/pages/board/Card.jsx` | One ticket card plus the `Pill` tag. |
| `web/src/pages/board/Column.jsx` | One status column, drop target. |
| `web/src/pages/board/TicketDrawer.jsx` | Create/edit a ticket, notes, brief, stub dispatch, delete. |
| `web/src/pages/Personas.jsx` | Persona grid, rescan skills. |
| `web/src/pages/personas/PersonaDrawer.jsx` | Create/edit a persona. |
| `web/src/pages/Import.jsx` | Markdown import page. |
| `web/src/**/*.test.js(x)` | Vitest tests next to the code they test. |
| `electron/main.cjs` | App lifecycle: start server, create window, stop server on quit. |
| `electron/preload.cjs` | Exposes `window.claudeBoard = { token, isElectron }`. |

Modified: `server.js` (use `src/http.js`, `PORT=0`, announce port), `src/config.js` (token, `webDist`, `PORT=0` fix), `package.json` (scripts, devDependencies, `main`, `build`), `.gitignore`, `README.md`.

Deleted at the end: `public/` (old front end).

Conventions: plain JS/JSX, no TypeScript, matching the existing repo. Commit after every task. The repo may require signed commits; `git commit` as configured already signs.

---

### Task 1: Move the HTTP handler into `src/http.js` with token auth

**Files:**
- Create: `src/http.js`
- Create: `test/http.test.js`
- Modify: `server.js`
- Modify: `src/config.js`

- [ ] **Step 1: Write the failing tests**

Create `test/http.test.js`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHandler } from '../src/http.js';
import { testApp } from './helpers.js';

async function serve(opts) {
  const server = http.createServer(createHandler(opts));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

test('api needs the token when one is set', async () => {
  const { api } = testApp();
  const s = await serve({ api, token: 'secret' });
  try {
    assert.equal((await fetch(`${s.base}/api/health`)).status, 401);
    assert.equal((await fetch(`${s.base}/api/health`, { headers: { authorization: 'Bearer secret' } })).status, 200);
    assert.equal((await fetch(`${s.base}/api/health?token=secret`)).status, 200);
    assert.equal((await fetch(`${s.base}/api/health`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
  } finally { await s.close(); }
});

test('api is open when no token is set; unknown routes are 404', async () => {
  const { api } = testApp();
  const s = await serve({ api });
  try {
    const r = await fetch(`${s.base}/api/health`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).ok, true);
    assert.equal((await fetch(`${s.base}/api/nope`)).status, 404);
    assert.equal((await fetch(`${s.base}/anything`)).status, 404);
  } finally { await s.close(); }
});

test('validation errors come back as 400 with the message', async () => {
  const { api } = testApp();
  const s = await serve({ api });
  try {
    const r = await fetch(`${s.base}/api/tickets`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 400);
    assert.match((await r.json()).error, /title is required/);
    const bad = await fetch(`${s.base}/api/tickets`, { method: 'POST', body: 'not json' });
    assert.equal(bad.status, 400);
  } finally { await s.close(); }
});

test('static dir serves files and falls back to index.html', async () => {
  const { api } = testApp();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cb-static-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<h1>hi</h1>');
  fs.writeFileSync(path.join(dir, 'app.js'), 'console.log(1)');
  const s = await serve({ api, staticDir: dir });
  try {
    const idx = await fetch(`${s.base}/some/route`);
    assert.equal(idx.status, 200);
    assert.match(idx.headers.get('content-type'), /text\/html/);
    assert.match(await idx.text(), /hi/);
    const js = await fetch(`${s.base}/app.js`);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.equal((await fetch(`${s.base}/../../etc/passwd`)).status, 200); // normalised back inside dir -> index.html
  } finally { await s.close(); }
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test`
Expected: FAIL with `Cannot find module '.../src/http.js'`

- [ ] **Step 3: Create `src/http.js`**

```js
import fs from 'node:fs';
import path from 'node:path';
import { HttpError } from './api.js';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
};

// A token is required only when one is configured (Electron sets one per launch). Standalone `npm start` is open on 127.0.0.1.
export function authorized(req, url, token) {
  if (!token) return true;
  if ((req.headers.authorization || '') === `Bearer ${token}`) return true;
  return url.searchParams.get('token') === token;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 5e6) reject(new HttpError(413, 'body too large')); });
    req.on('end', () => { if (!data) return resolve({}); try { resolve(JSON.parse(data)); } catch { reject(new HttpError(400, 'invalid JSON')); } });
  });
}

export function createHandler({ api, token = '', staticDir = null }) {
  const root = staticDir ? path.resolve(staticDir) : null;
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'content-type': type });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    try {
      if (url.pathname.startsWith('/api/')) {
        if (!authorized(req, url, token)) return send(401, { error: 'unauthorized' });
        const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
        const query = Object.fromEntries(url.searchParams);
        delete query.token;
        return send(200, await api(req.method, url.pathname, query, body));
      }
      if (!root) return send(404, { error: 'not found' });
      let file = path.normalize(path.join(root, url.pathname === '/' ? 'index.html' : url.pathname));
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
      if (!fs.existsSync(file)) return send(404, { error: 'front end not built: run npm run web:build' });
      return send(200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      return send(status, { error: e.message });
    }
  };
}
```

- [ ] **Step 4: Add `token` and `webDist` to `src/config.js` and fix `PORT=0`**

Replace the `port` line and add two keys. The file becomes:

```js
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
const HOME = os.homedir();

export const config = {
  // PORT=0 means "any free port" (Electron uses this), so ?? not ||.
  port: Number(process.env.PORT ?? 3210),
  host: process.env.HOST || '127.0.0.1',
  // When set, every /api request must carry it (Authorization: Bearer <token> or ?token=). Electron sets one per launch.
  token: process.env.CLAUDE_BOARD_TOKEN || '',
  dbPath: process.env.CLAUDE_BOARD_DB || path.join(ROOT, 'data', 'board.db'),
  // Built React app. Served when the folder exists; otherwise /api only.
  webDist: process.env.CLAUDE_BOARD_WEB || path.join(ROOT, 'web', 'dist'),
  // Read-only sources. Nothing here is ever written to.
  watcherState: process.env.WATCHER_STATE || path.join(HOME, 'Developer', '.claude', 'slack-watcher', 'state.json'),
  paperclipRoot: process.env.PAPERCLIP_ROOT || path.join(HOME, '.paperclip', 'instances', 'default'),
  claudeHome: process.env.CLAUDE_HOME || path.join(HOME, '.claude'),
  gitRoot: process.env.WATCHER_GIT_ROOT || path.join(HOME, 'Developer', 'git'),
  // Where the stub dispatcher writes briefs instead of sending them anywhere.
  outbox: process.env.CLAUDE_BOARD_OUTBOX || path.join(ROOT, 'outbox'),
};
```

- [ ] **Step 5: Rewrite `server.js` to use the handler and announce its port**

```js
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './src/config.js';
import { openDb } from './src/db.js';
import { makeApi } from './src/api.js';
import { makeDispatcher } from './src/dispatch.js';
import { seedAll } from './src/seed.js';
import { syncWatcher } from './src/sources/watcher.js';
import { createHandler } from './src/http.js';

const db = openDb(config.dbPath);
const firstRun = !db.prepare('SELECT 1 FROM personas LIMIT 1').get();
if (firstRun) console.log('first run: seeding', JSON.stringify(seedAll(db, config)));
else console.log('watcher sync on start:', JSON.stringify(syncWatcher(db, config.watcherState)));

const api = makeApi({ db, cfg: config, dispatcher: makeDispatcher(config) });

// Re-read state.json whenever the watcher writes it (debounced), so the board follows along.
let syncTimer = null;
try {
  fs.watch(path.dirname(config.watcherState), (_, file) => {
    if (file !== path.basename(config.watcherState)) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { try { syncWatcher(db, config.watcherState); } catch (e) { console.error('sync failed', e.message); } }, 1500);
  });
} catch { console.log('watcher state folder not found; sync by hand from the UI'); }

const staticDir = fs.existsSync(config.webDist) ? config.webDist : null;
if (!staticDir) console.log(`no built front end at ${config.webDist}; serving /api only (run npm run web:build)`);

const server = http.createServer(createHandler({ api, token: config.token, staticDir }));
server.listen(config.port, config.host, () => {
  const { port } = server.address();
  const info = { type: 'listening', host: config.host, port, url: `http://${config.host}:${port}` };
  console.log(`claude-board on ${info.url}${config.token ? ' (token required)' : ''}`);
  // Electron forks this file as a utility process and waits for this message.
  if (process.parentPort) process.parentPort.postMessage(info);
  else console.log('CLAUDE_BOARD_LISTENING ' + JSON.stringify(info));
});

function shutdown() { server.close(); try { db.close(); } catch {} process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm test`
Expected: all tests PASS, including the 4 new ones in `http.test.js`.

- [ ] **Step 7: Check the standalone server still serves the old UI**

Run: `npm start` in one terminal, then `curl -s http://127.0.0.1:3210/api/health` in another.
Expected: `{"ok":true,...}`. Stop the server with Ctrl+C.
(The old `public/` folder is not served any more; that is expected and is replaced in Task 3.)

- [ ] **Step 8: Commit**

```bash
git add src/http.js test/http.test.js server.js src/config.js
git commit -m "refactor(server): move request handling to src/http.js with optional token auth

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 2: Web scaffold (Vite, React, Tailwind, Vitest) and the API client

**Files:**
- Modify: `package.json`
- Modify: `.gitignore`
- Create: `web/index.html`, `web/vite.config.js`, `web/src/main.jsx`, `web/src/styles.css`, `web/src/api.js`, `web/src/api.test.js`, `web/src/App.jsx` (placeholder, replaced in Task 3)

- [ ] **Step 1: Install dependencies**

```bash
npm install -D react react-dom vite @vitejs/plugin-react tailwindcss @tailwindcss/vite vitest jsdom @testing-library/react concurrently electron electron-builder
```

Expected: `node_modules/` created, `package-lock.json` written, no errors. (Everything is a devDependency: Vite bundles React, and the packaged app has no runtime npm dependencies.)

- [ ] **Step 2: Update `package.json` scripts and metadata**

Set these keys (keep `name`, `version`, `private`, `description`, `type`, `engines`; keep the devDependencies npm just wrote):

```json
{
  "main": "electron/main.cjs",
  "author": "Chris Redgrave",
  "scripts": {
    "start": "node --no-warnings server.js",
    "dev": "concurrently -n server,web -c blue,green \"node --no-warnings --watch server.js\" \"vite --config web/vite.config.js\"",
    "web:build": "vite build --config web/vite.config.js",
    "web:test": "vitest run --config web/vite.config.js",
    "test": "node --no-warnings --test \"test/*.test.js\" && npm run web:test",
    "electron": "npm run web:build && electron .",
    "electron:dev": "concurrently -n web,app -c green,magenta \"vite build --watch --config web/vite.config.js\" \"electron .\"",
    "dist": "npm run web:build && electron-builder --mac",
    "seed": "node --no-warnings bin/seed.js",
    "sync": "node --no-warnings bin/sync.js",
    "import-md": "node --no-warnings bin/import-md.js"
  },
  "build": {
    "appId": "com.chrisredgrave.claude-board",
    "productName": "Claude Board",
    "asar": false,
    "npmRebuild": false,
    "directories": { "output": "release" },
    "files": ["electron/**", "server.js", "src/**", "web/dist/**", "package.json"],
    "mac": { "target": ["dir"], "category": "public.app-category.productivity" }
  }
}
```

- [ ] **Step 3: Add build outputs to `.gitignore`**

Append:

```
web/dist/
release/
```

- [ ] **Step 4: Create `web/vite.config.js`**

```js
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  base: './',
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    // Browser dev: `npm run dev` runs the server on 3210 with no token, and Vite proxies /api to it.
    proxy: { '/api': 'http://127.0.0.1:3210' },
  },
  build: { outDir: path.join(root, 'dist'), emptyOutDir: true },
  test: { environment: 'jsdom', globals: true, include: ['src/**/*.test.{js,jsx}'] },
});
```

- [ ] **Step 5: Create `web/index.html`**

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Claude Board</title>
</head>
<body>
<div id="root"></div>
<script type="module" src="/src/main.jsx"></script>
</body>
</html>
```

- [ ] **Step 6: Create `web/src/styles.css`**

```css
@import "tailwindcss";

/* Dark mode is a class on <html>, toggled by lib/theme.js, not the OS setting. */
@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --color-bg: #f5f6f8;
  --color-panel: #ffffff;
  --color-ink: #1b2130;
  --color-muted: #6b7280;
  --color-line: #e4e7ec;
  --color-accent: #3b6ff0;
  --color-work: #1d4ed8;
  --color-work-bg: #e8efff;
  --color-home: #b45309;
  --color-home-bg: #fff4e5;
  --color-p1: #dc2626;
  --color-warn: #d97706;
  --color-done: #16a34a;
  --font-sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Helvetica, Arial, sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, monospace;
}

.dark {
  --color-bg: #0f1216;
  --color-panel: #171b21;
  --color-ink: #e7e9ee;
  --color-muted: #99a2b1;
  --color-line: #2a3039;
  --color-accent: #6b8dff;
  --color-work: #9db6ff;
  --color-work-bg: #1a2745;
  --color-home: #f3b26a;
  --color-home-bg: #3a2a12;
}

html, body, #root { height: 100%; }
body { @apply bg-bg font-sans text-[14px] text-ink antialiased; }

@layer components {
  .btn { @apply inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel px-3 py-1.5 text-sm transition hover:bg-line/40 disabled:cursor-default disabled:opacity-50; }
  .btn-primary { @apply inline-flex items-center gap-1.5 rounded-lg border border-accent bg-accent px-3 py-1.5 text-sm text-white transition hover:bg-accent/90 disabled:opacity-50; }
  .btn-danger { @apply inline-flex items-center gap-1.5 rounded-lg border border-line bg-panel px-3 py-1.5 text-sm text-p1 transition hover:bg-p1/10; }
  .input { @apply w-full rounded-lg border border-line bg-panel px-2.5 py-1.5 text-sm text-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/20; }
  .label { @apply mt-3 mb-1 block text-xs text-muted; }
}
```

- [ ] **Step 7: Create `web/src/main.jsx` and a placeholder `web/src/App.jsx`**

`web/src/main.jsx`:

```jsx
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';

createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
```

`web/src/App.jsx` (temporary; Task 3 replaces it):

```jsx
export default function App() {
  return <div className="p-6 text-lg font-semibold">Claude Board</div>;
}
```

- [ ] **Step 8: Write the failing API client test `web/src/api.test.js`**

```js
import { api } from './api.js';

function ok(data) { return Promise.resolve({ ok: true, json: () => Promise.resolve(data) }); }

afterEach(() => { delete window.claudeBoard; vi.unstubAllGlobals(); });

test('adds the base url, bearer token and JSON body', async () => {
  window.claudeBoard = { baseUrl: 'http://127.0.0.1:4000', token: 'abc' };
  const fetchMock = vi.fn(() => ok({ id: 1 }));
  vi.stubGlobal('fetch', fetchMock);
  const out = await api('POST', '/api/tickets', { title: 'x' });
  expect(out).toEqual({ id: 1 });
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('http://127.0.0.1:4000/api/tickets');
  expect(init.method).toBe('POST');
  expect(init.headers.authorization).toBe('Bearer abc');
  expect(init.headers['content-type']).toBe('application/json');
  expect(init.body).toBe('{"title":"x"}');
});

test('sends no auth header or body when there is no token or body', async () => {
  const fetchMock = vi.fn(() => ok([]));
  vi.stubGlobal('fetch', fetchMock);
  await api('GET', '/api/tickets');
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('/api/tickets');
  expect(init.headers.authorization).toBeUndefined();
  expect(init.body).toBeUndefined();
});

test('throws the server error message on a non-2xx response', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, statusText: 'Bad', json: () => Promise.resolve({ error: 'title is required' }) })));
  await expect(api('POST', '/api/tickets', {})).rejects.toThrow('title is required');
});
```

- [ ] **Step 9: Run the test to verify it fails**

Run: `npm run web:test`
Expected: FAIL with `Failed to resolve import "./api.js"`

- [ ] **Step 10: Create `web/src/api.js`**

```js
// In Electron, preload.cjs sets window.claudeBoard = { baseUrl: '', token, isElectron }.
// In the browser (npm run dev) it is unset: same-origin requests, no token, Vite proxies /api.
export function boardConfig() {
  return (typeof window !== 'undefined' && window.claudeBoard) || { baseUrl: '', token: '', isElectron: false };
}

export async function api(method, path, body) {
  const { baseUrl, token } = boardConfig();
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText || `HTTP ${res.status}`);
  return data;
}
```

- [ ] **Step 11: Run the tests to verify they pass, then build**

Run: `npm run web:test`
Expected: 3 tests PASS.

Run: `npm run web:build`
Expected: `web/dist/index.html` and `web/dist/assets/*.js|css` written, no errors.

Run: `npm start`, open `http://127.0.0.1:3210` in a browser.
Expected: a page showing "Claude Board". Stop the server.

- [ ] **Step 12: Commit**

```bash
git add package.json package-lock.json .gitignore web/
git commit -m "feat(web): scaffold React + Vite + Tailwind front end with API client

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 3: App shell: router, theme, toast, drawer, segmented control

**Files:**
- Create: `web/src/lib/router.js`, `web/src/lib/router.test.js`, `web/src/lib/theme.js`, `web/src/lib/format.js`, `web/src/lib/toast.jsx`, `web/src/components/Drawer.jsx`, `web/src/components/Segmented.jsx`
- Modify: `web/src/App.jsx`

- [ ] **Step 1: Write the failing router test `web/src/lib/router.test.js`**

```js
import { parseHash } from './router.js';

test('parses page and argument from the hash', () => {
  expect(parseHash('')).toEqual({ page: 'board', arg: '' });
  expect(parseHash('#board')).toEqual({ page: 'board', arg: '' });
  expect(parseHash('#board/42')).toEqual({ page: 'board', arg: '42' });
  expect(parseHash('#board/new')).toEqual({ page: 'board', arg: 'new' });
  expect(parseHash('#personas')).toEqual({ page: 'personas', arg: '' });
  expect(parseHash('#import')).toEqual({ page: 'import', arg: '' });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm run web:test`
Expected: FAIL with `Failed to resolve import "./router.js"`

- [ ] **Step 3: Create `web/src/lib/router.js`**

```js
import { useEffect, useState } from 'react';

// Hash routes: #board, #board/<id>, #board/new, #personas, #personas/<id>, #personas/new, #import
export function parseHash(hash) {
  const [page, ...rest] = String(hash || '').replace(/^#/, '').split('/');
  return { page: page || 'board', arg: rest.join('/') };
}

export function useRoute() {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function navigate(hash) { window.location.hash = hash; }
```

- [ ] **Step 4: Run the router test to verify it passes**

Run: `npm run web:test`
Expected: PASS.

- [ ] **Step 5: Create `web/src/lib/theme.js`**

```js
import { useEffect, useState } from 'react';

function initial() {
  const saved = localStorage.getItem('theme');
  if (saved === 'dark' || saved === 'light') return saved;
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function useTheme() {
  const [theme, setTheme] = useState(initial);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('theme', theme);
  }, [theme]);
  return { theme, toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) };
}
```

- [ ] **Step 6: Create `web/src/lib/format.js`**

```js
export function fmtTs(s) { return s ? String(s).replace('T', ' ').slice(0, 16) : ''; }
```

- [ ] **Step 7: Create `web/src/lib/toast.jsx`**

```jsx
import { createContext, useCallback, useContext, useRef, useState } from 'react';

const ToastCtx = createContext(() => {});

export function ToastProvider({ children }) {
  const [msg, setMsg] = useState(null);
  const timer = useRef(null);
  const show = useCallback((m) => {
    setMsg(String(m));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMsg(null), 2600);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {msg && (
        <div role="status" className="fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full border border-line bg-panel px-4 py-2 text-sm shadow-lg">
          {msg}
        </div>
      )}
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);
```

- [ ] **Step 8: Create `web/src/components/Drawer.jsx`**

```jsx
import { useEffect } from 'react';

export default function Drawer({ title, onClose, children, footer }) {
  useEffect(() => {
    const on = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30 backdrop-blur-[2px]" onMouseDown={onClose}>
      <aside role="dialog" aria-label={title} onMouseDown={(e) => e.stopPropagation()}
        className="flex h-full w-[580px] max-w-full flex-col border-l border-line bg-panel shadow-2xl">
        <header className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="text-base font-semibold">{title}</h2>
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </header>
        <div className="flex-1 overflow-auto px-5 py-3">{children}</div>
        {footer && <footer className="flex flex-wrap gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </aside>
    </div>
  );
}
```

- [ ] **Step 9: Create `web/src/components/Segmented.jsx`**

```jsx
export default function Segmented({ value, onChange, options }) {
  return (
    <div className="inline-flex rounded-lg border border-line bg-panel p-0.5">
      {options.map(([key, label]) => (
        <button key={key} type="button" onClick={() => onChange(key)}
          className={`rounded-md px-3 py-1 text-sm transition ${value === key ? 'bg-accent/10 font-medium text-accent' : 'text-muted hover:text-ink'}`}>
          {label}
        </button>
      ))}
    </div>
  );
}
```

- [ ] **Step 10: Replace `web/src/App.jsx` with the shell**

Pages are stubs here; Tasks 4, 6 and 7 replace them.

```jsx
import { useEffect, useState } from 'react';
import { useRoute } from './lib/router.js';
import { useTheme } from './lib/theme.js';
import { ToastProvider } from './lib/toast.jsx';

const Stub = ({ name }) => <div className="text-muted">{name} page coming next</div>;
const PAGES = {
  board: (p) => <Stub name="Board" {...p} />,
  personas: (p) => <Stub name="Personas" {...p} />,
  import: (p) => <Stub name="Import" {...p} />,
};
const NAV = [['board', 'Board'], ['personas', 'Personas'], ['import', 'Import']];

export default function App() {
  const route = useRoute();
  const { theme, toggle } = useTheme();
  const [palette, setPalette] = useState(false);
  useEffect(() => {
    const on = (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p); } };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);
  const Page = PAGES[route.page] || PAGES.board;
  return (
    <ToastProvider>
      <div className="flex h-screen bg-bg text-ink">
        {/* pt-10 leaves room for the macOS traffic lights (titleBarStyle hiddenInset); the rail is a drag region. */}
        <aside className="flex w-52 shrink-0 flex-col border-r border-line bg-panel/70 pt-10 [-webkit-app-region:drag]">
          <div className="px-4 pb-3 text-sm font-semibold tracking-tight">Claude Board</div>
          <nav className="flex flex-col gap-0.5 px-2 [-webkit-app-region:no-drag]">
            {NAV.map(([key, label]) => (
              <a key={key} href={`#${key}`}
                className={`rounded-lg px-3 py-1.5 text-sm transition ${route.page === key ? 'bg-accent/10 font-medium text-accent' : 'text-muted hover:bg-line/50 hover:text-ink'}`}>
                {label}
              </a>
            ))}
          </nav>
          <div className="mt-auto flex items-center justify-between px-4 py-3 text-xs text-muted [-webkit-app-region:no-drag]">
            <button type="button" onClick={() => setPalette(true)} className="hover:text-ink" title="Command palette">⌘K</button>
            <button type="button" onClick={toggle} className="hover:text-ink">{theme === 'dark' ? 'Light' : 'Dark'}</button>
          </div>
        </aside>
        <main className="flex-1 overflow-auto p-5">
          <Page arg={route.arg} />
        </main>
      </div>
      {palette && <div className="fixed inset-0 z-50 bg-black/40" onMouseDown={() => setPalette(false)} />}
    </ToastProvider>
  );
}
```

- [ ] **Step 11: Check it in the browser**

Run: `npm run dev`, open `http://localhost:5173`.
Expected: left rail with Board / Personas / Import; clicking each changes the hash and the stub text; Dark/Light toggles colours and survives a reload; Cmd+K shows a dim overlay that closes on click. Stop with Ctrl+C.

- [ ] **Step 12: Commit**

```bash
git add web/src
git commit -m "feat(web): app shell with hash router, theme, toast and drawer

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 4: Board page with columns, cards and drag to move

**Files:**
- Create: `web/src/pages/board/Card.jsx`, `web/src/pages/board/Column.jsx`, `web/src/pages/Board.jsx`, `web/src/pages/Board.test.jsx`
- Modify: `web/src/App.jsx`

- [ ] **Step 1: Write the failing Board test `web/src/pages/Board.test.jsx`**

```jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Board from './Board.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const BOARD = {
  statuses: ['backlog', 'in_progress', 'waiting_on_chris', 'done'],
  columns: {
    backlog: [{ id: 7, title: 'Book dentist', area: 'home', priority: 1, status: 'backlog', tags: [], source: 'manual', persona_name: 'Home Admin', persona_emoji: '🏠' }],
    in_progress: [], waiting_on_chris: [], done: [],
  },
  watcher: { last_sync: null },
};

afterEach(() => vi.unstubAllGlobals());

function stub(calls = []) {
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).startsWith('/api/personas')) return ok([{ id: 1, name: 'Home Admin', emoji: '🏠' }]);
    if (init.method === 'PATCH') return ok({ id: 7, status: 'done' });
    return ok(BOARD);
  }));
  return calls;
}

test('renders the four columns and the cards from the API', async () => {
  stub();
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  expect(await screen.findByText('Book dentist')).toBeTruthy();
  expect(screen.getByText('Waiting on Chris')).toBeTruthy();
  expect(screen.getByText('P1')).toBeTruthy();
  // The persona filter <select> also contains "🏠 Home Admin", so expect at least two matches (option + card).
  expect(screen.getAllByText('🏠 Home Admin').length).toBeGreaterThanOrEqual(2);
});

test('dropping a card on a column PATCHes its status', async () => {
  const calls = stub();
  render(<ToastProvider><Board arg="" /></ToastProvider>);
  await screen.findByText('Book dentist');
  const done = screen.getByText('Done').closest('section');
  const dt = { getData: () => '7', setData: () => {} };
  fireEvent.dragOver(done, { dataTransfer: dt });
  fireEvent.drop(done, { dataTransfer: dt });
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.parse(i.body).status === 'done')).toBe(true));
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm run web:test`
Expected: FAIL with `Failed to resolve import "./Board.jsx"`

- [ ] **Step 3: Create `web/src/pages/board/Card.jsx`**

```jsx
const TONES = {
  default: 'bg-line/60 text-muted',
  work: 'bg-work-bg text-work',
  home: 'bg-home-bg text-home',
  p1: 'bg-p1/10 text-p1',
  src: 'bg-line/60 font-mono text-muted',
  lock: 'bg-warn/10 text-warn',
};

export function Pill({ children, tone = 'default', title }) {
  return <span title={title} className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] leading-4 ${TONES[tone] || TONES.default}`}>{children}</span>;
}

export default function Card({ ticket: t, onOpen }) {
  const who = t.persona_name ? `${t.persona_emoji || ''} ${t.persona_name}`.trim() : 'unassigned';
  return (
    <div draggable onDragStart={(e) => e.dataTransfer.setData('text/plain', String(t.id))} onClick={() => onOpen(t.id)}
      className="cursor-pointer rounded-xl border border-line bg-panel p-3 shadow-sm transition hover:-translate-y-px hover:shadow-md">
      <div className="text-[13px] font-medium leading-snug">{t.title}</div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <span className={t.persona_name ? '' : 'italic'}>{who}</span>
        <Pill tone={t.area}>{t.area}</Pill>
        {t.priority === 1 && <Pill tone="p1">P1</Pill>}
        {t.priority === 3 && <Pill>P3</Pill>}
        {t.jira_key && <Pill tone="src">{t.jira_key}</Pill>}
        {t.source === 'slack-watcher' && <Pill tone="src" title={`watcher status ${t.watcher_status}`}>slack:{t.watcher_status}</Pill>}
        {t.source === 'markdown' && <Pill tone="src">md</Pill>}
        {t.status_locked && <Pill tone="lock" title="sync will not move this ticket">locked</Pill>}
        {t.repo && <Pill>{t.repo}</Pill>}
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Create `web/src/pages/board/Column.jsx`**

```jsx
import { useState } from 'react';
import Card from './Card.jsx';

export const STATUS_LABEL = { backlog: 'Backlog', in_progress: 'In progress', waiting_on_chris: 'Waiting on Chris', done: 'Done' };

export default function Column({ status, tickets, onDrop, onOpen }) {
  const [over, setOver] = useState(false);
  return (
    <section
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const id = Number(e.dataTransfer.getData('text/plain')); if (id) onDrop(id, status); }}
      className={`flex min-h-[60vh] flex-col gap-2 rounded-2xl border p-2 transition ${over ? 'border-accent bg-accent/5' : 'border-transparent bg-line/30'}`}>
      <header className="flex items-center justify-between px-2 py-1 text-xs font-semibold uppercase tracking-wide text-muted">
        <span>{STATUS_LABEL[status]}</span><span>{tickets.length}</span>
      </header>
      {tickets.map((t) => <Card key={t.id} ticket={t} onOpen={onOpen} />)}
    </section>
  );
}
```

- [ ] **Step 5: Create `web/src/pages/Board.jsx`**

The ticket drawer is imported here but written in Task 5; until then, the `arg && ...` branch is unreachable in tests (they pass `arg=""`), and the browser check below stays on the board with no drawer open. Create a placeholder `web/src/pages/board/TicketDrawer.jsx` now so the import resolves:

```jsx
export default function TicketDrawer() { return null; }
```

Then `web/src/pages/Board.jsx`:

```jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../lib/router.js';
import { useToast } from '../lib/toast.jsx';
import { fmtTs } from '../lib/format.js';
import Segmented from '../components/Segmented.jsx';
import Column, { STATUS_LABEL } from './board/Column.jsx';
import TicketDrawer from './board/TicketDrawer.jsx';

export default function Board({ arg }) {
  const toast = useToast();
  const [area, setArea] = useState(() => localStorage.getItem('area') || 'all');
  const [q, setQ] = useState('');
  const [persona, setPersona] = useState('');
  const [personas, setPersonas] = useState([]);
  const [board, setBoard] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ area });
      if (q) qs.set('q', q);
      if (persona) qs.set('persona_id', persona);
      const [b, p] = await Promise.all([api('GET', `/api/board?${qs}`), api('GET', '/api/personas')]);
      setBoard(b); setPersonas(p); setError('');
    } catch (e) { setError(e.message); }
  }, [area, q, persona]);

  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);
  useEffect(() => { const t = setInterval(() => { if (!arg) load(); }, 30000); return () => clearInterval(t); }, [load, arg]);

  const move = async (id, status) => {
    try { await api('PATCH', `/api/tickets/${id}`, { status }); toast(`#${id} moved to ${STATUS_LABEL[status]}`); load(); }
    catch (e) { toast(e.message); }
  };
  const sync = async () => {
    try { const r = await api('POST', '/api/sync/watcher'); toast(r.ok ? `Watcher: ${r.created} new, ${r.updated} updated of ${r.threads} threads` : r.reason); load(); }
    catch (e) { toast(e.message); }
  };
  const open = (id) => navigate(`#board/${id}`);
  const close = useCallback(() => { navigate('#board'); load(); }, [load]);

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented value={area} onChange={(a) => { setArea(a); localStorage.setItem('area', a); }} options={[['all', 'All'], ['work', 'Work'], ['home', 'Home']]} />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search title, body, Jira key" className="input w-64" />
        <select value={persona} onChange={(e) => setPersona(e.target.value)} className="input w-auto">
          <option value="">Any persona</option>
          {personas.map((p) => <option key={p.id} value={p.id}>{p.emoji} {p.name}</option>)}
        </select>
        <span className="flex-1" />
        {board && <span className="text-xs text-muted">Watcher sync {board.watcher.last_sync ? `${fmtTs(board.watcher.last_sync)} UTC` : 'never'}</span>}
        <button type="button" className="btn" onClick={sync}>Sync watcher</button>
        <button type="button" className="btn-primary" onClick={() => navigate('#board/new')}>New ticket</button>
      </div>
      {error && <p className="text-p1">{error}</p>}
      {board && (
        <div className="grid flex-1 grid-cols-4 gap-3">
          {board.statuses.map((s) => <Column key={s} status={s} tickets={board.columns[s]} onDrop={move} onOpen={open} />)}
        </div>
      )}
      <p className="text-xs text-muted">Drag a card between columns to change its status. Done tickets older than 14 days are hidden.</p>
      {arg && <TicketDrawer id={arg === 'new' ? null : Number(arg)} defaultArea={area === 'home' ? 'home' : 'work'} personas={personas} onClose={close} />}
    </div>
  );
}
```

- [ ] **Step 6: Wire the page into `web/src/App.jsx`**

Replace the `PAGES` block and the `Stub` line with:

```jsx
import Board from './pages/Board.jsx';

const Stub = ({ name }) => <div className="text-muted">{name} page coming next</div>;
const PAGES = {
  board: Board,
  personas: (p) => <Stub name="Personas" {...p} />,
  import: (p) => <Stub name="Import" {...p} />,
};
```

(Put the `import Board` line with the other imports at the top of the file.)

- [ ] **Step 7: Run the tests to verify they pass**

Run: `npm run web:test`
Expected: all PASS (api 3, router 1, Board 2).

- [ ] **Step 8: Check in the browser**

Run: `npm run dev`, open `http://localhost:5173/#board`.
Expected: your real tickets in four columns; All/Work/Home filter; search narrows after a pause; dragging a card to another column moves it and shows a toast; "Sync watcher" shows a toast. Clicking a card changes the hash to `#board/<id>` (no drawer yet).

- [ ] **Step 9: Commit**

```bash
git add web/src
git commit -m "feat(web): board page with columns, cards and drag to move

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 5: Ticket drawer (create, edit, note, brief, stub dispatch, delete)

**Files:**
- Modify: `web/src/pages/board/TicketDrawer.jsx` (replace the placeholder)
- Create: `web/src/pages/board/TicketDrawer.test.jsx`

- [ ] **Step 1: Write the failing test**

```jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TicketDrawer from './TicketDrawer.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const TICKET = { id: 7, title: 'Old title', body: '', area: 'work', status: 'backlog', priority: 2, persona_id: null, repo: '', jira_key: '', tags: ['a'], due_date: '', recap: '', status_locked: false, source: 'manual', events: [{ id: 1, kind: 'created', detail: 'created on the board', created_at: '2026-11-10 09:00:00' }] };

afterEach(() => vi.unstubAllGlobals());

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (init.method === 'PATCH') return ok({ ...TICKET, title: JSON.parse(init.body).title });
    if (init.method === 'POST' && String(url) === '/api/tickets') return ok({ ...TICKET, id: 9, title: JSON.parse(init.body).title });
    if (init.method === 'POST') return ok(TICKET);
    return ok(TICKET);
  }));
  return calls;
}

test('saving an existing ticket sends a PATCH with the edited fields', async () => {
  const calls = stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" personas={[]} onClose={() => {}} /></ToastProvider>);
  const title = await screen.findByLabelText('Title');
  expect(title.value).toBe('Old title');
  fireEvent.change(title, { target: { value: 'New title' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.parse(i.body).title === 'New title' && JSON.parse(i.body).tags === 'a')).toBe(true));
  expect(screen.getByText('created on the board')).toBeTruthy();
});

test('a new ticket POSTs and navigates to the created id', async () => {
  const calls = stub();
  window.location.hash = '#board/new';
  render(<ToastProvider><TicketDrawer id={null} defaultArea="home" personas={[]} onClose={() => {}} /></ToastProvider>);
  fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Brand new' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets' && i.method === 'POST' && JSON.parse(i.body).area === 'home')).toBe(true));
  await waitFor(() => expect(window.location.hash).toBe('#board/9'));
});

test('adding a note POSTs an event', async () => {
  const calls = stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" personas={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  fireEvent.change(screen.getByPlaceholderText('Add a note to the history'), { target: { value: 'spoke to Natalie' } });
  fireEvent.click(screen.getByText('Add note'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/events' && i.method === 'POST' && JSON.parse(i.body).detail === 'spoke to Natalie')).toBe(true));
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm run web:test`
Expected: FAIL: `Unable to find a label with the text of: Title` (the placeholder renders nothing).

- [ ] **Step 3: Replace `web/src/pages/board/TicketDrawer.jsx`**

```jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { navigate } from '../../lib/router.js';
import { useToast } from '../../lib/toast.jsx';
import { fmtTs } from '../../lib/format.js';
import Drawer from '../../components/Drawer.jsx';
import { Pill } from './Card.jsx';
import { STATUS_LABEL } from './Column.jsx';

const EMPTY = (area) => ({ id: null, title: '', body: '', area, status: 'backlog', priority: 2, persona_id: null, repo: '', jira_key: '', tags: [], due_date: '', recap: '', status_locked: false, source: 'manual', events: [] });

function toForm(t) {
  return { title: t.title, body: t.body, area: t.area, status: t.status, priority: String(t.priority), persona_id: t.persona_id ?? '', repo: t.repo, jira_key: t.jira_key, tags: (t.tags || []).join(', '), due_date: t.due_date, recap: t.recap, status_locked: !!t.status_locked };
}

function Field({ id, label, children }) {
  return <div><label htmlFor={id} className="label">{label}</label>{children}</div>;
}

export default function TicketDrawer({ id, defaultArea, personas, onClose }) {
  const toast = useToast();
  const [t, setT] = useState(null);
  const [form, setForm] = useState(null);
  const [brief, setBrief] = useState(null);
  const [note, setNote] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    const data = id ? await api('GET', `/api/tickets/${id}`) : EMPTY(defaultArea);
    setT(data); setForm(toForm(data));
  }, [id, defaultArea]);
  useEffect(() => { load().catch((e) => toast(e.message)); }, [load, toast]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

  const save = async () => {
    try {
      const body = { ...form, priority: Number(form.priority), persona_id: form.persona_id || null };
      const saved = id ? await api('PATCH', `/api/tickets/${id}`, body) : await api('POST', '/api/tickets', body);
      toast(`Saved #${saved.id}`);
      if (id) load(); else navigate(`#board/${saved.id}`);
    } catch (e) { toast(e.message); }
  };
  const addNote = async () => {
    if (!note.trim()) return;
    try { await api('POST', `/api/tickets/${id}/events`, { kind: 'note', detail: note.trim() }); setNote(''); load(); } catch (e) { toast(e.message); }
  };
  const preview = async () => { try { setBrief((await api('GET', `/api/tickets/${id}/brief`)).brief); } catch (e) { toast(e.message); } };
  const dispatch = async () => {
    try { const r = await api('POST', `/api/tickets/${id}/dispatch`); toast('Stub: brief written, nothing sent'); setBrief(`Stub dispatch wrote ${r.brief_file}\n\n${r.brief}`); load(); }
    catch (e) { toast(e.message); }
  };
  const del = async () => {
    if (!confirmDelete) return setConfirmDelete(true);
    try { await api('DELETE', `/api/tickets/${id}`); toast(`Deleted #${id}`); onClose(); } catch (e) { toast(e.message); }
  };

  if (!t || !form) return null;
  const title = id ? `Ticket #${id}` : 'New ticket';
  const footer = (
    <>
      <button type="button" className="btn-primary" onClick={save}>Save</button>
      {id && <button type="button" className="btn" onClick={preview}>Preview brief</button>}
      {id && <button type="button" className="btn" onClick={dispatch} title="Stubbed: writes the brief to ./outbox, sends nothing">Dispatch (stub)</button>}
      {id && <button type="button" className="btn-danger" onClick={del}>{confirmDelete ? 'Confirm delete' : 'Delete'}</button>}
    </>
  );

  return (
    <Drawer title={title} onClose={onClose} footer={footer}>
      <div className="flex items-center gap-2 text-xs text-muted">
        <Pill tone="src">{t.source}</Pill>
        {t.source === 'slack-watcher' && (
          <span>
            Slack thread {t.slack_link ? <a className="text-accent" href={t.slack_link} target="_blank" rel="noreferrer">{t.slack_thread_ts}</a> : t.slack_thread_ts}
            {' · '}watcher status <b>{t.watcher_status}</b>
            {t.worker_session_id && <> · worker <code>{t.worker_session_id}</code></>}
            {t.cwd && <> · cwd <code>{t.cwd}</code>{t.worktree ? ' (worktree)' : ''}</>}
          </span>
        )}
        {t.source === 'markdown' && <span>from {t.source_ref}</span>}
      </div>

      <Field id="f-title" label="Title"><input id="f-title" className="input" value={form.title} onChange={set('title')} /></Field>
      <Field id="f-body" label="Body"><textarea id="f-body" className="input min-h-24" value={form.body} onChange={set('body')} /></Field>
      <div className="grid grid-cols-3 gap-3">
        <Field id="f-area" label="Area">
          <select id="f-area" className="input" value={form.area} onChange={set('area')}><option value="work">work</option><option value="home">home</option></select>
        </Field>
        <Field id="f-status" label="Status">
          <select id="f-status" className="input" value={form.status} onChange={set('status')}>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </Field>
        <Field id="f-priority" label="Priority">
          <select id="f-priority" className="input" value={form.priority} onChange={set('priority')}><option value="1">P1 high</option><option value="2">P2 normal</option><option value="3">P3 low</option></select>
        </Field>
      </div>
      <Field id="f-persona" label="Persona">
        <select id="f-persona" className="input" value={form.persona_id} onChange={set('persona_id')}>
          <option value="">unassigned</option>
          {personas.map((p) => <option key={p.id} value={p.id}>{p.emoji} {p.name} ({p.area})</option>)}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="f-repo" label="Repo or area"><input id="f-repo" className="input" value={form.repo} onChange={set('repo')} placeholder="data-domain-policy, shelfline, ..." /></Field>
        <Field id="f-jira" label="Jira key"><input id="f-jira" className="input" value={form.jira_key} onChange={set('jira_key')} /></Field>
        <Field id="f-tags" label="Tags (comma separated)"><input id="f-tags" className="input" value={form.tags} onChange={set('tags')} /></Field>
        <Field id="f-due" label="Due date"><input id="f-due" type="date" className="input" value={form.due_date} onChange={set('due_date')} /></Field>
      </div>
      <Field id="f-recap" label="Recap (what happened, where it stands)"><textarea id="f-recap" className="input min-h-20" value={form.recap} onChange={set('recap')} /></Field>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.status_locked} onChange={set('status_locked')} /> Lock status (a watcher sync will not move it)</label>

      {brief && <div className="mt-4"><div className="label">Brief</div><pre className="max-h-72 overflow-auto rounded-lg border border-line bg-bg p-3 text-xs whitespace-pre-wrap">{brief}</pre></div>}

      {id && (
        <div className="mt-5">
          <div className="label">History</div>
          <div className="flex gap-2">
            <input className="input" placeholder="Add a note to the history" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addNote(); }} />
            <button type="button" className="btn shrink-0" onClick={addNote}>Add note</button>
          </div>
          <ul className="mt-2 divide-y divide-line text-sm">
            {t.events.map((e) => (
              <li key={e.id} className="flex gap-3 py-1.5"><time className="w-28 shrink-0 text-xs text-muted">{fmtTs(e.created_at)}</time><span className="w-16 shrink-0 text-xs font-medium text-muted">{e.kind}</span><span className="break-words">{e.detail}</span></li>
            ))}
            {!t.events.length && <li className="py-1.5 text-muted">nothing yet</li>}
          </ul>
        </div>
      )}
    </Drawer>
  );
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run web:test`
Expected: all PASS (3 new in TicketDrawer).

- [ ] **Step 5: Check in the browser**

Run: `npm run dev`, open `http://localhost:5173/#board`. Click a card.
Expected: a drawer slides in from the right with the ticket; edit the title and Save shows "Saved #n" and the card updates; Add note appends to History; Preview brief shows text; Delete asks for a second click; Escape and Close both return to `#board`. New ticket from the toolbar opens an empty form and Save lands on the new ticket.

- [ ] **Step 6: Commit**

```bash
git add web/src
git commit -m "feat(web): ticket drawer with edit, notes, brief and delete

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 6: Personas page and drawer

**Files:**
- Create: `web/src/pages/Personas.jsx`, `web/src/pages/personas/PersonaDrawer.jsx`, `web/src/pages/Personas.test.jsx`
- Modify: `web/src/App.jsx`

- [ ] **Step 1: Write the failing test `web/src/pages/Personas.test.jsx`**

```jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Personas from './Personas.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const P = { id: 3, name: 'PR Reviewer', role: 'Peer-reviews pull requests', area: 'work', emoji: '🔍', default_repo: '', skills: ['modelling-review'], system_prompt: 'You review.', active: true, source: 'seed', open_tickets: 2 };

afterEach(() => vi.unstubAllGlobals());

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    const u = String(url);
    if (u === '/api/skills') return ok([{ name: 'modelling-review', description: 'dbt review' }, { name: 'slack:standup', description: '' }]);
    if (u.startsWith('/api/personas/3')) return ok(P);
    if (u.startsWith('/api/personas')) return ok([P]);
    return ok({});
  }));
  return calls;
}

test('lists personas with role, skills and open ticket count', async () => {
  stub();
  render(<ToastProvider><Personas arg="" /></ToastProvider>);
  expect(await screen.findByText('PR Reviewer')).toBeTruthy();
  expect(screen.getByText('Peer-reviews pull requests')).toBeTruthy();
  expect(screen.getByText('2 open tickets')).toBeTruthy();
});

test('editing a persona PATCHes the ticked skills', async () => {
  const calls = stub();
  render(<ToastProvider><Personas arg="3" /></ToastProvider>);
  const box = await screen.findByLabelText('slack:standup');
  // The drawer reloads once the skills list arrives; wait for the existing skill to be ticked before changing anything.
  await waitFor(() => expect(screen.getByLabelText('modelling-review').checked).toBe(true));
  fireEvent.click(box);
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/personas/3' && i.method === 'PATCH' && JSON.parse(i.body).skills.includes('slack:standup') && JSON.parse(i.body).skills.includes('modelling-review'))).toBe(true));
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm run web:test`
Expected: FAIL with `Failed to resolve import "./Personas.jsx"`

- [ ] **Step 3: Create `web/src/pages/personas/PersonaDrawer.jsx`**

```jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';
import Drawer from '../../components/Drawer.jsx';
import { Pill } from '../board/Card.jsx';

const EMPTY = { id: null, name: '', role: '', area: 'work', emoji: '', default_repo: '', skills: [], system_prompt: '', active: true, source: 'manual' };

function Field({ id, label, children }) {
  return <div><label htmlFor={id} className="label">{label}</label>{children}</div>;
}

export default function PersonaDrawer({ id, skills, onClose, onSaved }) {
  const toast = useToast();
  const [p, setP] = useState(null);
  const [form, setForm] = useState(null);
  const [ticked, setTicked] = useState(new Set());
  const [extra, setExtra] = useState('');
  const [filter, setFilter] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const load = useCallback(async () => {
    const data = id ? await api('GET', `/api/personas/${id}`) : EMPTY;
    const known = new Set(skills.map((s) => s.name));
    setP(data);
    setForm({ name: data.name, role: data.role, area: data.area, emoji: data.emoji, default_repo: data.default_repo, system_prompt: data.system_prompt, active: !!data.active });
    setTicked(new Set(data.skills.filter((s) => known.has(s))));
    setExtra(data.skills.filter((s) => !known.has(s)).join(', '));
  }, [id, skills]);
  useEffect(() => { load().catch((e) => toast(e.message)); }, [load, toast]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const toggle = (name) => setTicked((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });

  const save = async () => {
    const body = { ...form, skills: [...ticked, ...extra.split(',').map((s) => s.trim()).filter(Boolean)] };
    try {
      const saved = id ? await api('PATCH', `/api/personas/${id}`, body) : await api('POST', '/api/personas', body);
      toast(`Saved ${saved.name}`); onSaved();
    } catch (e) { toast(e.message); }
  };
  const del = async () => {
    if (!confirmDelete) return setConfirmDelete(true);
    try { await api('DELETE', `/api/personas/${id}`); toast(`Deleted ${p.name}; its tickets are unassigned`); onSaved(); } catch (e) { toast(e.message); }
  };

  if (!p || !form) return null;
  const visible = skills.filter((s) => s.name.toLowerCase().includes(filter.toLowerCase()));
  const footer = (
    <>
      <button type="button" className="btn-primary" onClick={save}>Save</button>
      {id && <button type="button" className="btn-danger" onClick={del}>{confirmDelete ? 'Confirm delete' : 'Delete'}</button>}
    </>
  );
  return (
    <Drawer title={id ? p.name : 'New persona'} onClose={onClose} footer={footer}>
      <Pill tone="src">{p.source}</Pill>
      <div className="grid grid-cols-[1fr_80px] gap-3">
        <Field id="p-name" label="Name"><input id="p-name" className="input" value={form.name} onChange={set('name')} /></Field>
        <Field id="p-emoji" label="Emoji"><input id="p-emoji" className="input" value={form.emoji} onChange={set('emoji')} /></Field>
      </div>
      <Field id="p-role" label="Role (one line)"><input id="p-role" className="input" value={form.role} onChange={set('role')} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field id="p-area" label="Area">
          <select id="p-area" className="input" value={form.area} onChange={set('area')}>{['work', 'home', 'both'].map((a) => <option key={a} value={a}>{a}</option>)}</select>
        </Field>
        <Field id="p-repo" label="Default repo"><input id="p-repo" className="input" value={form.default_repo} onChange={set('default_repo')} /></Field>
      </div>
      <div className="label">Allowed skills <span className="text-muted/70">(scanned from ~/.claude; type extra ones below)</span></div>
      <input className="input mb-2" placeholder="Filter skills" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="max-h-56 overflow-auto rounded-lg border border-line p-2">
        {visible.map((s) => (
          <label key={s.name} className="flex items-center gap-2 py-0.5 text-sm" title={s.description}>
            <input type="checkbox" checked={ticked.has(s.name)} onChange={() => toggle(s.name)} aria-label={s.name} />
            <span className="font-mono text-xs">{s.name}</span>
          </label>
        ))}
        {!visible.length && <div className="text-sm text-muted">no skills match</div>}
      </div>
      <input className="input mt-2" placeholder="Extra skills, comma separated" value={extra} onChange={(e) => setExtra(e.target.value)} />
      <Field id="p-prompt" label="System prompt"><textarea id="p-prompt" className="input min-h-44 font-mono text-xs" value={form.system_prompt} onChange={set('system_prompt')} /></Field>
      <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={form.active} onChange={set('active')} /> Active</label>
    </Drawer>
  );
}
```

- [ ] **Step 4: Create `web/src/pages/Personas.jsx`**

```jsx
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../lib/router.js';
import { useToast } from '../lib/toast.jsx';
import { Pill } from './board/Card.jsx';
import PersonaDrawer from './personas/PersonaDrawer.jsx';

export default function Personas({ arg }) {
  const toast = useToast();
  const [personas, setPersonas] = useState([]);
  const [skills, setSkills] = useState([]);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try { const [p, s] = await Promise.all([api('GET', '/api/personas?all=1'), api('GET', '/api/skills')]); setPersonas(p); setSkills(s); setError(''); }
    catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const rescan = async () => { try { const r = await api('POST', '/api/skills/refresh'); toast(`${r.count} skills found`); load(); } catch (e) { toast(e.message); } };
  const close = useCallback(() => navigate('#personas'), []);
  const saved = useCallback(() => { navigate('#personas'); load(); }, [load]);
  const active = personas.filter((p) => p.active).length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted">{active} active, {personas.length - active} inactive. Inactive ones are hidden from the ticket form.</span>
        <span className="flex-1" />
        <button type="button" className="btn" onClick={rescan}>Rescan skills ({skills.length})</button>
        <button type="button" className="btn-primary" onClick={() => navigate('#personas/new')}>New persona</button>
      </div>
      {error && <p className="text-p1">{error}</p>}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
        {personas.map((p) => (
          <div key={p.id} onClick={() => navigate(`#personas/${p.id}`)}
            className={`cursor-pointer rounded-xl border border-line bg-panel p-4 shadow-sm transition hover:-translate-y-px hover:shadow-md ${p.active ? '' : 'opacity-50'}`}>
            <div className="flex items-center gap-2 text-sm font-semibold">
              <span>{p.emoji}</span><span>{p.name}</span>
              <Pill tone={p.area === 'both' ? 'default' : p.area}>{p.area}</Pill>
              {p.source === 'paperclip' && <Pill tone="src">paperclip</Pill>}
            </div>
            <div className="mt-1 text-sm text-muted">{p.role || <i>no role</i>}{p.default_repo ? ` · ${p.default_repo}` : ''}</div>
            <div className="mt-2 font-mono text-[11px] text-muted">{p.skills.length ? p.skills.join(', ') : 'no skills listed'}</div>
            <div className="mt-2 text-xs text-muted">{p.open_tickets} open ticket{p.open_tickets === 1 ? '' : 's'}</div>
          </div>
        ))}
      </div>
      {arg && <PersonaDrawer id={arg === 'new' ? null : Number(arg)} skills={skills} onClose={close} onSaved={saved} />}
    </div>
  );
}
```

- [ ] **Step 5: Wire into `web/src/App.jsx`**

Add `import Personas from './pages/Personas.jsx';` and change the `PAGES` entry to `personas: Personas,`.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm run web:test`
Expected: all PASS (2 new in Personas).

- [ ] **Step 7: Check in the browser**

Run: `npm run dev`, open `http://localhost:5173/#personas`.
Expected: persona cards in a grid; clicking one opens the drawer with skills ticked; filter narrows the skills list; Save returns to the grid with a toast; "Rescan skills" shows a count.

- [ ] **Step 8: Commit**

```bash
git add web/src
git commit -m "feat(web): personas page and drawer

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 7: Import page

**Files:**
- Create: `web/src/pages/Import.jsx`, `web/src/pages/Import.test.jsx`
- Modify: `web/src/App.jsx`

- [ ] **Step 1: Write the failing test `web/src/pages/Import.test.jsx`**

```jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Import from './Import.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
afterEach(() => vi.unstubAllGlobals());

test('preview shows the parsed tickets and import posts text', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).endsWith('/preview')) return ok([{ title: 'Book dentist', status: 'backlog', area: 'home', priority: 1, tags: [], persona: '', due_date: '2026-11-12' }]);
    return ok({ created: 1, updated: 0 });
  }));
  render(<ToastProvider><Import /></ToastProvider>);
  fireEvent.change(screen.getByLabelText('Or paste text'), { target: { value: '- [ ] Book dentist #p1 due:2026-11-12' } });
  fireEvent.click(screen.getByText('Preview'));
  expect(await screen.findByText(/\[ \] home P1 Book dentist due 2026-11-12/)).toBeTruthy();
  fireEvent.click(screen.getByText('Import'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/import/markdown' && i.method === 'POST' && JSON.parse(i.body).text.includes('Book dentist'))).toBe(true));
  expect(await screen.findByText('1 created, 0 updated')).toBeTruthy();
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm run web:test`
Expected: FAIL with `Failed to resolve import "./Import.jsx"`

- [ ] **Step 3: Create `web/src/pages/Import.jsx`**

```jsx
import { useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../lib/toast.jsx';

export default function Import() {
  const toast = useToast();
  const [area, setArea] = useState('work');
  const [path, setPath] = useState('');
  const [text, setText] = useState('');
  const [out, setOut] = useState('');

  const preview = async () => {
    try {
      const items = await api('POST', '/api/import/markdown/preview', { text, area });
      setOut(`${items.length} ticket(s) would be created\n` + items.map((i) => `${i.status === 'done' ? '[x]' : '[ ]'} ${i.area} P${i.priority} ${i.title}${i.persona ? ' @' + i.persona : ''}${i.due_date ? ' due ' + i.due_date : ''}${i.tags.length ? ' #' + i.tags.join(' #') : ''}`).join('\n'));
    } catch (e) { toast(e.message); }
  };
  const go = async () => {
    try {
      const body = { area };
      if (path.trim()) body.path = path.trim(); else body.text = text;
      const r = await api('POST', '/api/import/markdown', body);
      setOut(JSON.stringify(r, null, 2));
      toast(`${r.created} created, ${r.updated} updated`);
    } catch (e) { toast(e.message); }
  };

  return (
    <div className="max-w-3xl">
      <h2 className="text-lg font-semibold">Import notes as tickets</h2>
      <p className="mt-1 text-sm text-muted">
        Paste a daily note or todo list, or give a file path on this machine. Lines like <code>- [ ] thing</code> become tickets (<code>[x]</code> = done).
        Markers on a line: <code>#home</code> <code>#work</code> <code>#p1</code>..<code>#p3</code> <code>@persona-name</code> <code>due:2026-11-20</code> <code>AC-12345</code>;
        other <code>#tags</code> and the nearest heading become tags. A front-matter line <code>area: home</code> sets the default area.
        Re-importing the same file updates the same tickets.
      </p>
      <div className="grid grid-cols-[160px_1fr] gap-3">
        <div><label htmlFor="i-area" className="label">Default area</label>
          <select id="i-area" className="input" value={area} onChange={(e) => setArea(e.target.value)}><option value="work">work</option><option value="home">home</option></select></div>
        <div><label htmlFor="i-path" className="label">File path (optional, read on this machine)</label>
          <input id="i-path" className="input" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/chrisredgrave/Developer/obsidian/.../2026-11-09.md" /></div>
      </div>
      <label htmlFor="i-text" className="label">Or paste text</label>
      <textarea id="i-text" className="input min-h-48 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={'# Monday\n- [ ] Book dentist #p1 due:2026-11-12\n- [ ] Review AC-89783 PR @pr-reviewer #work'} />
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn" onClick={preview}>Preview</button>
        <button type="button" className="btn-primary" onClick={go}>Import</button>
      </div>
      {out && <pre className="mt-3 overflow-auto rounded-lg border border-line bg-panel p-3 text-xs whitespace-pre-wrap">{out}</pre>}
    </div>
  );
}
```

- [ ] **Step 4: Wire into `web/src/App.jsx`**

Add `import Import from './pages/Import.jsx';`, set `import: Import,` in `PAGES`, and delete the `Stub` line (nothing uses it now).

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm run web:test`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add web/src
git commit -m "feat(web): markdown import page

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 8: Command palette (Cmd+K)

**Files:**
- Create: `web/src/components/CommandPalette.jsx`, `web/src/components/CommandPalette.test.jsx`
- Modify: `web/src/App.jsx`

- [ ] **Step 1: Write the failing test `web/src/components/CommandPalette.test.jsx`**

```jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CommandPalette from './CommandPalette.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
afterEach(() => vi.unstubAllGlobals());

test('typing filters tickets and Enter jumps to the ticket', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok([{ id: 3, title: 'Fix the mart', jira_key: 'AC-1' }, { id: 4, title: 'Book dentist', jira_key: '' }])));
  const onClose = vi.fn();
  window.location.hash = '#personas';
  render(<CommandPalette open onClose={onClose} />);
  await screen.findByText('Fix the mart');
  const input = screen.getByPlaceholderText('Jump to a ticket or action…');
  fireEvent.change(input, { target: { value: 'mart' } });
  expect(screen.queryByText('Book dentist')).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(window.location.hash).toBe('#board/3'));
  expect(onClose).toHaveBeenCalled();
});

test('actions are listed and matched by name', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok([])));
  render(<CommandPalette open onClose={() => {}} />);
  fireEvent.change(screen.getByPlaceholderText('Jump to a ticket or action…'), { target: { value: 'new' } });
  expect(screen.getByText('New ticket')).toBeTruthy();
  expect(screen.queryByText('Go to Personas')).toBeNull();
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npm run web:test`
Expected: FAIL with `Failed to resolve import "./CommandPalette.jsx"`

- [ ] **Step 3: Create `web/src/components/CommandPalette.jsx`**

```jsx
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../lib/router.js';

const ACTIONS = [
  { id: 'new', label: 'New ticket', hint: 'action', run: () => navigate('#board/new') },
  { id: 'board', label: 'Go to Board', hint: 'action', run: () => navigate('#board') },
  { id: 'personas', label: 'Go to Personas', hint: 'action', run: () => navigate('#personas') },
  { id: 'import', label: 'Go to Import', hint: 'action', run: () => navigate('#import') },
];

export default function CommandPalette({ open, onClose }) {
  const [q, setQ] = useState('');
  const [tickets, setTickets] = useState([]);
  const [i, setI] = useState(0);

  useEffect(() => {
    if (!open) return;
    setQ(''); setI(0);
    api('GET', '/api/tickets').then(setTickets).catch(() => setTickets([]));
  }, [open]);

  if (!open) return null;
  const needle = q.trim().toLowerCase();
  const matchT = (t) => !needle || t.title.toLowerCase().includes(needle) || (t.jira_key || '').toLowerCase().includes(needle) || String(t.id) === needle.replace(/^#/, '');
  const items = [
    ...ACTIONS.filter((a) => !needle || a.label.toLowerCase().includes(needle)),
    ...tickets.filter(matchT).slice(0, 12).map((t) => ({ id: `t${t.id}`, label: t.title, hint: `#${t.id}${t.jira_key ? ' · ' + t.jira_key : ''}`, run: () => navigate(`#board/${t.id}`) })),
  ];
  const pick = (it) => { onClose(); it.run(); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(x + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(x - 1, 0)); }
    else if (e.key === 'Enter' && items[i]) pick(items[i]);
    else if (e.key === 'Escape') onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[18vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div className="w-[560px] overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setI(0); }} onKeyDown={onKey}
          placeholder="Jump to a ticket or action…" className="w-full border-b border-line bg-transparent px-4 py-3 text-sm outline-none" />
        <ul className="max-h-80 overflow-auto py-1">
          {items.map((it, idx) => (
            <li key={it.id} onMouseEnter={() => setI(idx)} onClick={() => pick(it)}
              className={`flex cursor-pointer items-center justify-between px-4 py-2 text-sm ${idx === i ? 'bg-accent/10' : ''}`}>
              <span className="truncate">{it.label}</span><span className="ml-3 shrink-0 text-xs text-muted">{it.hint}</span>
            </li>
          ))}
          {!items.length && <li className="px-4 py-3 text-sm text-muted">Nothing matches</li>}
        </ul>
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Wire into `web/src/App.jsx`**

Add `import CommandPalette from './components/CommandPalette.jsx';` and replace the line

```jsx
{palette && <div className="fixed inset-0 z-50 bg-black/40" onMouseDown={() => setPalette(false)} />}
```

with

```jsx
<CommandPalette open={palette} onClose={() => setPalette(false)} />
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm run web:test`
Expected: all PASS.

- [ ] **Step 6: Check in the browser**

Run: `npm run dev`. Press Cmd+K, type part of a ticket title, press Enter.
Expected: the palette closes and the ticket drawer opens on the board. Arrow keys move the highlight; Escape closes.

- [ ] **Step 7: Commit**

```bash
git add web/src
git commit -m "feat(web): command palette (Cmd+K) for tickets and actions

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 9: Electron main and preload

**Files:**
- Create: `electron/main.cjs`, `electron/preload.cjs`

- [ ] **Step 1: Check that Electron's bundled Node has `node:sqlite`**

Run:

```bash
ELECTRON_RUN_AS_NODE=1 npx electron -e "const {DatabaseSync}=require('node:sqlite'); new DatabaseSync(':memory:').exec('select 1'); console.log('sqlite ok', process.versions.node)"
```

Expected: `sqlite ok 2x.y.z`. If this prints an error instead, use the fallback in Step 3 (spawn the system `node`) and skip the `utilityProcess` version.

- [ ] **Step 2: Create `electron/preload.cjs`**

```js
// Runs in the renderer before the page, sandboxed. The token arrives via additionalArguments in main.cjs.
const { contextBridge } = require('electron');

function arg(name) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : '';
}

contextBridge.exposeInMainWorld('claudeBoard', {
  baseUrl: '',            // the page is loaded from the server, so API calls are same-origin
  token: arg('claude-board-token'),
  isElectron: true,
  platform: process.platform,
});
```

- [ ] **Step 3: Create `electron/main.cjs`**

```js
const { app, BrowserWindow, dialog, shell, utilityProcess } = require('electron');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
let server = null;
let win = null;

function serverEnv() {
  const userData = app.getPath('userData'); // ~/Library/Application Support/Claude Board
  return {
    ...process.env,
    PORT: '0',
    HOST: '127.0.0.1',
    CLAUDE_BOARD_TOKEN: crypto.randomBytes(24).toString('hex'),
    CLAUDE_BOARD_DB: process.env.CLAUDE_BOARD_DB || path.join(userData, 'board.db'),
    CLAUDE_BOARD_OUTBOX: process.env.CLAUDE_BOARD_OUTBOX || path.join(userData, 'outbox'),
  };
}

// Forks server.js inside Electron's own Node. Resolves with { url, token } once it is listening.
function startServer() {
  const env = serverEnv();
  server = utilityProcess.fork(path.join(ROOT, 'server.js'), [], { env, execArgv: ['--no-warnings'], stdio: 'inherit', serviceName: 'claude-board-server' });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The board server did not start within 15 seconds.')), 15000);
    server.on('message', (m) => { if (m && m.type === 'listening') { clearTimeout(timer); resolve({ url: m.url, token: env.CLAUDE_BOARD_TOKEN }); } });
    server.on('exit', (code) => {
      clearTimeout(timer);
      server = null;
      reject(new Error(`The board server exited with code ${code}.`));
      if (win) { dialog.showErrorBox('Claude Board', `The board server stopped (exit code ${code}). The app will quit.`); app.quit(); }
    });
  });
}

function createWindow({ url, token }) {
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
  win.webContents.setWindowOpenHandler(({ url: target }) => { shell.openExternal(target); return { action: 'deny' }; });
  win.on('closed', () => { win = null; });
  win.loadURL(`${url}/#board`);
}

app.whenReady().then(async () => {
  try { createWindow(await startServer()); }
  catch (e) { dialog.showErrorBox('Claude Board', e.message); app.quit(); }
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { if (server) { server.kill(); server = null; } });
```

**Fallback if Step 1 failed** (Electron's Node lacks `node:sqlite`): replace `startServer` with a `child_process.spawn` of the system Node and read the `CLAUDE_BOARD_LISTENING` line from stdout:

```js
const { spawn } = require('node:child_process');
function startServer() {
  const env = serverEnv();
  const node = process.env.CLAUDE_BOARD_NODE || '/opt/homebrew/bin/node';
  server = spawn(node, ['--no-warnings', path.join(ROOT, 'server.js')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The board server did not start within 15 seconds.')), 15000);
    let buf = '';
    server.stdout.on('data', (chunk) => {
      buf += chunk; process.stdout.write(chunk);
      const m = buf.match(/CLAUDE_BOARD_LISTENING (\{.*\})/);
      if (m) { clearTimeout(timer); resolve({ url: JSON.parse(m[1]).url, token: env.CLAUDE_BOARD_TOKEN }); }
    });
    server.on('exit', (code) => { clearTimeout(timer); server = null; reject(new Error(`The board server exited with code ${code}.`)); if (win) { dialog.showErrorBox('Claude Board', `The board server stopped (exit code ${code}).`); app.quit(); } });
  });
}
```

- [ ] **Step 4: Run the app**

Run: `npm run electron`
Expected: a native window titled Claude Board opens on the board with the left rail under the traffic lights; the terminal shows `claude-board on http://127.0.0.1:<port> (token required)`. Because the database now lives in `~/Library/Application Support/Claude Board/board.db`, the first launch seeds personas and watcher tickets (`first run: seeding ...` in the terminal).

Check in the window: create a ticket, drag it to In progress, open a persona, press Cmd+K. All work as in the browser.

- [ ] **Step 5: Check the token is enforced and the server dies with the app**

With the app open, run `curl -s http://127.0.0.1:<port>/api/health` using the port from the terminal.
Expected: `{"error":"unauthorized"}`.

Quit the app (Cmd+Q). Run `lsof -nP -iTCP:<port> -sTCP:LISTEN`.
Expected: no output (the server exited).

- [ ] **Step 6: Commit**

```bash
git add electron/
git commit -m "feat(electron): desktop shell that runs the board server with a per-launch token

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

### Task 10: Packaging, remove the old front end, README

**Files:**
- Delete: `public/`
- Modify: `README.md`

- [ ] **Step 1: Build the app bundle**

Run: `npm run dist`
Expected: `release/mac-arm64/Claude Board.app` exists (electron-builder prints `building target=dir`). Warnings about code signing identity are fine; the app is ad-hoc signed for local use.

- [ ] **Step 2: Launch the bundle**

Run: `open "release/mac-arm64/Claude Board.app"`
Expected: the same window as `npm run electron`, using the same database in `~/Library/Application Support/Claude Board/`. Quit it.

To put it in Applications: drag `Claude Board.app` from `release/mac-arm64/` into `/Applications` (or `cp -R`). Launch at login and the menu-bar icon come in slice 9.

- [ ] **Step 3: Delete the old front end**

```bash
git rm -r public
```

Run: `npm test`
Expected: all node and vitest tests PASS (nothing referenced `public/`).

- [ ] **Step 4: Update `README.md`**

Replace the "Run it" section and the `public/` line in "Layout" with:

````markdown
## Run it

Desktop app (Electron):

```bash
cd ~/Developer/claude-board
npm install
npm run electron        # builds the React front end, then opens the window
npm run dist            # builds release/mac-arm64/Claude Board.app; drag it to /Applications
```

The desktop app keeps its database and outbox in `~/Library/Application Support/Claude Board/`.
To carry over a database from the standalone server, copy `data/board.db` there before the
first launch.

Browser development (hot reload):

```bash
npm run dev             # server on http://127.0.0.1:3210 (no token) + Vite on http://localhost:5173
```

Standalone server only (API on 3210, plus the built front end if `web/dist` exists):

```bash
npm start
npm run web:build       # rebuild web/dist
```

In Electron the server listens on a random 127.0.0.1 port and every `/api` request must carry a
per-launch token (`Authorization: Bearer ...`). `npm start` without `CLAUDE_BOARD_TOKEN` is open
on localhost, which is what `npm run dev` and the tests rely on.

Tests:

```bash
npm test                # node:test (server) + vitest (web)
```
````

And in the Layout block replace `public/                index.html, app.js, style.css` with:

```
src/http.js            request handler: token check, /api dispatch, static files
web/                   React + Vite + Tailwind front end (web/src/pages, components, lib)
electron/              main.cjs (window + server process), preload.cjs (token bridge)
```

- [ ] **Step 5: Commit**

```bash
git add -A README.md public
git commit -m "chore: package the desktop app, drop the old plain-JS front end

Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"
```

---

## Done when

- `npm test` passes (server tests including `http.test.js`, and the Vitest suite: api, router, Board, TicketDrawer, Personas, Import, CommandPalette).
- `npm run electron` opens a native window showing the board, personas and import pages with dark/light themes and Cmd+K.
- `curl` to the Electron server without the token gets 401; quitting the app stops the server.
- `npm run dist` produces `release/mac-arm64/Claude Board.app` that launches and shows the same board.
- `public/` is gone and README describes the new commands.

## Deferred from the slice 1 reviews (pick up in slice 2+)

- Content-Security-Policy on `index.html` before slice 3 renders markdown and streamed Claude output
  (the inline theme script in `web/index.html` needs a hash or moving to a file).
- `?token=` query auth is reserved for the slice 3 EventSource stream; keep it out of request logs.
- The packaged app launches from Finder with a minimal PATH: slice 3 needs an explicit `claude`
  binary path (Settings) or a login-shell PATH lookup in `serverEnv()`.
- `setPermissionRequestHandler` denies everything; slice 5/9 (notifications) needs a narrow allow-list.
- electron-builder `files` excludes `node_modules`; adding any runtime dependency must update it
  (and revisit `asar: false` / `npmRebuild: false`).
- `server.log` is append-only with no rotation.
- The old About page is gone; fold "where things live" into the slice 5 Home page or a Settings page.
- The Electron end-to-end smoke test from the spec's Testing section is not in place yet.
- `server.listen` has no error handler (EADDRINUSE on standalone 3210 prints a stack trace).
- Drawers stay on "Loading…" when the load 404s; show the error in the body instead.
- Drawer focus trap and focus return; `aria-activedescendant` on the command palette.
- PersonaDrawer PATCHes the whole form while TicketDrawer sends only changed fields (fine today).
- Token passed to the renderer via `additionalArguments` is visible in `ps` to the same user (accepted).

## Not in this slice

Agents / org chart (slice 2), Claude runs (3), delegation (4), Home page and recaps (5), Jira (6), typed links (7), Obsidian (8), schedules and the menu-bar icon (9). The "Dispatch (stub)" button stays as it is until slice 3 replaces it.
