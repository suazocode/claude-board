import { all } from './db.js';

// Tickets where the agent has stopped and the next move is Chris's, for the board's colour hue. Three ways in:
//  - the ticket's latest root run finished (status done) and Chris has not commented since it ended;
//  - an agent's Fable request is pending;
//  - an agent's subtask proposal is pending.
// Never while a run is going on the ticket, and never on a Done ticket. A failed or stopped run is not included: those are
// not "finished and waiting for you", they are something that went wrong.
export function awaitingInput(db) {
  const rows = all(db, `
    SELECT t.id FROM tickets t
    WHERE t.status <> 'done'
      AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.ticket_id = t.id AND r.status = 'running')
      AND (
        EXISTS (SELECT 1 FROM runs r WHERE r.id = (SELECT MAX(id) FROM runs WHERE ticket_id = t.id AND depth = 0) AND r.status = 'done'
                  AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.ticket_id = t.id AND c.author = 'you' AND c.created_at > COALESCE(r.ended_at, '')))
        OR EXISTS (SELECT 1 FROM model_requests m WHERE m.ticket_id = t.id AND m.status = 'pending')
        OR EXISTS (SELECT 1 FROM subtask_proposals p WHERE p.ticket_id = t.id AND p.status = 'pending')
      )`);
  return new Set(rows.map((r) => r.id));
}

// Tickets whose latest root run failed and Chris has not replied since, for the red hue. A run he stopped himself is not a failure.
// Not while a run is going (a retry has begun), not for a delegated child (its manager handles it), not on a Done ticket.
export function failedRuns(db) {
  const rows = all(db, `
    SELECT t.id FROM tickets t
    WHERE t.status <> 'done'
      AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.ticket_id = t.id AND r.status = 'running')
      AND EXISTS (SELECT 1 FROM runs r WHERE r.id = (SELECT MAX(id) FROM runs WHERE ticket_id = t.id AND depth = 0) AND r.status = 'failed'
                  AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.ticket_id = t.id AND c.author = 'you' AND c.created_at > COALESCE(r.ended_at, '')))`);
  return new Set(rows.map((r) => r.id));
}
