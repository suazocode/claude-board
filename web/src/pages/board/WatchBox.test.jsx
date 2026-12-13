import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import WatchBox from './WatchBox.jsx';
import ThreadPanel from './ThreadPanel.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const W = { id: 4, ticket_id: 7, description: 'the nightly build', command: 'file-exists /tmp/done.flag', every_s: 120, state: 'waiting', checks: 3, created_at: '2026-11-13 10:00:00', last_checked_at: '2026-11-13 10:05:00', deadline_at: '2026-11-13 18:00:00', last_output: 'not yet' };
const NOW = Date.parse('2026-11-13T10:06:00Z');

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok({ ...W }); }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

test('shows what the ticket waits for, the checks so far and when the next one is due', () => {
  stub();
  render(<ToastProvider><WatchBox watch={W} now={NOW} /></ToastProvider>);
  expect(screen.getByText('Waiting for: the nightly build')).toBeTruthy();
  expect(screen.getByText(/checked 3 times, last at 2026-11-13 10:05, next in about 60s/)).toBeTruthy();
  expect(screen.getByText('file-exists /tmp/done.flag')).toBeTruthy();
  expect(screen.getByText('not yet')).toBeTruthy();
});

test('a watch never checked counts from when it was made', () => {
  stub();
  render(<ToastProvider><WatchBox watch={{ ...W, checks: 0, last_checked_at: '', last_output: '' }} now={Date.parse('2026-11-13T10:01:00Z')} /></ToastProvider>);
  expect(screen.getByText(/not checked yet, next in about 60s/)).toBeTruthy();
});

test('Check now and Cancel post to the watch routes and reload', async () => {
  const calls = stub();
  const onChanged = vi.fn();
  render(<ToastProvider><WatchBox watch={W} now={NOW} onChanged={onChanged} /></ToastProvider>);
  fireEvent.click(screen.getByText('Check now'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/watches/4/check' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('Cancel'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/watches/4/cancel' && i.method === 'POST')).toBe(true));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
});

test('the thread shows a box per waiting watch above the composer, and none for ended ones', async () => {
  vi.stubGlobal('EventSource', class { addEventListener() {} close() {} });
  const thread = { comments: [], runs: [], active_run_id: null, watches: [W, { ...W, id: 3, description: 'old one', state: 'passed' }] };
  vi.stubGlobal('fetch', vi.fn(() => ok(thread)));
  render(<ToastProvider><ThreadPanel ticketId={7} agents={[]} defaultAgentId={null} /></ToastProvider>);
  expect(await screen.findByText('Waiting for: the nightly build')).toBeTruthy();
  expect(screen.queryByText('Waiting for: old one')).toBeNull();
  const box = screen.getByRole('status', { name: 'Watch: the nightly build' });
  expect(box.compareDocumentPosition(screen.getByLabelText('Message')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
