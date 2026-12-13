// web/src/pages/agents/TeamExport.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TeamExport from './TeamExport.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const AGENTS = [
  { id: 1, name: 'Boss', emoji: '🎩', role: 'Directs', active: true },
  { id: 2, name: 'Worker', emoji: '', role: 'Builds', active: true },
  { id: 3, name: 'Old', emoji: '', role: '', active: false },
];
afterEach(() => vi.unstubAllGlobals());

test('active agents start ticked; Export sends the ticked ids and shows the saved path', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok({ path: '/Users/x/Downloads/claude-board-team-2026-11-20.json', file_name: 'claude-board-team-2026-11-20.json', count: 1 }); }));
  render(<ToastProvider><TeamExport agents={AGENTS} onClose={() => {}} /></ToastProvider>);
  expect(screen.getByLabelText('Boss').checked).toBe(true);
  expect(screen.getByLabelText('Old').checked).toBe(false);
  fireEvent.click(screen.getByLabelText('Worker')); // untick
  fireEvent.click(screen.getByRole('button', { name: /Export 1 agent$/ }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/Downloads\/claude-board-team/));
  const [url, init] = calls[0];
  expect(url).toBe('/api/team/export');
  expect(JSON.parse(init.body)).toEqual({ ids: [1] });
});

test('Export is disabled when nothing is ticked', () => {
  vi.stubGlobal('fetch', vi.fn());
  render(<ToastProvider><TeamExport agents={AGENTS} onClose={() => {}} /></ToastProvider>);
  fireEvent.click(screen.getByLabelText('Boss')); fireEvent.click(screen.getByLabelText('Worker'));
  expect(screen.getByRole('button', { name: /^Export 0 agents$/ }).disabled).toBe(true);
});
