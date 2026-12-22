// Just enough of the mail format to show who wrote, the subject and the first lines. Input is latin1: one character per byte.

const bytes = (s) => Buffer.from(s, 'latin1');
function decode(buf, charset = 'utf-8') {
  try { return new TextDecoder(charset.toLowerCase()).decode(buf); } catch { return new TextDecoder('utf-8').decode(buf); }
}
const unquote = (s) => s.replace(/=([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

// "Header: value" lines to a Map, names in lower case, folded lines joined; the first of a repeated header wins.
export function parseHeaders(text) {
  const out = new Map();
  for (const line of text.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const at = line.indexOf(':');
    if (at > 0 && !out.has(line.slice(0, at).trim().toLowerCase())) out.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
  }
  return out;
}

// =?utf-8?B?...?= words. Neighbours in one charset are joined before decoding: a character may be split between them.
export function decodeWords(s = '') {
  const plain = (t) => (/[\x80-\xff]/.test(t) ? decode(bytes(t)) : t);
  let out = '', last = 0, run = null;
  const flush = () => { if (run) out += decode(Buffer.concat(run.parts), run.charset); run = null; };
  for (const m of s.matchAll(/=\?([^?\s]+)\?([bq])\?([^?]*)\?=/gi)) {
    const between = s.slice(last, m.index), charset = m[1].split('*')[0].toLowerCase();
    if (!run || between.trim() || run.charset !== charset) { flush(); if (between.trim() || !last) out += plain(between); run = { charset, parts: [] }; }
    run.parts.push(/b/i.test(m[2]) ? Buffer.from(m[3], 'base64') : bytes(unquote(m[3].replace(/_/g, ' '))));
    last = m.index + m[0].length;
  }
  flush();
  return out + plain(s.slice(last));
}

export function parseAddress(s = '') {
  const angle = /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(s.trim());
  const email = (angle ? angle[1] : /[^\s<>()",;]+@[^\s<>()",;]+/.exec(s)?.[0] || '').toLowerCase();
  const name = angle ? decodeWords(s.trim().slice(0, angle.index).trim().replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1')) : '';
  return { email, name: name.trim() };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };
const codePoint = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
function htmlText(html) {
  return html.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<(style|script|head)\b[\s\S]*?(<\/\1\s*>|$)/gi, '')
    .replace(/<(blockquote|div[^<>]*class="?[^"<>]*gmail_quote)[\s\S]*$/i, '') // the mail being answered
    .replace(/\s+/g, ' ').replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)\b[^<>]*>/gi, '\n').replace(/<[^<>]*(>|$)/g, '')
    .replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w{2,8});/gi, (all, e) => (e[0] !== '#' ? ENTITIES[e.toLowerCase()] ?? all : codePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1)))));
}
// Without the mail that is being answered.
function ownText(text) {
  const cut = text.search(/^(On .{1,200}(\r?\n.{0,200})?wrote:|-{2,} ?Original Message ?-{2,}|_{20,}|From: .+\r?\n(Sent|Date): )/im);
  const own = (cut > 0 ? text.slice(0, cut) : text).split(/\r?\n/).filter((l) => !l.startsWith('>')).join('\n').trim();
  return (own || text).replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const param = (v, name) => { const m = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(v); return m ? m[1] ?? m[2] : ''; };

// The first text of one type in a message or part, or null. Works on a message that was cut off.
function findText(raw, want, depth = 0) {
  const gap = /^\r?\n|\r?\n\r?\n/.exec(raw); // a part may start with its blank line: no headers at all
  const head = parseHeaders(raw.slice(0, gap ? gap.index : raw.length));
  const body = gap ? raw.slice(gap.index + gap[0].length) : '';
  const type = head.get('content-type') || 'text/plain';
  if (/^multipart\//i.test(type)) {
    const boundary = param(type, 'boundary');
    if (!boundary || depth > 5) return null;
    for (const part of `\r\n${body}`.split(`\n--${boundary}`).slice(1)) {
      if (part.startsWith('--')) break;
      const found = findText(part.replace(/^[ \t]*\r?\n/, ''), want, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!type.toLowerCase().startsWith(want) || /^attachment/i.test(head.get('content-disposition') || '')) return null;
  const how = (head.get('content-transfer-encoding') || '').toLowerCase();
  const data = how === 'base64' ? Buffer.from(body, 'base64') : how === 'quoted-printable' ? bytes(unquote(body.replace(/=[ \t]*\r?\n/g, ''))) : bytes(body);
  return decode(data, param(type, 'charset') || 'utf-8').trim() || null;
}

export function messageText(raw) {
  const plain = findText(raw, 'text/plain');
  return ownText(plain ?? htmlText(findText(raw, 'text/html') || ''));
}
