// In Electron, preload.cjs sets window.claudeBoard = { baseUrl: '', token, isElectron }.
// In the browser (npm run dev) it is unset: same-origin requests, no token, Vite proxies /api.
export function boardConfig() {
  return (typeof window !== 'undefined' && window.claudeBoard) || { baseUrl: '', token: '', isElectron: false };
}

export async function api(method, path, body, extraHeaders = {}) {
  const { baseUrl = '', token = '' } = boardConfig();
  const headers = { ...extraHeaders };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data.error || res.statusText || `HTTP ${res.status}`); err.status = res.status; err.data = data; throw err; }
  return data;
}

// URL for an EventSource: it cannot set headers, so the token travels as ?token= (the server accepts that form).
export function streamUrl(path) {
  const { baseUrl = '', token = '' } = boardConfig();
  return `${baseUrl}${path}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
}

// Deciding a Fable request needs a secret that only the app window can get (the app's main process hands it over; it is not in argv or the
// environment). Fetched once and kept. Outside the app there is none, so nothing extra is sent.
let cached = { from: null, secret: '' };
export async function decideApi(method, path, body) {
  const get = boardConfig().decideSecret;
  let secret = '';
  if (typeof get === 'function') {
    if (cached.from !== get) cached = { from: get, secret: (await get()) || '' };
    secret = cached.secret;
  }
  return api(method, path, body, secret ? { 'x-claude-board-decide': secret } : {});
}
