// web/src/pages/board/FableCard.test.jsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import FableCard from './FableCard.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const R = { id: 3, ticket_id: 7, status: 'pending', agent_name: 'Task Orchestrator', reason: 'Sonnet kept missing the fan-out in the join, and I need a stronger model.', from_model: 'sonnet', cap_usd: 3, can_decide: true, created_at: '2026-11-25 10:00:00',
  prices: { from: { model: 'sonnet', input: 2, output: 10 }, fable: { model: 'fable', input: 8, output: 40 } } };

function stub() {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return ok({}); }));
  return calls;
}
afterEach(() => vi.unstubAllGlobals());
const card = (props = {}, onChanged = () => {}) => render(<ToastProvider><FableCard request={{ ...R, ...props }} onChanged={onChanged} /></ToastProvider>);

test('shows who asked, the reason, the model it would have used, the cap and both list prices', () => {
  stub();
  card();
  expect(screen.getByText('Task Orchestrator asks to continue on Fable')).toBeTruthy();
  expect(screen.getByText(R.reason)).toBeTruthy();
  expect(screen.getByText('sonnet')).toBeTruthy();
  expect(screen.getByText('$3 for the run')).toBeTruthy();
  expect(screen.getByText('sonnet: $2 in / $10 out, Fable: $8 in / $40 out (4x)')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Approve for one run' }).disabled).toBe(false);
});

test('with no cap it says so, and a request that is not pending shows nothing', () => {
  stub();
  const { container, unmount } = card({ cap_usd: null });
  expect(screen.getByText('no cap')).toBeTruthy();
  unmount();
  const second = render(<ToastProvider><FableCard request={{ ...R, status: 'approved' }} /></ToastProvider>);
  expect(second.container.textContent).toBe('');
  expect(container).toBeTruthy();
});

test('Approve and Deny are disabled, with a reason, while the agent is still finishing its turn', () => {
  stub();
  card({ can_decide: false });
  expect(screen.getByRole('button', { name: 'Approve for one run' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Deny' }).disabled).toBe(true);
  expect(screen.getByText('The agent is still finishing its turn.')).toBeTruthy();
});

test('Approve posts the decision with the note and then reloads', async () => {
  const calls = stub();
  const onChanged = vi.fn();
  card({}, onChanged);
  fireEvent.change(screen.getByLabelText(/Note \(optional/), { target: { value: ' go on ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Approve for one run' }));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/model-requests/3/decide' && i.method === 'POST' && JSON.stringify(JSON.parse(i.body)) === JSON.stringify({ decision: 'approve', note: 'go on' }))).toBe(true));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
});

test('Deny sends the note, and a refusal from the board is shown and the ticket is reloaded so the card shows what is true now', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init]); return Promise.resolve({ ok: false, status: 409, statusText: 'Conflict', json: () => Promise.resolve({ error: 'the agent is still finishing its turn; try again when its run ends' }) }); }));
  const onChanged = vi.fn();
  card({}, onChanged);
  fireEvent.change(screen.getByLabelText(/Note \(optional/), { target: { value: 'not worth the money' } });
  fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
  expect(await screen.findByText(/still finishing its turn; try again/)).toBeTruthy();
  expect(JSON.parse(calls[0][1].body)).toEqual({ decision: 'deny', note: 'not worth the money' });
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
});

test('a failed reload after a successful decision shows no refusal', async () => {
  stub();
  const onChanged = vi.fn(() => Promise.reject(new Error('network down')));
  card({}, onChanged);
  fireEvent.click(screen.getByRole('button', { name: 'Approve for one run' }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.queryByText(/network down/)).toBeNull();
});

describe('while the agent is still finishing its turn', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  test('the card asks for a reload every 3 seconds until it can decide, and stops when unmounted', () => {
    stub();
    const onChanged = vi.fn();
    const { unmount } = card({ can_decide: false }, onChanged);
    expect(onChanged).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(onChanged).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(6000);
    expect(onChanged).toHaveBeenCalledTimes(3);
    unmount();
    vi.advanceTimersByTime(9000);
    expect(onChanged).toHaveBeenCalledTimes(3);
  });

  test('a card that can decide does not poll', () => {
    stub();
    const onChanged = vi.fn();
    card({ can_decide: true }, onChanged);
    vi.advanceTimersByTime(10000);
    expect(onChanged).not.toHaveBeenCalled();
  });

  test('polling stops once can_decide turns true', () => {
    stub();
    const onChanged = vi.fn();
    const ui = (can) => <ToastProvider><FableCard request={{ ...R, can_decide: can }} onChanged={onChanged} /></ToastProvider>;
    const { rerender } = render(ui(false));
    vi.advanceTimersByTime(3000);
    expect(onChanged).toHaveBeenCalledTimes(1);
    rerender(ui(true));
    vi.advanceTimersByTime(9000);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});
