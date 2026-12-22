import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { all, get } from '../src/db.js';
import { getSetting, setSetting } from '../src/settings.js';
import { openGmail, parseResponse } from '../src/gmail/imap.js';
import { decodeWords, messageText, parseAddress, parseHeaders } from '../src/gmail/mime.js';
import { GmailHub, GmailImap, imapDate, isAutomatic } from '../src/gmail/inbox.js';
import { integrations } from '../src/integrations.js';
import { makeApi } from '../src/api.js';
import { testApp } from './helpers.js';

const NOW = Date.parse('2026-12-21T10:30:00Z'), PW = 'abcdabcdabcdabcd', ME = 'chris@example.com';
const secrets = () => { const s = new Map(); return { available: true, store: s, get: async (k) => s.get(k) || '', set: async (k, v) => { s.set(k, v); }, del: async (k) => { s.delete(k); } }; };
const b64 = (s) => Buffer.from(s).toString('base64');
const mail = (uid, over = {}) => ({ uid, msgid: String(1278455344230334800n + BigInt(uid)), thrid: '1266894439832287888', date: '20-Dec-2026 09:00:00 +0000', head: 'From: Sam Reed <sam@example.com>\r\nSubject: Quote for Friday\r\n', body: 'Can you confirm?', ...over });

