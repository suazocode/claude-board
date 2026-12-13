import { all, get } from '../db.js';

// One run as server-sent events: the text so far (replay), then live events, then `end`. A finished run
// replays its stored result and ends immediately. EventSource cannot set headers, which is why the
// token is accepted as ?token= on this route.
export function streamRun({ runner, db, runId, res }) {
  const row = get(db, 'SELECT * FROM runs WHERE id = ?', runId); // before headers: a throw here becomes a 500
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
  res.flushHeaders();
  const send = (ev) => res.write(`event: ${ev.kind}\ndata: ${JSON.stringify(ev)}\n\n`);
  if (!row) { send({ kind: 'end', run_id: runId, status: 'failed', error: 'run not found' }); res.end(); return; }
  const state = runner.active.get(runId);
  if (!state) {
    send({ kind: 'text', run_id: runId, text: row.result || '', replay: true });
    send({ kind: 'end', run_id: runId, status: row.status, error: row.error, cost_usd: row.cost_usd });
    res.end();
    return;
  }
  if (state.text) send({ kind: 'text', run_id: runId, text: state.text, replay: true });
  // Delegated runs already in the chain: a page that connects mid-run would otherwise never hear of them.
  for (const r of all(db, 'SELECT id FROM runs WHERE root_run_id = ? AND id <> ? ORDER BY id', runId, runId)) send({ kind: 'child', run_id: runId, replay: true, child: runner.childSummary(r.id) });
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15000);
  const cleanup = () => { clearInterval(heartbeat); runner.off('event', onEvent); };
  const onEvent = (ev) => {
    if (ev.run_id !== runId) return;
    send(ev);
    if (ev.kind === 'end') { cleanup(); res.end(); }
  };
  runner.on('event', onEvent);
  res.on('close', cleanup);
}
