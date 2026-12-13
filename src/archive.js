// src/archive.js
import { get, run, addEvent, sqlNow } from './db.js';

// Archiving is a flag on a Done ticket (tickets.archived_at). The ticket keeps its runs, comments, links and events;
// the board and Home just stop showing it. A refusal carries the HTTP status the route should answer with.
export const MAX_BULK = 500;

export class ArchiveRefused extends Error { constructor(message, status) { super(message); this.status = status; } }

// Why this ticket cannot be archived right now, or null when it can. `runner` is anything with runsOnTicket(id).
export function archiveBlock(db, runner, t) {
  if (t.status !== 'done') return { status: 400, message: 'only tickets in Done can be archived' };
  if (runner.runsOnTicket(t.id).length) return { status: 409, message: 'a run is still active' };
  if (get(db, "SELECT 1 FROM watches WHERE ticket_id = ? AND state = 'waiting'", t.id)) return { status: 409, message: 'a watch is waiting' };
  return null;
}

// Returns true when the ticket was archived now, false when it already was. updated_at is left alone, so the 7-day
// Done count and the 14-day rule keep meaning what they did.
export function archiveTicket(db, runner, id) {
  const t = get(db, 'SELECT id, status, archived_at FROM tickets WHERE id = ?', id);
  if (!t) throw new ArchiveRefused('ticket not found', 404);
  if (t.archived_at) return false;
  const block = archiveBlock(db, runner, t);
  if (block) throw new ArchiveRefused(block.message, block.status);
  run(db, 'UPDATE tickets SET archived_at = ? WHERE id = ?', sqlNow(), id);
  addEvent(db, id, 'archived', 'archived from Done');
  return true;
}

// Returns true when the ticket was brought back now, false when it was not archived. updated_at moves to now: an old
// ticket would otherwise fall straight under the 14-day rule and vanish from the board the moment it came back.
export function unarchiveTicket(db, id) {
  const t = get(db, 'SELECT id, archived_at FROM tickets WHERE id = ?', id);
  if (!t) throw new ArchiveRefused('ticket not found', 404);
  if (!t.archived_at) return false;
  run(db, "UPDATE tickets SET archived_at = '', updated_at = datetime('now') WHERE id = ?", id);
  addEvent(db, id, 'unarchived', 'brought back to Done');
  return true;
}

// Archives what it can and counts the rest as skipped (a run is active, a watch is waiting, not Done, gone, or already
// archived). One transaction, so a crash never leaves a half-archived batch.
export function archiveMany(db, runner, ids) {
  let archived = 0, skipped = 0;
  db.exec('BEGIN');
  try {
    for (const id of ids) {
      try { if (archiveTicket(db, runner, id)) archived++; else skipped++; }
      catch (e) { if (!(e instanceof ArchiveRefused)) throw e; skipped++; }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { archived, skipped };
}

// For the code that moves a ticket's status away from Done (a sync). It writes no event of its own: the status event says what happened.
export function clearArchive(db, id) {
  run(db, "UPDATE tickets SET archived_at = '' WHERE id = ?", id);
}
