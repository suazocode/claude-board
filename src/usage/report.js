// src/usage/report.js
import { all, get } from '../db.js';
import { localDate } from '../home.js';

export const WINDOWS = [7, 30, 90, 'all'];
// First local date of the window. Calendar arithmetic at local noon, so neither UTC conversion nor a DST change moves it.
function since(days, today) {
  if (days === 'all') return '';
  const d = new Date(`${today}T12:00:00`);
  d.setDate(d.getDate() - (days - 1));
  return localDate(d);
}
const num = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const SUMS = 'COUNT(*) AS calls, SUM(input) AS input, SUM(cache_write_5m + cache_write_1h) AS cache_write, SUM(cache_read) AS cache_read, SUM(output) AS output, SUM(cost) AS cost';
const shape = (r) => ({ ...r, calls: num(r.calls), input: num(r.input), cache_write: num(r.cache_write), cache_read: num(r.cache_read), output: num(r.output), cost: num(r.cost) });

// Everything the Usage page shows for one window. `today` is injectable for tests (local date).
export function usageReport(db, { days = 30, today = localDate() } = {}) {
  const from = since(days, today);
  const where = from ? 'WHERE day >= ?' : '';
  const args = from ? [from] : [];
  const by = (col, order = 'cost DESC, calls DESC', limit = '') => all(db, `SELECT ${col}, ${SUMS} FROM claude_calls ${where} GROUP BY ${col} ORDER BY ${order} ${limit}`, ...args).map(shape);
  const totals = shape(get(db, `SELECT ${SUMS} FROM claude_calls ${where}`, ...args));
  const unpriced = all(db, `SELECT model, SUM(input + cache_write_5m + cache_write_1h + cache_read + output) AS tokens FROM claude_calls ${where ? `${where} AND` : 'WHERE'} cost IS NULL GROUP BY model ORDER BY tokens DESC`, ...args);
  totals.unpriced_tokens = unpriced.reduce((s, r) => s + num(r.tokens), 0);
  totals.unpriced_models = unpriced.map((r) => r.model);
  const rfrom = from ? "WHERE date(started_at, 'localtime') >= ?" : '';
  const rargs = from ? [from] : [];
  const rt = get(db, `SELECT COUNT(*) AS runs, SUM(COALESCE(cost_usd, 0)) AS cost, SUM(status = 'failed') AS failed, SUM(status = 'stopped') AS stopped FROM runs ${rfrom}`, ...rargs);
  return {
    days,
    claude: { totals, days: by('day', 'day ASC'), models: by('model'), projects: by('project') },
    runs: {
      totals: { runs: num(rt.runs), cost: num(rt.cost), failed: num(rt.failed), stopped: num(rt.stopped) },
      days: all(db, `SELECT date(started_at, 'localtime') AS day, COUNT(*) AS runs, SUM(COALESCE(cost_usd, 0)) AS cost FROM runs ${rfrom} GROUP BY day ORDER BY day ASC`, ...rargs).map((r) => ({ day: r.day, runs: num(r.runs), cost: num(r.cost) })),
      agents: all(db, `SELECT r.agent_id, a.name AS agent_name, a.emoji AS agent_emoji, COUNT(*) AS runs, SUM(COALESCE(r.cost_usd, 0)) AS cost FROM runs r LEFT JOIN agents a ON a.id = r.agent_id ${rfrom.replace('started_at', 'r.started_at')} GROUP BY r.agent_id ORDER BY cost DESC, runs DESC`, ...rargs).map((r) => ({ ...r, agent_name: r.agent_name || 'no agent', agent_emoji: r.agent_emoji || '', runs: num(r.runs), cost: num(r.cost) })),
      tickets: all(db, `SELECT r.ticket_id, t.title, t.jira_key, COUNT(*) AS runs, SUM(COALESCE(r.cost_usd, 0)) AS cost FROM runs r LEFT JOIN tickets t ON t.id = r.ticket_id ${rfrom.replace('started_at', 'r.started_at')} GROUP BY r.ticket_id ORDER BY cost DESC, runs DESC LIMIT 10`, ...rargs).map((r) => ({ ...r, title: r.title || `#${r.ticket_id}`, jira_key: r.jira_key || '', runs: num(r.runs), cost: num(r.cost) })),
    },
  };
}
