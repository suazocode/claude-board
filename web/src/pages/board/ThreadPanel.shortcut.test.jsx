import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ThreadPanel from './ThreadPanel.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
class FakeEventSource { static CLOSED = 2; constructor() { this.readyState = 1; } addEventListener() {} close() {} }
const THREAD = { comments: [], runs: [], active_run_id: null };
const AGENTS = [{ id: 1, name: 'Engineer', emoji: '🛠️' }];

beforeEach(() => vi.stubGlobal('EventSource', FakeEventSource));
afterEach(() => vi.unstubAllGlobals());

function stub(thread = THREAD) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).endsWith('/runs') && init.method === 'POST') return ok({ id: 9, status: 'running' });
    return ok(thread);
  }));
  return calls;
}
const runPosts = (calls) => calls.filter(([u, i]) => u === '/api/tickets/7/runs' && i.method === 'POST');
const open = async (thread) => {
  const calls = stub(thread);
  render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findByLabelText('Message');
  return calls;
};
const type = (value) => fireEvent.change(screen.getByLabelText('Message'), { target: { value } });

test('Command+Enter in the message box sends it, same as the Run button', async () => {
  const calls = await open();
  type('now add tests');
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter', metaKey: true });
  await waitFor(() => expect(runPosts(calls)).toHaveLength(1));
  expect(JSON.parse(runPosts(calls)[0][1].body).text).toBe('now add tests');
});

test('Control+Enter works too', async () => {
  const calls = await open();
  type('go');
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect(runPosts(calls)).toHaveLength(1));
});

test('plain Enter and Shift+Enter only type a new line; nothing is sent', async () => {
  const calls = await open();
  type('draft');
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' });
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter', shiftKey: true });
  await new Promise((r) => setTimeout(r, 20));
  expect(runPosts(calls)).toHaveLength(0);
});

test('Command+Enter on an empty box does nothing (the button can run a blank message; a keystroke should not spend money by accident)', async () => {
  const calls = await open();
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter', metaKey: true });
  type('   ');
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter', metaKey: true });
  await new Promise((r) => setTimeout(r, 20));
  expect(runPosts(calls)).toHaveLength(0);
});

test('Command+Enter while a run is already going does nothing', async () => {
  const calls = await open({ ...THREAD, active_run_id: 5 });
  type('another');
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter', metaKey: true });
  await new Promise((r) => setTimeout(r, 20));
  expect(runPosts(calls)).toHaveLength(0);
});

test('Command+Enter while an input method is composing does not send', async () => {
  const calls = await open();
  type('こんにちは');
  fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter', metaKey: true, isComposing: true });
  await new Promise((r) => setTimeout(r, 20));
  expect(runPosts(calls)).toHaveLength(0);
});
