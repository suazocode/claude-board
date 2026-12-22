// Gmail on the Home page. Code reads it by default, over IMAP with a Google app password: no model call, so it costs no tokens and can check
// every few minutes. Claude's Gmail connection stays as the other choice (gmail_source), and only the chosen one ever checks.
import { run, sqlNow } from '../db.js';
import { getSetting, setSetting } from '../settings.js';
import { TOOLS, dismissItem, saveItems, waitingItems } from '../comms/inbox.js';
import { GmailError, connectGmail, openGmail } from './imap.js';
import { decodeWords, messageText, parseAddress, parseHeaders } from './mime.js';

const ACCOUNT = 'gmail_password';
const MAX_ITEMS = 30, MAX_LOOK = 400, MAX_SENT = 1000, BODY_BYTES = 20000;
const HEADERS = 'FROM SENDER SUBJECT AUTO-SUBMITTED PRECEDENCE LIST-ID LIST-UNSUBSCRIBE';
const ROBOT = /^(no-?_?\.?reply|do-?_?\.?not-?_?\.?reply|notifications?|alerts?|mailer-daemon|postmaster|bounces?|calendar-notification)([-+._]|@)/i;

// Fixed rules stand in for judgement: mail that a list or a program sent does not wait for an answer.
export function isAutomatic(h) {
  const from = parseAddress(h.get('from')).email, sender = parseAddress(h.get('sender')).email;
  return h.has('list-id') || h.has('list-unsubscribe') || ROBOT.test(from) || ROBOT.test(sender)
    || /^(bulk|list|junk)$/i.test(h.get('precedence') || '') || !/^(no)?$/i.test((h.get('auto-submitted') || '').split(';')[0].trim());
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
// IMAP's own form: "20-Dec-2026 09:00:00 +0000"
export function imapDate(s) {
  const m = /^\s?(\d{1,2})-(\w{3})-(\d{4}) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)$/.exec(String(s ?? ''));
  const month = m ? MONTHS.indexOf(m[2]) + 1 : 0;
  return month ? Date.parse(`${m[3]}-${String(month).padStart(2, '0')}-${m[1].padStart(2, '0')}T${m[4]}${m[5]}:${m[6]}`) : NaN;
}
const hex = (id) => (/^\d{1,20}$/.test(String(id)) ? BigInt(id).toString(16) : ''); // IMAP gives decimal ids; Gmail's links use the same number in hex

// What waits for a reply: the newest message from a person in each inbox conversation, unless I wrote in that conversation after it.
export async function readWaiting(box, { me, days }) {
  const allMail = (await box.list()).find((f) => Array.isArray(f.flags) && f.flags.some((x) => /^\\All$/i.test(x)));
  if (!allMail) throw new GmailError('Gmail is hiding the All Mail folder: in Gmail, open Settings > Labels and tick "Show in IMAP" for All Mail');
  await box.examine(allMail.name);
  const found = await box.search(`in:inbox newer_than:${days}d -from:me -category:promotions -category:social -category:updates -category:forums`);
  if (!found.length) return { me, items: [], skipped: 0, truncated: false };
  const mail = await box.fetch(found.slice(-MAX_LOOK), `UID X-GM-MSGID X-GM-THRID INTERNALDATE BODY.PEEK[HEADER.FIELDS (${HEADERS})]`);
  const sent = await box.fetch((await box.search(`in:sent newer_than:${days + 1}d`)).slice(-MAX_SENT), 'UID X-GM-THRID INTERNALDATE');
  const answered = new Map();
  for (const m of sent) { const at = imapDate(m.INTERNALDATE); if (!(answered.get(m['X-GM-THRID']) > at)) answered.set(m['X-GM-THRID'], at); }

  const threads = new Map(); let skipped = 0;
  for (const m of mail) {
    const h = parseHeaders(m.BODY || ''), from = parseAddress(h.get('from')), at = imapDate(m.INTERNALDATE), thread = m['X-GM-THRID'];
    if (Number.isNaN(at) || !from.email || !TOOLS.gmail.id.test(hex(m['X-GM-MSGID']))) { skipped++; continue; }
    if (from.email === me || isAutomatic(h)) continue;
    if (!(threads.get(thread)?.at > at)) threads.set(thread, { uid: m.UID, id: hex(m['X-GM-MSGID']), thread: hex(thread), at, from, subject: decodeWords(h.get('subject')) });
  }
  const waiting = [...threads].filter(([t, m]) => !(answered.get(t) >= m.at)).map(([, m]) => m).sort((a, b) => b.at - a.at);
  const shown = waiting.slice(0, MAX_ITEMS);
  const text = new Map((shown.length ? await box.fetch(shown.map((m) => m.uid), `UID BODY.PEEK[]<0.${BODY_BYTES}>`) : []).map((m) => [m.UID, messageText(m.BODY || '')]));
  return { me, skipped, truncated: waiting.length > shown.length || found.length > MAX_LOOK,
    items: shown.map((m) => ({ item_id: m.id, place: (m.subject || '(no subject)').slice(0, 200), author_name: (m.from.name || m.from.email).slice(0, 120), text: (text.get(m.uid) || '').slice(0, 600),
      permalink: TOOLS.gmail.url({ thread_id: m.thread }, me), posted_at: sqlNow(m.at) })) };
}

export class GmailImap {
  constructor({ db, secrets, connect = connectGmail, now = () => Date.now(), minuteMs = 60000, timeoutMs, active = () => true, log = (...a) => console.error(...a) }) {
    this.db = db; this.secrets = secrets; this.connect = connect; this.now = now; this.minuteMs = minuteMs; this.timeoutMs = timeoutMs; this.active = active; this.log = log;
    this.hasPassword = false; this.checkedAt = null; this.fetchedAt = null; this.lastError = ''; this.refusedAt = 0;
    this.timer = null; this.polling = null; this.started = false; this.gen = 0; this.queue = Promise.resolve();
  }

