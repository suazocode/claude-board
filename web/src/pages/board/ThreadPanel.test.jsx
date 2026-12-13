import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import ThreadPanel from './ThreadPanel.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
class FakeEventSource { static last = null; static CLOSED = 2; constructor(url) { this.readyState = 1; this.url = url; this.l = {}; FakeEventSource.last = this; } addEventListener(k, f) { (this.l[k] ||= []).push(f); } emit(k, d) { (this.l[k] || []).forEach((f) => f({ data: JSON.stringify(d) })); } close() {} }
const THREAD = { comments: [{ id: 1, author: 'you', body: 'please fix', agent_name: null }, { id: 2, author: 'claude', body: 'Done.\n\nUPDATE:\nfixed', agent_name: 'Engineer', agent_emoji: '🛠️', run_id: 5 }], runs: [{ id: 5, status: 'done', model: 'sonnet', cost_usd: 0.02, agent_name: 'Engineer' }], active_run_id: null };
const AGENTS = [{ id: 1, name: 'Engineer', emoji: '🛠️' }, { id: 2, name: 'CEO', emoji: '🎩' }];

beforeEach(() => { vi.stubGlobal('EventSource', FakeEventSource); FakeEventSource.last = null; });
afterEach(() => vi.unstubAllGlobals());

function stub(thread = THREAD) {
  const calls = [];
  let started = false;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).endsWith('/runs') && init.method === 'POST') { started = true; return ok({ id: 9, status: 'running' }); }
    if (String(url).endsWith('/stop')) return ok({ stopped: true });
    if (init.method === 'POST') return ok({ ok: true });
    return ok(started ? { ...thread, active_run_id: 9 } : thread); // the server reports the new run as active
  }));
  return calls;
}

test('shows the thread with authors, and Run posts the message with the chosen agent', async () => {
  const calls = stub();
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  expect(await screen.findByText('please fix')).toBeTruthy();
  // the "Run as" option also reads "🛠️ Engineer", so expect the comment header plus the option
  expect(screen.getAllByText(/🛠️ Engineer/).length).toBeGreaterThanOrEqual(2);
  expect(screen.getByText(/\$0\.02/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'now add tests' } });
  fireEvent.change(screen.getByLabelText('Run as'), { target: { value: '2' } });
  fireEvent.click(screen.getByText('Run'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/runs' && i.method === 'POST' && JSON.parse(i.body).text === 'now add tests' && JSON.parse(i.body).agent_id === '2')).toBe(true));
  // the live box opens on the new run
  expect(await screen.findByText(/Running/)).toBeTruthy();
  expect(FakeEventSource.last.url).toBe('/api/runs/9/stream');
});

test('Add comment posts a plain note without starting a run', async () => {
  const calls = stub();
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findByText('please fix');
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'a note' } });
  fireEvent.click(screen.getByText('Add comment'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7/comments' && i.method === 'POST' && JSON.parse(i.body).body === 'a note')).toBe(true));
  expect(calls.some(([u]) => u.endsWith('/runs'))).toBe(false);
});

test('an active run streams into the live box and Stop posts to stop', async () => {
  const calls = stub({ ...THREAD, active_run_id: 5 });
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findByText('please fix');
  const es = FakeEventSource.last;
  expect(es.url).toBe('/api/runs/5/stream');
  es.emit('text', { kind: 'text', text: 'working…' });
  expect(await screen.findByText('working…')).toBeTruthy();
  fireEvent.click(screen.getByText('Stop'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/runs/5/stop' && i.method === 'POST')).toBe(true));
  es.emit('end', { kind: 'end', status: 'stopped', error: 'stopped by Chris' });
  await waitFor(() => expect(calls.filter(([u]) => u === '/api/tickets/7/thread').length).toBeGreaterThanOrEqual(2)); // reloaded after the end
});

test('a you comment carrying an agent shows as You, a system comment as System', async () => {
  stub({ ...THREAD, comments: [
    { id: 1, author: 'you', body: 'go on', agent_name: 'Engineer', agent_emoji: '🛠️', run_id: 5 },
    { id: 3, author: 'system', body: 'Run failed: x', agent_name: 'Engineer' },
  ] });
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findByText('go on');
  expect(screen.getByText('You')).toBeTruthy();
  expect(screen.getByText('to 🛠️ Engineer')).toBeTruthy();
  expect(screen.getByText('System')).toBeTruthy();
  expect(screen.queryByText(/\$0\.02/)).toBeNull();
});

test('after Run the thread is reloaded, showing the saved message next to the live box', async () => {
  let started = false;
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    if (String(url).endsWith('/runs') && init.method === 'POST') { started = true; return ok({ id: 9, status: 'running' }); }
    if (started) return ok({ ...THREAD, comments: [...THREAD.comments, { id: 4, author: 'you', body: 'now add tests', agent_name: 'Engineer', run_id: 9 }], active_run_id: 9 });
    return ok(THREAD);
  }));
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findByText('please fix');
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'now add tests' } });
  fireEvent.click(screen.getByText('Run'));
  expect(await screen.findByText('now add tests')).toBeTruthy();
  expect(await screen.findByText(/Running/)).toBeTruthy();
  await waitFor(() => expect(FakeEventSource.last.url).toBe('/api/runs/9/stream'));
});

