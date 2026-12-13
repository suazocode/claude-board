// Keeps the state of pull request links fresh. Same shape as WatchMonitor: a timer, a busy flag, one gh call at a time.
// A merged or closed PR is final and never polled again; refreshTicket and the Refresh button still read it on demand.
import { all, get, run, sqlNow } from '../db.js';
import { getSetting } from '../settings.js';
import { fetchPr } from './gh.js';

export const MAX_PER_PASS = 30;
export const MAX_PER_TICKET = 10;
const FIRST_TICK_MS = 15000;

const parse = (row) => {
  if (!row) return null;
  let detail = {};
  try { detail = JSON.parse(row.detail || '{}') || {}; } catch { /* keep {} */ }
  return { ...row, detail };
};

export class LinkMonitor {
  constructor({ db, fetch = fetchPr, now = Date.now, tickMs = 60000 }) {
    this.db = db; this.fetch = fetch; this.now = now; this.tickMs = tickMs;
    this.timer = null; this.first = null; this.busy = false;
    this.queue = Promise.resolve(); // serial: one gh call at a time across ticks and manual refreshes
    this.pending = new Map();       // link id -> the read queued or running for it
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { this.tick().catch((e) => console.error('link tick failed', e)); }, this.tickMs);
    this.timer.unref?.();
    this.first = setTimeout(() => { this.tick().catch((e) => console.error('link tick failed', e)); }, FIRST_TICK_MS);
    this.first.unref?.();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = null; this.first = null;
  }

  // Open, draft or never-read PR links on tickets that are not Done, not read within links_pr_poll_min, oldest first.
  due() {
    const minutes = Number(getSetting(this.db, 'links_pr_poll_min'));
    if (!Number.isFinite(minutes) || minutes <= 0) return [];
    const cutoff = sqlNow(this.now() - minutes * 60000);
    return all(this.db, `SELECT l.* FROM links l JOIN tickets t ON t.id = l.ticket_id
      WHERE l.kind = 'pr' AND l.state IN ('', 'open', 'draft') AND t.status <> 'done' AND (l.checked_at = '' OR l.checked_at <= ?)
      ORDER BY l.checked_at ASC, l.id ASC LIMIT ?`, cutoff, MAX_PER_PASS).map(parse);
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try { for (const link of this.due()) await this.refresh(link.id); }
    finally { this.busy = false; }
  }

  // Reads one PR link now. Returns the updated link, or null when there is no such link. A failed read keeps the old state,
  // records the error in detail.error and stamps checked_at so a broken link is not retried in a loop.
  // Every read goes through one serial queue (a tick, a Refresh button and Refresh PRs never overlap), and a read already
  // queued or running for the same link is shared rather than repeated.
  refresh(linkId) {
    const key = Number(linkId);
    const existing = this.pending.get(key);
    if (existing) return existing;
    const job = this.queue.then(() => this.read(key));
    this.queue = job.catch(() => {});
    this.pending.set(key, job);
    const done = () => { if (this.pending.get(key) === job) this.pending.delete(key); };
    job.then(done, done);
    return job;
  }

  async read(linkId) {
    const link = parse(get(this.db, 'SELECT * FROM links WHERE id = ?', linkId));
    if (!link) return null;
    const r = await this.fetch(link.ref);
    const checkedAt = sqlNow(this.now());
    if (r.ok) run(this.db, 'UPDATE links SET state = ?, label = ?, detail = ?, checked_at = ? WHERE id = ?', r.state, r.label || link.label, JSON.stringify({ review: r.review, checks: r.checks }), checkedAt, link.id);
    else run(this.db, 'UPDATE links SET detail = ?, checked_at = ? WHERE id = ?', JSON.stringify({ ...link.detail, error: r.error }), checkedAt, link.id);
    return parse(get(this.db, 'SELECT * FROM links WHERE id = ?', link.id));
  }

  // The ticket's PR links, whatever their age or state (a merged one may have been reopened), one at a time: at most
  // MAX_PER_TICKET per call, the least recently read first. Returns all the ticket's links.
  async refreshTicket(ticketId) {
    for (const l of all(this.db, "SELECT id FROM links WHERE ticket_id = ? AND kind = 'pr' ORDER BY checked_at ASC, id ASC LIMIT ?", ticketId, MAX_PER_TICKET)) await this.refresh(l.id);
    return all(this.db, 'SELECT * FROM links WHERE ticket_id = ? ORDER BY id', ticketId).map(parse);
  }
}