  // Polls and password changes take turns, so a poll on the old account never writes after the switch.
  #turn(fn) { const p = this.queue.then(fn); this.queue = p.catch(() => {}); return p; }
  email() { return getSetting(this.db, 'gmail_email'); }
  configured() { return this.hasPassword && !!this.email(); }
  summary() {
    return { configured: this.configured(), user: this.email(), fetched_at: this.fetchedAt, last_error: this.lastError, cost_usd: null, items: this.configured() ? waitingItems(this.db, 'gmail') : [] };
  }
  secretsInfo() { return { gmail_password: { set: this.hasPassword, user: this.configured() ? { name: this.email() } : null, checked_at: this.checkedAt } }; }
  #forgetMail() { run(this.db, "DELETE FROM comms_inbox WHERE tool = 'gmail'"); this.fetchedAt = null; }

  // Signs in once before anything is stored.
  async setPassword({ email, password } = {}) {
    const me = String(email ?? '').trim().toLowerCase(), pw = String(password ?? '').replace(/\s/g, ''); // Google shows it in groups of four
    if (!/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(me)) throw new GmailError('enter your Gmail address');
    if (!pw) throw new GmailError('enter the app password');
    if (!/^[a-z0-9]{16}$/i.test(pw)) throw new GmailError('that is not an app password: Google makes them 16 characters long. Your normal Google password does not work here');
    if (this.secrets.available === false) throw new GmailError('the Keychain is not available on this platform, so the app password cannot be stored');
    const box = await openGmail({ email: me, password: pw, connect: this.connect, timeoutMs: this.timeoutMs });
    await box.close();
    return this.#turn(async () => {
      try { await this.secrets.set(ACCOUNT, pw); } catch (e) { throw new Error(`could not store the app password in ${this.secrets.place || 'the Keychain'}: ${String(e.message).split(pw).join('[redacted]')}`); }
      if (this.email() !== me) this.#forgetMail();
      setSetting(this.db, 'gmail_email', me);
      this.hasPassword = true; this.checkedAt = sqlNow(this.now()); this.lastError = ''; this.refusedAt = 0;
      return { ok: true, user: { name: me } };
    });
  }
  clearPassword() {
    return this.#turn(async () => {
      await this.secrets.del(ACCOUNT);
      this.#forgetMail(); setSetting(this.db, 'gmail_email', '');
      this.hasPassword = false; this.checkedAt = null; this.lastError = ''; this.refusedAt = 0;
    });
  }

  start() {
    this.stop();
    this.started = true;
    const gen = ++this.gen;
    const tick = async () => {
      // After a refused sign-in the timer waits an hour: Google may lock an account that keeps failing. Refresh still tries at once.
      if (!this.refusedAt || this.now() - this.refusedAt >= 60 * this.minuteMs) await this.poll();
      if (!this.started || gen !== this.gen) return;
      this.timer = setTimeout(tick, Math.min(Math.max(Number(getSetting(this.db, 'gmail_poll_min')) || 5, 1), 60) * this.minuteMs);
      this.timer.unref?.();
    };
    tick();
  }
  stop() { this.started = false; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  // One pass; never rejects, and a failed one keeps the rows it had. Overlapping calls share one run.
  poll() {
    if (!this.polling) {
      this.polling = this.#turn(() => this.#poll()).catch((e) => {
        this.lastError = e.message;
        if (e.code === 'auth') this.refusedAt = this.now();
        if (!(e instanceof GmailError)) this.log('gmail check failed', e);
      }).then(() => this.summary()).finally(() => { this.polling = null; });
    }
    return this.polling;
  }

  async #poll() {
    const password = await this.secrets.get(ACCOUNT); // read even when switched off, so Settings can say that one is saved
    this.hasPassword = !!password;
    if (!this.configured() || !this.active()) { this.lastError = ''; return; }
    const days = Number(getSetting(this.db, 'comms_days')) || 7, me = this.email();
    const box = await openGmail({ email: me, password, connect: this.connect, timeoutMs: this.timeoutMs });
    let r;
    try { r = await readWaiting(box, { me, days }); } finally { await box.close(); }
    this.fetchedAt = this.checkedAt = saveItems(this.db, 'gmail', r, { now: this.now(), days });
    this.refusedAt = 0;
    this.lastError = r.skipped ? `${r.skipped} email${r.skipped === 1 ? '' : 's'} skipped: Gmail sent something I could not read` : '';
  }
}

// Chooses who reads Gmail. Both write comms_inbox with the same ids, so Done survives a change of source.
export class GmailHub {
  constructor({ db, code, claude }) { this.db = db; this.code = code; this.claude = claude; this.spec = TOOLS.gmail; }

  enabled() { return getSetting(this.db, 'use_gmail') === '1'; }
  mode() { return getSetting(this.db, 'gmail_source') === 'claude' ? 'claude' : 'code'; }
  summary() { return { tool: 'gmail', label: this.spec.label, configured: true, ...this[this.mode()].summary(), source: this.mode() }; }
  async poll() { await this[this.mode()].poll(); return this.summary(); }
  dismiss(id) { return dismissItem(this.db, 'gmail', id, sqlNow()); }
  secretsInfo() { return this.code.secretsInfo(); }
  setPassword(b) { return this.code.setPassword(b); }
  clearPassword() { return this.code.clearPassword(); }
  start() { this.code.start(); this.claude.start(); }
  stop() { this.code.stop(); this.claude.stop(); }
}