test('a finished chain shows the delegations under the root reply; a live child event reloads the thread and lists the child', async () => {
  const chain = {
    comments: [
      { id: 1, author: 'you', body: 'go', agent_name: 'CEO', run_id: 5 },
      { id: 2, author: 'claude', body: 'Engineer did it', agent_name: 'Engineer', agent_emoji: '🛠️', run_id: 6 },
      { id: 3, author: 'claude', body: 'All done.', agent_name: 'CEO', agent_emoji: '🎩', run_id: 5 },
    ],
    runs: [
      { id: 6, parent_run_id: 5, depth: 1, agent_name: 'Engineer', agent_emoji: '🛠️', model: 'sonnet', status: 'done', cost_usd: 0.01, task: 'do it' },
      { id: 5, parent_run_id: null, depth: 0, agent_name: 'CEO', model: 'opus', status: 'done', cost_usd: 0.05 },
    ],
    active_run_id: null,
  };
  const calls = stub(chain);
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  expect(await screen.findByText('All done.')).toBeTruthy();
  // the child's reply is not a top-level comment; it is inside the delegation block of the root reply
  expect(screen.getByText(/1 delegation/)).toBeTruthy();
  // "🛠️ Engineer" also appears as a "Run as" option, so pick the one inside a <details>
  const eng = screen.getAllByText(/🛠️ Engineer/).map((el) => el.closest('details')).find(Boolean);
  expect(eng.open).toBe(false);
  expect(screen.queryByText('Engineer did it')).toBeTruthy(); // present in the DOM, inside the collapsed details
  expect(calls.some(([u]) => u === '/api/tickets/7/thread')).toBe(true);
  // now a live run with a child event
  const live = { ...chain, active_run_id: 9 };
  vi.stubGlobal('fetch', vi.fn(() => ok(live)));
  render(<ToastProvider><ThreadPanel ticketId={8} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findAllByText(/Running/);
  const es = FakeEventSource.last;
  es.emit('child', { kind: 'child', child: { id: 12, agent_name: 'Tester', agent_emoji: '🧪', model: 'haiku', status: 'running', task: 'test it' } });
  expect(await screen.findByText(/🧪 Tester · haiku · running/)).toBeTruthy();
  es.emit('child', { kind: 'child', child: { id: 12, agent_name: 'Tester', agent_emoji: '🧪', model: 'haiku', status: 'done', cost_usd: 0.002, task: 'test it' } });
  await waitFor(() => expect(fetch.mock.calls.filter(([u]) => String(u) === '/api/tickets/8/thread').length).toBeGreaterThanOrEqual(2)); // reloaded when the child ended
  expect(screen.getByText(/Tester · haiku · done/)).toBeTruthy();
});

test('after the root ends, polls the thread until a child that was still running has stopped', async () => {
  const mk = (childStatus, active) => ({
    comments: [{ id: 3, author: 'claude', body: 'Root reply', agent_name: 'CEO', run_id: 5 }],
    runs: [
      { id: 6, parent_run_id: 5, depth: 1, agent_name: 'Engineer', model: 'sonnet', status: childStatus, task: 'do it' },
      { id: 5, parent_run_id: null, depth: 0, agent_name: 'CEO', model: 'opus', status: active ? 'running' : 'done' },
    ],
    active_run_id: active ? 5 : null,
  });
  const seq = [mk('running', true), mk('running', false), mk('stopped', false)];
  let n = 0;
  vi.stubGlobal('fetch', vi.fn(() => ok(seq[Math.min(n++, seq.length - 1)])));
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findAllByText(/Running/);
  vi.useFakeTimers();
  try {
    FakeEventSource.last.emit('end', { kind: 'end', status: 'done' });
    await act(async () => { await vi.advanceTimersByTimeAsync(100); }); // reload on end: the child still shows running
    expect(fetch.mock.calls.filter(([u]) => String(u) === '/api/tickets/7/thread').length).toBe(2); // initial + after end
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); }); // one poll later it has stopped
  } finally { vi.useRealTimers(); }
  expect(await screen.findByText(/sonnet · stopped/)).toBeTruthy();
  expect(fetch.mock.calls.filter(([u]) => String(u) === '/api/tickets/7/thread').length).toBeGreaterThanOrEqual(3);
});

test('comments render markdown', async () => {
  stub({ ...THREAD, comments: [{ id: 1, author: 'claude', body: 'Did it.\n\n- **merged** PR\n- `tests` green', agent_name: 'Engineer', agent_emoji: '🛠️', run_id: 5 }] });
  const { container } = render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findByText('Did it.');
  expect(container.querySelector('li .md li strong').textContent).toBe('merged');
  expect(container.querySelector('li .md code').textContent).toBe('tests');
  expect(container.querySelector('li pre')).toBeNull(); // saved comments are no longer preformatted
});

test('opens scrolled to the latest message, and follows a new one only while the reader is at the bottom', async () => {
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  const body = document.createElement('div'); body.style.overflowY = 'auto';
  document.body.appendChild(body);
  let height = 1000;
  Object.defineProperty(body, 'scrollHeight', { get: () => height, configurable: true });
  Object.defineProperty(body, 'clientHeight', { value: 400, configurable: true });
  stub();
  const { rerender } = render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={null} /></ToastProvider>, { container: body.appendChild(document.createElement('div')) });
  await screen.findByText('please fix');
  await waitFor(() => expect(scrolled).toHaveBeenCalled()); // first open: down to the end
  expect(scrolled.mock.calls[0][0]).toEqual({ block: 'end' });
  const n = scrolled.mock.calls.length;
  body.scrollTop = 0; height = 3000; body.dispatchEvent(new Event('scroll')); // the reader scrolls up to read
  rerender(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={9} /></ToastProvider>);
  await new Promise((r) => setTimeout(r, 30));
  expect(scrolled.mock.calls.length).toBe(n); // not dragged back down
  delete Element.prototype.scrollIntoView; body.remove();
});
