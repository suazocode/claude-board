// Turns claude's stream-json lines into small events the UI renders. Unknown shapes are ignored, so a CLI
// update cannot crash a run; the final `result` line is what the runner relies on. Text comes from partial
// deltas (--include-partial-messages); whole assistant messages are skipped so nothing is shown twice.
export function parseLine(line) {
  let m;
  try { m = JSON.parse(line); } catch { return null; }
  if (!m || typeof m !== 'object') return null;
  if (m.type === 'system' && m.subtype === 'init') return { kind: 'init', session_id: m.session_id || '', model: m.model || '' };
  if (m.type === 'stream_event') {
    const ev = m.event || {};
    if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') return { kind: 'text', text: typeof ev.delta.text === 'string' ? ev.delta.text : '' };
    if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') return { kind: 'tool', name: ev.content_block.name || 'tool' };
    return null;
  }
  if (m.type === 'result') {
    const ok = !m.is_error && (m.subtype === 'success' || m.subtype == null);
    const text = typeof m.result === 'string' ? m.result : '';
    return { kind: 'result', ok, text, cost_usd: m.total_cost_usd ?? m.cost_usd ?? null, session_id: m.session_id || '', error: ok ? '' : (text || m.error || `run ended with ${m.subtype || 'an error'}`) };
  }
  return null;
}

// Feeds complete lines to onLine, however stdout chunks the bytes.
export function makeLineSplitter(onLine) {
  let buf = '';
  const feed = (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  };
  feed.flush = () => { const rest = buf.trim(); buf = ''; if (rest) onLine(rest); };
  return feed;
}
