// A small read-only IMAP client for Gmail: one fixed server, TLS, only the commands below, and folders opened with EXAMINE (read-only) and
// mail read with BODY.PEEK, so nothing here can change a mailbox or mark mail as read. No dependency, and no model call.
import tls from 'node:tls';

const HOST = 'imap.gmail.com', PORT = 993;
const MAX_BYTES = 40e6; // in one connection
const READ_ONLY = /^(LOGIN|LIST|EXAMINE|UID SEARCH|UID FETCH|LOGOUT)\b/;

export class GmailError extends Error {
  constructor(message, { code = '' } = {}) { super(message); this.code = code; }
}

export const connectGmail = () => tls.connect({ host: HOST, port: PORT, servername: HOST });

const quote = (s) => {
  if (!/^[\x20-\x7e]*$/.test(s)) throw new GmailError('only plain characters can be sent to Gmail');
  return `"${s.replace(/["\\]/g, '\\$&')}"`;
};

// Where the response that starts at `from` ends (just after its CRLF), or -1 when it is not all there yet. {n} at the end of a line means
// n raw bytes follow and the response goes on after them.
function responseEnd(buf, from) {
  for (let at = from; ;) {
    const nl = buf.indexOf('\r\n', at, 'latin1');
    if (nl < 0) return -1;
    const literal = /\{(\d+)\}$/.exec(buf.toString('latin1', Math.max(at, nl - 14), nl));
    if (!literal) return nl + 2;
    at = nl + 2 + Number(literal[1]);
    if (at > buf.length) return -1;
  }
}

// One response as nested lists and strings. Strings are latin1, so each character is one byte of the original.
export function parseResponse(s) {
  let i = 0;
  const list = () => {
    const out = [];
    while (i < s.length) {
      const c = s[i];
      if (c === ' ' || c === '\r' || c === '\n') { i++; continue; }
      if (c === ')') { i++; return out; }
      if (c === '(') { i++; out.push(list()); continue; }
      if (c === '"') {
        let v = '';
        for (i++; i < s.length && s[i] !== '"'; i++) { if (s[i] === '\\') i++; v += s[i] ?? ''; }
        i++; out.push(v); continue;
      }
      const literal = c === '{' ? /^\{(\d+)\}\r\n/.exec(s.slice(i, i + 16)) : null;
      if (literal) { i += literal[0].length; out.push(s.slice(i, i + Number(literal[1]))); i += Number(literal[1]); continue; }
      let j = i, depth = 0; // an atom; BODY[HEADER.FIELDS (FROM TO)] is one
      while (j < s.length && (depth || !/[\s()]/.test(s[j]))) { if (s[j] === '[') depth++; else if (s[j] === ']') depth--; j++; }
      out.push(s.slice(i, j)); i = j;
    }
    return out;
  };
  return list();
}

// Opens a connection, signs in and returns { list, examine, search, fetch, close }. Errors are GmailErrors that never hold the password.
export async function openGmail({ email, password, connect = connectGmail, timeoutMs = 30000 }) {
  const socket = connect();
  let buf = Buffer.alloc(0), total = 0, n = 0, waiting = null, dead = null;
  const fail = (e) => { dead ||= e; socket.destroy(); const w = waiting; waiting = null; w?.reject(dead); };
  const pump = () => {
    let at = 0;
    while (waiting) {
      const end = responseEnd(buf, at);
      if (end < 0) break;
      const line = buf.toString('latin1', at, end); at = end;
      if (waiting.tag === '*' || line.startsWith(`${waiting.tag} `)) { const w = waiting; waiting = null; w.resolve({ status: line.trim(), lines: w.lines }); }
      else waiting.lines.push(line);
    }
    if (at) buf = buf.subarray(at);
  };
  socket.on('data', (c) => { total += c.length; if (total > MAX_BYTES) return fail(new GmailError('Gmail sent more than expected')); buf = Buffer.concat([buf, c]); pump(); });
  socket.on('error', (e) => fail(new GmailError(`Gmail unreachable: ${e.code || e.message}`)));
  socket.on('close', () => fail(new GmailError('Gmail closed the connection')));
  socket.setTimeout(timeoutMs, () => fail(new GmailError('Gmail did not answer in time')));
  const wait = (tag) => new Promise((resolve, reject) => { if (dead) return reject(dead); waiting = { tag, resolve, reject, lines: [] }; pump(); });

  const command = async (text) => {
    if (!READ_ONLY.test(text) || /[\r\n]/.test(text)) throw new GmailError('only read commands are sent to Gmail');
    if (dead) throw dead;
    const tag = `a${++n}`, answer = wait(tag);
    socket.write(`${tag} ${text}\r\n`);
    const { status, lines } = await answer;
    const m = /^\S+ (OK|NO|BAD) ?(.*)$/i.exec(status);
    if (m?.[1].toUpperCase() !== 'OK') throw new GmailError(`Gmail: ${(m?.[2] || 'an answer I cannot read').split(password).join('[redacted]').slice(0, 200)}`);
    return lines.map((l) => parseResponse(l.slice(2)));
  };

  try {
    const hello = await wait('*');
    if (!/^\* OK\b/i.test(hello.status)) throw new GmailError('Gmail refused the connection; try again later');
    try { await command(`LOGIN ${quote(email)} ${quote(password)}`); } catch (e) {
      if (/AUTHENTICATIONFAILED|invalid credentials|application-specific|web ?browser|WEBALERT/i.test(e.message)) throw new GmailError('Gmail refused the sign-in: check the address, and that the password is an app password, not your normal one', { code: 'auth' });
      if (/not enabled for IMAP|IMAP access is disabled/i.test(e.message)) throw new GmailError('IMAP is switched off for this account; on a work or school account an administrator has to allow it', { code: 'auth' });
      throw e;
    }
  } catch (e) { socket.destroy(); throw e; }

  return {
    list: async () => (await command('LIST "" "*"')).filter((r) => r[0] === 'LIST').map((r) => ({ flags: r[1], name: r[3] })),
    examine: async (name) => command(`EXAMINE ${quote(name)}`),
    // Gmail's own search language, the one in the search box. Returns UIDs, oldest first.
    search: async (q) => (await command(`UID SEARCH X-GM-RAW ${quote(q)}`)).filter((r) => r[0] === 'SEARCH').flatMap((r) => r.slice(1).map(Number)).sort((a, b) => a - b),
    // One object per message, keyed by the item names Gmail sends back (upper case; a body part is under BODY).
    async fetch(uids, items) {
      const out = [];
      for (let i = 0; i < uids.length; i += 100) {
        for (const r of await command(`UID FETCH ${uids.slice(i, i + 100).join(',')} (${items})`)) {
          if (r[1] !== 'FETCH' || !Array.isArray(r[2])) continue;
          const o = {};
          for (let k = 0; k + 1 < r[2].length; k += 2) { const key = String(r[2][k]).toUpperCase(); o[key.startsWith('BODY[') ? 'BODY' : key] = r[2][k + 1]; }
          if (o.UID) out.push(o); // a line without one is news about some other message
        }
      }
      return out;
    },
    async close() { try { await command('LOGOUT'); } catch { /* closing anyway */ } socket.destroy(); },
  };
}
