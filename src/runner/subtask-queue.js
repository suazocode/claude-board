// Run all for a parent's subtasks, with a limit on how many go at once. The queue is in memory: after a restart the queued subtasks are
// simply still in Backlog. It starts the next one when a root run ends (the runner emits 'end' after the run has left `active`).
import { all, get, run, addEvent } from '../db.js';
import { getSetting } from '../settings.js';
import { RunRefused } from './runner.js';

export class SubtaskQueue {
  constructor({ db, runner }) {
    this.db = db; this.runner = runner; this.queue = []; this.pumping = false; this.again = false; this.closed = false;
    runner.on('event', (ev) => { if (ev.kind === 'end') { try { this.pump(); } catch (e) { console.error('subtask queue failed', e); } } });
  }

  // On shutdown (and at the end of a test): empty the queue and start nothing more, so the runs that runner.stopAll ends do not make room for new ones.
  close() { this.closed = true; this.queue = []; }
  limit() { const n = Number.parseInt(getSetting(this.db, 'parallel_runs'), 10); return Math.min(Math.max(Number.isNaN(n) ? 3 : n, 1), 8); }
  ids() { return [...this.queue]; }
  isQueued(id) { return this.queue.includes(id); }
  // Root runs now going on subtask tickets, of any parent. Runs on ordinary tickets do not use a slot.
  running() { return this.runner.activeRoots().filter((r) => get(this.db, 'SELECT parent_id FROM tickets WHERE id = ?', r.ticket_id)?.parent_id != null).length; }
  free() { return this.limit() - this.running(); }

  // Backlog subtasks of the parent that have an agent, no active run and no place in the queue.
  eligible(parentId) {
    return all(this.db, "SELECT id FROM tickets WHERE parent_id = ? AND status = 'backlog' AND agent_id IS NOT NULL ORDER BY id", parentId)
      .map((r) => r.id).filter((id) => !this.runner.runsOnTicket(id).length && !this.isQueued(id));
  }

  // Starts what fits and queues the rest. Answers which started, which wait, and which could not start (with the reason).
  runAll(parentId) {
    const ids = this.eligible(parentId);
    this.queue.push(...ids);
    const out = this.pump();
    return { started: out.started.filter((id) => ids.includes(id)), queued: ids.filter((id) => this.isQueued(id)), failed: out.failed.filter((f) => ids.includes(f.id)) };
  }

  // Empties the queue for this parent, then stops every running subtask of it (however it was started).
  stopAll(parentId) {
    const kids = all(this.db, 'SELECT id FROM tickets WHERE parent_id = ?', parentId).map((r) => r.id);
    const dequeued = this.queue.filter((id) => kids.includes(id)).length;
    this.queue = this.queue.filter((id) => !kids.includes(id));
    let stopped = 0;
    for (const id of kids) { const rid = this.runner.activeRunId(id); if (rid != null && this.runner.stop(rid)) stopped++; }
    return { stopped, dequeued };
  }

  // Starts queued subtasks while there is a free slot. A start can end a run at once (it fails to spawn), which emits 'end' and calls
  // pump again from inside; that call only asks the loop below to go round once more.
  pump() {
    const out = { started: [], failed: [] };
    if (this.closed) return out;
    if (this.pumping) { this.again = true; return out; }
    this.pumping = true;
    try {
      do {
        this.again = false;
        while (this.queue.length && this.free() > 0) {
          const id = this.queue.shift();
          const r = this.#startOne(id);
          if (r === true) out.started.push(id); else if (r) out.failed.push({ id, error: r });
        }
      } while (this.again);
    } finally { this.pumping = false; }
    return out;
  }

  // true: started. A string: why it could not. null: skipped, because the ticket changed since it was queued.
  #startOne(id) {
    const db = this.db;
    const t = get(db, 'SELECT id, status, agent_id, parent_id FROM tickets WHERE id = ?', id);
    if (!t || t.parent_id == null || t.status !== 'backlog' || t.agent_id == null || this.runner.runsOnTicket(id).length) return null;
    try { this.runner.start({ ticketId: id }); }
    catch (e) {
      const why = e instanceof RunRefused ? e.message : `could not start claude: ${e.message}`;
      run(db, "INSERT INTO comments (ticket_id, author, body) VALUES (?, 'system', ?)", id, `Run all could not start this subtask: ${why}`);
      addEvent(db, id, 'subtasks', `could not start from Run all: ${why}`);
      return why;
    }
    run(db, "UPDATE tickets SET status = 'in_progress', updated_at = datetime('now') WHERE id = ?", id);
    addEvent(db, id, 'status', 'backlog -> in_progress (Run all)');
    return true;
  }
}
