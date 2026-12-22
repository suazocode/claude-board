// One connection to monday.com: a personal API token, one fixed address, redirects refused, a 20 second timeout, the token redacted
// from every error. Read-only: anything that is not a plain `query` is refused before it is sent, so no caller can change monday.com.
const URL_V2 = 'https://api.monday.com/v2';
export const API_VERSION = '2026-10'; // pinned: monday.com retires versions quarterly, and a request that names none moves by itself

export class MondayError extends Error {
  constructor(message, { status = 0, code = '' } = {}) { super(message); this.status = status; this.code = code; }
}

const AUTH = /^(unauthorized|not authenticated|USER_ACCESS_DENIED|UserUnauthorizedException|Your ip is restricted)/i;
const RATE = /^(COMPLEXITY_BUDGET_EXHAUSTED|ComplexityException|maxConcurrencyExceeded|rate limit exceeded|IP_RATE_LIMIT_EXCEEDED|DAILY_LIMIT_EXCEEDED)/i;

// query(document, variables) -> the `data` object. monday.com answers many errors with HTTP 200 and an `errors` list, sometimes next to
// partial data: any error throws, so a half answer is never mistaken for "these items are gone".
export function makeMondayClient({ token, fetchImpl = fetch }) {
  if (typeof token !== 'string' || token.length < 8 || !/^[\x21-\x7e]+$/.test(token)) throw new MondayError('the monday.com token must be at least 8 printable characters without spaces');
  const redact = (s) => String(s).split(token).join('[redacted]');
  return async function query(document, variables = {}) {
    if (!/^\s*query\b/.test(document) || /\b(mutation|subscription)\b/.test(document)) throw new MondayError('only queries are sent to monday.com');
    let res;
    try {
      res = await fetchImpl(URL_V2, { method: 'POST', redirect: 'error', headers: { authorization: token, 'content-type': 'application/json', 'api-version': API_VERSION },
        body: JSON.stringify({ query: document, variables }), signal: AbortSignal.timeout(20000) });
    } catch (e) { throw new MondayError(`monday.com unreachable: ${redact(e.cause?.code || e.message)}`); }
    let body = null;
    try { body = await res.json(); } catch { /* judged by the status below */ }
    const first = body?.errors?.[0];
    if (res.ok && !first && !body?.error_message && body?.data) return body.data;
    const code = String(first?.extensions?.code || body?.error_code || ''), text = String(first?.message || body?.error_message || '');
    const is = (re) => re.test(code) || re.test(text);
    if (res.status === 429 || is(RATE)) throw new MondayError('monday.com rate limit', { status: 429, code: 'rate' });
    if (res.status === 401 || res.status === 403 || is(AUTH)) throw new MondayError(`monday.com refused the token${text ? `: ${redact(text)}` : ''}`, { status: res.status, code: 'auth' });
    throw new MondayError(text ? `monday.com: ${redact(text)}` : res.ok ? 'monday.com sent an answer I cannot read' : `monday.com http ${res.status}`, { status: res.status });
  };
}