// A tiny IMAP server on a local socket. It answers in small pieces, so the client has to put literals back together.
async function fakeGmail(t, box) {
  const log = [];
  const server = net.createServer((s) => {
    s.on('error', () => {});
    const send = (text) => { const b = Buffer.from(text, 'latin1'); for (let i = 0; i < b.length; i += 700) s.write(b.subarray(i, i + 700)); };
    const lit = (x) => `{${Buffer.byteLength(x, 'latin1')}}\r\n${x}`;
    send('* OK Gimap ready\r\n');
    s.on('data', (d) => {
      const line = d.toString('latin1').trim(), tag = line.split(' ')[0], cmd = line.slice(tag.length + 1); log.push(cmd);
      const ok = (body = '') => send(`${body}${tag} OK done\r\n`);
      if (cmd.startsWith('LOGIN')) return cmd === `LOGIN "${ME}" "${PW}"` && !box.refuse ? ok('* CAPABILITY IMAP4rev1 X-GM-EXT-1\r\n') : send(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)\r\n`);
      if (cmd.startsWith('LIST')) return ok(`* LIST (\\HasNoChildren) "/" "INBOX"\r\n${box.hidden ? '' : '* LIST (\\All \\HasNoChildren) "/" "[Gmail]/Alle Nachrichten"\r\n'}`);
      if (cmd.startsWith('EXAMINE')) return ok('* 9 EXISTS\r\n');
      if (cmd.includes('in:inbox')) return ok(`* SEARCH ${box.inbox.map((m) => m.uid).join(' ')}\r\n`);
      if (cmd.includes('in:sent')) return ok(`* SEARCH ${(box.sent || []).map((m) => m.uid).join(' ')}\r\n`);
      if (cmd.startsWith('UID FETCH')) {
        const ids = cmd.split(' ')[2].split(',').map(Number), rows = [...box.inbox, ...(box.sent || [])].filter((m) => ids.includes(m.uid));
        return ok(rows.map((m) => (cmd.includes('BODY.PEEK[]') ? `* 1 FETCH (UID ${m.uid} BODY[]<0> ${lit(m.raw ?? `${m.head}\r\n${m.body}`)})\r\n`
          : `* 1 FETCH (X-GM-THRID ${m.thrid} X-GM-MSGID ${m.msgid} UID ${m.uid} INTERNALDATE "${m.date}"${cmd.includes('HEADER') ? ` BODY[HEADER.FIELDS (FROM SENDER SUBJECT)] ${lit(`${m.head}\r\n`)}` : ''})\r\n`)).join(''));
      }
      if (cmd === 'LOGOUT') { ok('* BYE\r\n'); s.end(); }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return { log, connect: () => net.connect(server.address().port, '127.0.0.1') };
}

async function setup(t, box) {
  const app = testApp(), { db, cfg } = app, sec = secrets(), g = await fakeGmail(t, box);
  let now = NOW; let claudeAsked = 0;
  const comms = {};
  const code = new GmailImap({ db, secrets: sec, connect: g.connect, now: () => now, log: () => {}, active: () => comms.gmail.enabled() && comms.gmail.mode() === 'code' });
  comms.gmail = new GmailHub({ db, code, claude: { summary: () => ({ user: '', items: [], fetched_at: null, last_error: '' }), poll: async () => { claudeAsked++; }, start() {}, stop() {} } });
  return { db, sec, code, comms, log: g.log, api: makeApi({ db, cfg, runner: app.runner, comms }), at: (ms) => { now = ms; }, asked: () => claudeAsked };
}
const put = (api, body) => api('PUT', '/api/secrets/gmail_password', {}, body);

test('connecting signs in first, stores the password only in the secrets, and lists what waits, with no question to Claude', async (t) => {
  const box = { inbox: [
    mail(1, { thrid: '10' }), mail(2, { thrid: '10', date: '20-Dec-2026 10:00:00 +0100', head: 'From: "Reed, Sam" <sam@example.com>\r\nSubject: =?utf-8?B?' + b64('Café ☕') + '?=\r\n' }), // same thread, same instant: one row
    mail(3, { thrid: '11' }), // answered below
    mail(4, { thrid: '12', head: 'From: News <hi@shop.example>\r\nList-Unsubscribe: <x>\r\nSubject: Sale\r\n' }),
    mail(5, { thrid: '13', head: 'From: no-reply@bank.example\r\nSubject: Statement\r\n' }),
    mail(6, { thrid: '1266894439832287888', date: '21-Dec-2026 08:00:00 +0000', body: 'Newest one\r\n\r\nOn Mon, Chris wrote:\r\n> old' }),
    mail(7, { thrid: '14', head: `From: Me <${ME}>\r\nSubject: note\r\n` })],
  sent: [mail(8, { thrid: '11', date: '20-Dec-2026 12:00:00 +0000' }), mail(9, { thrid: '10', date: '19-Dec-2026 12:00:00 +0000' })] };
  const { db, api, comms, sec, log, asked } = await setup(t, box);
  assert.deepEqual(await put(api, { email: ' Chris@Example.com ', password: 'abcd abcd abcd abcd' }), { ok: true, user: { name: ME } });
  assert.equal(sec.store.get('gmail_password'), PW);
  assert.ok(!JSON.stringify(all(db, 'SELECT * FROM settings')).includes(PW));
  await api('PATCH', '/api/settings', {}, { use_gmail: '1' });
  const s = await api('POST', '/api/comms/gmail/refresh', {}, {});
  assert.equal(s.last_error, '');
  assert.deepEqual(s.items.map((i) => [i.author_name, i.place, i.text]), [['Sam Reed', 'Quote for Friday', 'Newest one'], ['Reed, Sam', 'Café ☕', 'Can you confirm?']]);
  assert.equal(s.items[0].permalink, `https://mail.google.com/mail/?authuser=chris%40example.com#all/${1266894439832287888n.toString(16)}`);
  assert.deepEqual([s.source, s.configured, s.cost_usd, asked()], ['code', true, null, 0]);
  for (const c of log) assert.match(c, /^(LOGIN|LIST|EXAMINE|UID SEARCH|UID FETCH|LOGOUT)/);
  assert.ok(log.filter((c) => /BODY/.test(c)).every((c) => !/BODY\[/.test(c)), 'mail is only peeked at');
  assert.ok(log.includes('EXAMINE "[Gmail]/Alle Nachrichten"'), 'All Mail is found by its flag, whatever its name');

  // Done hides one for good; a reply in Gmail clears the other.
  await api('POST', `/api/comms/gmail/${s.items[0].item_id}/dismiss`, {}, {});
  box.sent.push(mail(10, { thrid: '10', date: '21-Dec-2026 09:00:00 +0000' }));
  assert.deepEqual((await comms.gmail.poll()).items, []);
});

test('a refused password is not stored; the sign-in that stops working later says so and pauses the timer', async (t) => {
  const box = { inbox: [mail(1)] };
  const { db, api, code, comms, sec } = await setup(t, box);
  for (const [body, re] of [[{ email: 'nope', password: PW }, /address/], [{ email: ME, password: '' }, /app password/], [{ email: ME, password: 'my normal password!' }, /16 characters/], [{ email: 'other@example.com', password: PW }, /refused the sign-in/]]) {
    await assert.rejects(put(api, body), (e) => e.status === 400 && re.test(e.message));
  }
  assert.deepEqual([sec.store.size, getSetting(db, 'gmail_email')], [0, '']);
  setSetting(db, 'use_gmail', '1');
  assert.deepEqual([(await comms.gmail.poll()).configured, comms.gmail.summary().last_error], [false, '']);
  await put(api, { email: ME, password: PW });
  assert.equal((await comms.gmail.poll()).items.length, 1);
  box.refuse = true;
  const s = await comms.gmail.poll();
  assert.match(s.last_error, /refused the sign-in/);
  assert.ok(!s.last_error.includes(PW));
  assert.deepEqual([s.items.length, code.refusedAt], [1, NOW]);
});

test('an unreachable server, and a hidden All Mail folder, are errors that say what to do', async (t) => {
  const { db, comms, api, code } = await setup(t, { inbox: [mail(1)], hidden: true });
  await put(api, { email: ME, password: PW }); setSetting(db, 'use_gmail', '1');
  assert.match((await comms.gmail.poll()).last_error, /Show in IMAP/);
  code.connect = () => net.connect(1, '127.0.0.1');
  assert.match((await comms.gmail.poll()).last_error, /Gmail unreachable: ECONNREFUSED/);
  const silent = net.createServer((s) => s.on('error', () => {})); await new Promise((r) => silent.listen(0, '127.0.0.1', r)); t.after(() => silent.close());
  await assert.rejects(openGmail({ email: ME, password: PW, timeoutMs: 50, connect: () => net.connect(silent.address().port, '127.0.0.1') }), /in time/);
});

test('only the chosen source checks, and disconnecting removes the password, the address and the mail', async (t) => {
  const { db, api, comms, sec, log, asked } = await setup(t, { inbox: [mail(1)] });
  await put(api, { email: ME, password: PW });
  await api('PATCH', '/api/settings', {}, { use_gmail: '1', gmail_source: 'claude' });
  const n = log.length;
  await comms.gmail.poll(); await comms.gmail.code.poll();
  assert.deepEqual([asked(), log.length], [1, n]);
  await api('PATCH', '/api/settings', {}, { gmail_source: 'code', gmail_email: 'x@y.z' });
  assert.equal(getSetting(db, 'gmail_email'), ME);
  assert.equal((await comms.gmail.poll()).items.length, 1);
  await api('DELETE', '/api/secrets/gmail_password', {}, {});
  assert.deepEqual([sec.store.size, getSetting(db, 'gmail_email'), get(db, 'SELECT COUNT(*) n FROM comms_inbox').n, comms.gmail.summary().configured], [0, '', 0, false]);
  for (const bad of [{ gmail_source: 'x' }, { gmail_poll_min: '0' }]) await assert.rejects(api('PATCH', '/api/settings', {}, bad), (e) => e.status === 400);
});

test('the client sends read commands only, and reads nested answers with quotes and literals', async (t) => {
  const g = await fakeGmail(t, { inbox: [] });
  const c = await openGmail({ email: ME, password: PW, connect: g.connect });
  await assert.rejects(c.examine('x\r\na9 DELETE y'), /plain characters/);
  await c.close();
  assert.deepEqual(parseResponse('1 FETCH (UID 7 X-GM-LABELS (\\Inbox "a \\"b\\" (c") BODY[HEADER.FIELDS (FROM)] {5}\r\na)\r\nb FLAGS ())\r\n'),
    ['1', 'FETCH', ['UID', '7', 'X-GM-LABELS', ['\\Inbox', 'a "b" (c'], 'BODY[HEADER.FIELDS (FROM)]', 'a)\r\nb', 'FLAGS', []]]);
  assert.equal(imapDate(' 1-Dec-2026 09:00:00 -0530'), Date.parse('2026-12-01T14:30:00Z'));
  assert.ok(Number.isNaN(imapDate('yesterday')));
});

test('mail text: parts, encodings, HTML only, quoted answers, and split characters in a header', () => {
  const cafe = Buffer.from('Café');
  assert.equal(decodeWords(`=?utf-8?B?${cafe.subarray(0, 4).toString('base64')}?= =?utf-8?B?${cafe.subarray(4).toString('base64')}?= plain =?iso-8859-1?Q?=E9_x?=`), 'Café plain é x');
  assert.deepEqual(parseAddress('"Reed, Sam" <Sam@Example.com>'), { email: 'sam@example.com', name: 'Reed, Sam' });
  assert.deepEqual(parseAddress('sam@example.com (Sam)').email, 'sam@example.com');
  const multi = `Content-Type: multipart/mixed; boundary="b1"\r\n\r\n--b1\r\nContent-Type: multipart/alternative;\r\n boundary=b2\r\n\r\n--b2\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nHello =E2=98=\r\n=95\r\n--b2\r\nContent-Type: text/html\r\n\r\n<b>no</b>\r\n--b2--\r\n--b1\r\nContent-Type: text/plain\r\nContent-Disposition: attachment\r\n\r\nfile\r\n--b1--`;
  assert.equal(messageText(multi), 'Hello ☕');
  assert.equal(messageText('Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64('<style>p{}</style><p>Hi &amp; bye&#39;s</p><div class="gmail_quote">old</div>')), "Hi & bye's");
  assert.equal(messageText('\r\nplain'), 'plain');
  assert.equal(messageText('Content-Type: image/png\r\n\r\nxx'), '');
  const auto = (h) => isAutomatic(parseHeaders(h));
  assert.deepEqual([auto('From: a@b.co\r\nAuto-Submitted: auto-generated'), auto('From: a@b.co\r\nAuto-Submitted: no'), auto('From: a@b.co\r\nSender: Google Calendar <calendar-notification@google.com>'), auto('From: noreply@b.co'), auto('From: norah@b.co')], [true, false, true, true, false]);
});

test('the integrations list says how each tool stands', async (t) => {
  const { db, api, comms } = await setup(t, { inbox: [] });
  const src = (o, name, secret) => ({ summary: () => ({ user: null, items: [], fetched_at: null, last_error: '', last_sync: null, ...o }), secretsInfo: () => ({ [name]: { set: false, user: null, checked_at: null, ...secret } }) });
  const jira = src({ last_error: 'Jira 401' }, 'jira_token', { set: true, user: { displayName: 'Chris' } }), monday = src({}, 'monday_token', { set: true, user: { name: 'Chris' } });
  setSetting(db, 'jira_email', ME); setSetting(db, 'use_monday', '1');
  const of = () => Object.fromEntries(integrations({ db, inbox: src({}, 'slack_token'), comms, jira, monday }).map((r) => [r.id, [r.state, r.via, r.detail]]));
  assert.deepEqual(of(), { slack: ['unchecked', 'claude', ''], gmail: ['off', 'code', ''], jira: ['error', 'code', 'Jira 401'], monday: ['needs_setup', 'code', 'Pick at least one board'] });
  setSetting(db, 'slack_source', 'token'); setSetting(db, 'use_gmail', '1'); setSetting(db, 'monday_boards', '[{"id":"1","name":"a"}]');
  assert.deepEqual([of().slack, of().gmail, of().monday], [['needs_setup', 'code', 'Add a Slack token'], ['needs_setup', 'code', 'Add an app password'], ['connected', 'code', '']]);
  await put(api, { email: ME, password: PW });
  const row = (await api('GET', '/api/integrations', {}, {})).find((r) => r.id === 'gmail');
  assert.deepEqual([row.state, row.has_login, row.account], ['connected', true, ME]);
});
