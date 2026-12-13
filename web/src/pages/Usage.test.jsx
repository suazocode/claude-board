// web/src/pages/Usage.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Usage from './Usage.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const REPORT = {
  days: 30,
  scan: { scanning: false, files: 614, calls: 38120, last_scan_at: '2026-11-11 22:10:03', last_error: '', root: '/Users/chris/.claude/projects' },
  claude: {
    totals: { calls: 1200, input: 1_000, cache_write: 2_000_000, cache_read: 30_000_000, output: 450_000, cost: 123.456, unpriced_tokens: 500, unpriced_models: ['claude-mystery'] },
    days: [{ day: '2026-11-10', calls: 10, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 20 }, { day: '2026-11-11', calls: 10, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 103.456 }],
    models: [{ model: 'claude-fable-5-1', calls: 900, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 100 }, { model: 'claude-sonnet-5-5', calls: 300, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 23.456 }],
    projects: [{ project: '/Users/chris/Developer/claude-board', calls: 700, input: 1, cache_write: 2, cache_read: 3, output: 4, cost: 90 }],
  },
  runs: {
    totals: { runs: 12, cost: 3.21, failed: 1, stopped: 0 },
    days: [{ day: '2026-11-11', runs: 2, cost: 0.5 }],
    agents: [{ agent_id: 3, agent_name: 'Engineer', agent_emoji: '🛠', runs: 2, cost: 0.5 }],
    tickets: [{ ticket_id: 7, title: 'Buildings count', jira_key: 'AC-89751', runs: 2, cost: 0.5 }, { ticket_id: 8, title: 'No key', jira_key: '', runs: 1, cost: 0.1 }],
  },
};

afterEach(() => vi.unstubAllGlobals());
function stub(report = REPORT) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); if (init.method === 'POST') return ok({ started: true }); return ok(report); }));
  return calls;
}

test('shows tiles, scan status, chart bars and the three tables', async () => {
  stub();
  const { container } = render(<ToastProvider><Usage /></ToastProvider>);
  expect(await screen.findByText('$123')).toBeTruthy(); // API-equivalent cost tile (≥ $100 shows no cents)
  expect(screen.getByText(/32\.0M/)).toBeTruthy(); // tokens in = input + cache write + cache read
  expect(screen.getByText('450k')).toBeTruthy(); // tokens out
  expect(screen.getByText('$3.21')).toBeTruthy(); // board run spend
  expect(screen.getByText(/614 files/)).toBeTruthy();
  expect(screen.getByText(/38,120 calls/)).toBeTruthy();
  expect(container.querySelectorAll('svg rect[data-day]').length).toBe(2);
  expect(screen.getByText('claude-fable-5-1')).toBeTruthy();
  expect(screen.getByText('~/Developer/claude-board')).toBeTruthy();
  expect(screen.getByText('🛠 Engineer')).toBeTruthy();
  const link = screen.getByText('AC-89751').closest('a'); // the ticket column is the Jira key, not the title
  expect(link.getAttribute('href')).toBe('#board/7');
  expect(screen.queryByText('Buildings count')).toBeNull();
  expect(screen.getByText('#8').closest('a').getAttribute('href')).toBe('#board/8'); // no Jira key: fall back to the board id
  expect(screen.getByText(/unpriced/i).textContent).toMatch(/claude-mystery/);
});

test('the period control refetches with days=, and Rescan posts', async () => {
  const calls = stub();
  render(<ToastProvider><Usage /></ToastProvider>);
  await screen.findByText('$123');
  expect(calls[0][0]).toBe('/api/usage?days=30');
  fireEvent.click(screen.getByText('7d'));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/usage?days=7')).toBe(true));
  fireEvent.click(screen.getByText('All'));
  await waitFor(() => expect(calls.some(([u]) => u === '/api/usage?days=all')).toBe(true));
  fireEvent.click(screen.getByText('Rescan'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/usage/scan' && i.method === 'POST')).toBe(true));
});

test('while scanning the status says so and the error shows when there is one', async () => {
  stub({ ...REPORT, scan: { ...REPORT.scan, scanning: true, last_error: 'EACCES: boom' } });
  render(<ToastProvider><Usage /></ToastProvider>);
  expect(await screen.findByText(/scanning…/)).toBeTruthy();
  expect(screen.getByText(/EACCES: boom/)).toBeTruthy();
});

test('a slow response for an older period does not overwrite the newer one', async () => {
  const pending = {}; // days -> resolvers, oldest first
  const next = (days) => pending[days].shift()();
  vi.stubGlobal('fetch', vi.fn((url) => new Promise((res) => { const days = String(url).split('days=')[1]; (pending[days] ||= []).push(() => res({ ok: true, json: () => Promise.resolve({ ...REPORT, days: days === 'all' ? 'all' : Number(days) }) })); })));
  render(<ToastProvider><Usage /></ToastProvider>);
  await waitFor(() => expect(pending['30']?.length).toBe(1));
  next('30');
  expect(await screen.findByText(/last 30 days/)).toBeTruthy();
  fireEvent.click(screen.getByText('All'));
  fireEvent.click(screen.getByText('30d'));
  fireEvent.click(screen.getByText('7d'));
  await waitFor(() => expect(pending['7']?.length).toBe(1));
  next('7');
  expect(await screen.findByText(/last 7 days/)).toBeTruthy();
  next('30'); next('all'); // the older requests answer last
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.getByText(/last 7 days/)).toBeTruthy();
  expect(screen.queryByText(/last 30 days|all time/)).toBeNull();
});

test('board runs are drawn inside the Claude Code bar, not stacked on it', async () => {
  const { default: UsageChart } = await import('./usage/UsageChart.jsx');
  const { container } = render(<UsageChart days={[{ day: '2026-11-10', cost: 10 }, { day: '2026-11-11', cost: 5 }]} runDays={[{ day: '2026-11-10', cost: 4 }]} />);
  const main = container.querySelector('rect[data-day="2026-11-10"]');
  const runs = container.querySelector('rect[data-runs="2026-11-10"]');
  const plot = 160 - 24 * 2; // H - 2 * PAD: the tallest bar fills the plot
  expect(Number(main.getAttribute('height'))).toBeCloseTo(plot);
  expect(Number(runs.getAttribute('height'))).toBeCloseTo(plot * 0.4);
  expect(Number(runs.getAttribute('width'))).toBeLessThan(Number(main.getAttribute('width')));
  expect(container.querySelector('svg text').textContent).toBe('$10.00');
});
