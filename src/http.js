import crypto from 'node:crypto';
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
  // ?token= is for the EventSource run stream (EventSource cannot set headers); every other request uses the header.
  return url.searchParams.get('token') === token;
}

// Browsers attach Origin to cross-site POSTs; refuse any that isn't loopback so a random web page can't drive the open standalone API.
export function originAllowed(req) {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname); } catch { return false; }
}

// Without a token (standalone/dev), a DNS-rebinding page could read /api with same-origin GETs that carry no Origin header.
// Refuse any Host that is not loopback. Vite's proxy keeps Host: localhost:5173, so browser dev still works.
export function hostAllowed(req) {
  const host = req.headers.host;
  if (!host) return true; // HTTP/1.0 or a local tool; nothing a browser would send
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(`http://${host}`).hostname); } catch { return false; }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 5e6) { reject(new HttpError(413, 'body too large')); req.destroy(); } });
    req.on('end', () => { if (!data) return resolve({}); try { resolve(JSON.parse(data)); } catch { reject(new HttpError(400, 'invalid JSON')); } });
  });
}

// The routes only Chris may use: a Fable decision, creating subtasks from a proposal, Retry Jira, and adding a subtask by hand
// (the last three can create Jira issues, so they are gated like a decision, not like a Run button).
const DECIDE_ROUTE = /^\/api\/(model-requests\/[^/]+\/decide|subtask-proposals\/[^/]+\/(create|retry-jira)|tickets\/[^/]+\/subtasks)$/;
// decide: { required, secret }, a holder the server updates when the app hands it the secret. Electron sets required (a flag in the environment)
// and sends the secret over its private channel to this process, so the secret is in no argv and no environment where an agent's shell could read it.
export function decideSecretOk(req, decide) {
  const given = Buffer.from(String(req.headers['x-claude-board-decide'] || ''));
  const want = Buffer.from(decide.secret);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

export function createHandler({ api, token = '', staticDir = null, onStream = null, delegateAuth = null, decide = { required: false, secret: '' } }) {
  const root = staticDir ? path.resolve(staticDir) : null;
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body, type = 'application/json', extra = {}) => {
      res.writeHead(status, { 'content-type': type, ...extra });
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    try {
      // Delegation routes: called by the per-run MCP server with that run's token. The board token does not open them.
      if (url.pathname.startsWith('/api/delegate/')) {
        if (!hostAllowed(req)) return send(403, { error: 'forbidden host' });
        if (!originAllowed(req)) return send(403, { error: 'forbidden origin' });
        const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
        const caller = delegateAuth && m ? delegateAuth(m[1]) : null;
        if (caller == null) return send(401, { error: 'unauthorized' });
        const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
        return send(200, await api(req.method, url.pathname, {}, body, { callerRunId: caller }));
      }
      if (url.pathname.startsWith('/api/')) {
        if (!hostAllowed(req)) return send(403, { error: 'forbidden host' });
        if (!originAllowed(req)) return send(403, { error: 'forbidden origin' });
        // Only Chris decides a Fable request or creates subtasks. A live run's token is refused on the decide route by name, so an agent cannot approve its own request
        // even when no board token is set (standalone).
        const isDecide = DECIDE_ROUTE.test(url.pathname);
        const runBearer = /^Bearer (.+)$/.exec(req.headers.authorization || '');
        if (isDecide && runBearer && delegateAuth && delegateAuth(runBearer[1]) != null) return send(403, { error: 'a run token cannot make this decision' });
        if (!authorized(req, url, token)) return send(401, { error: 'unauthorized' });
        // In the app the board token is also in the renderer's argv and the server's environment, so a shell an agent runs could read it. Deciding
        // therefore needs one more secret that only the app window holds (main process memory, sent to this server over a private channel).
        // Standalone (npm start) and tests do not set `required`: there the decide route is no stronger than every other route, and an agent with
        // a shell on the same machine could call it. Run on a machine you do not share with agents you do not trust, or use the app.
        if (isDecide && decide.required) {
          if (!decide.secret) return send(503, { error: 'the app has not finished starting; try again in a moment' });
          if (!decideSecretOk(req, decide)) return send(403, { error: 'this decision needs the app window' });
        }
        const stream = onStream && req.method === 'GET' && url.pathname.match(/^\/api\/runs\/(\d+)\/stream$/);
        if (stream) return onStream(Number(stream[1]), req, res);
        const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req) : {};
        const query = Object.fromEntries(url.searchParams);
        delete query.token;
        return send(200, await api(req.method, url.pathname, query, body));
      }
      if (!root) return send(404, { error: 'not found' });
      let file = path.normalize(path.join(root, url.pathname === '/' ? 'index.html' : url.pathname));
      if (!(file === root || file.startsWith(root + path.sep)) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
      if (!fs.existsSync(file)) return send(404, { error: 'front end not built: run npm run web:build' });
      return send(200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream', path.basename(file) === 'index.html' ? { 'cache-control': 'no-cache' } : {});
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      return send(status, { error: e.message });
    }
  };
}
