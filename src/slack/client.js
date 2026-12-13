export class SlackError extends Error {
  constructor(message, { status = 0, retryAfter = 0, code = '' } = {}) { super(message); this.status = status; this.retryAfter = retryAfter; this.code = code; }
}

const BASE = 'https://slack.com/api/';
const METHOD = /^[a-z]+(\.[a-zA-Z]+)+$/; // auth.test, search.messages, conversations.replies ...

// One function: call(method, params) -> parsed body (ok: true). Everything goes to https://slack.com/api/<method> as a
// form POST with the bearer token. Error messages never contain the token.
export function makeSlackClient({ token, fetchImpl = fetch }) {
  if (typeof token !== 'string' || !token) throw new Error('slack token required');
  if (!/^[\x21-\x7e]+$/.test(token)) throw new Error('slack token must be printable ASCII without spaces');
  if (token.length < 8) throw new Error('slack token is too short'); // redacting a tiny substring would mangle messages
  const redact = (s) => String(s).split(token).join('[redacted]');
  return async function call(method, params = {}) {
    if (!METHOD.test(method)) throw new SlackError(`bad slack method ${method}`);
    const url = new URL(method, BASE);
    if (url.origin !== 'https://slack.com') throw new SlackError('refusing a host other than slack.com');
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v != null && v !== '') body.set(k, String(v));
    let res;
    try { res = await fetchImpl(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString(), signal: AbortSignal.timeout(15000) }); }
    catch (e) { throw new SlackError(`slack unreachable: ${redact(e.cause?.code || e.message)}`); }
    if (res.status === 429) throw new SlackError('slack rate limit', { status: 429, retryAfter: Number(res.headers.get('retry-after')) || 30 });
    if (!res.ok) throw new SlackError(`slack http ${res.status}`, { status: res.status });
    let data;
    try { data = await res.json(); } catch { throw new SlackError('slack sent non-JSON'); }
    if (!data || data.ok !== true) throw new SlackError(`slack: ${redact(data?.error || 'unknown error')}`, { code: data?.error || '' });
    return data;
  };
}
