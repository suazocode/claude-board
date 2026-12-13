import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LoginBanner from './LoginBanner.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const OUT = { state: 'signed_out', method: 'none', checked_at: 'x', from_run: false, command: '"/Apps/Claude Code/claude" auth login --claudeai' };

afterEach(() => vi.unstubAllGlobals());
function stub({ first = OUT, after = { ...OUT, state: 'ok' } } = {}) {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init.method || 'GET']); return ok(init.method === 'POST' ? after : first); }));
  return calls;
}
const view = () => render(<ToastProvider><LoginBanner /></ToastProvider>);

test('shows nothing while the login is fine or unknown', async () => {
  const calls = stub({ first: { ...OUT, state: 'ok' } });
  const { container } = view();
  await waitFor(() => expect(calls.length).toBe(1));
  expect(container.querySelector('[role=alert]')).toBeNull();
});

test('signed out: shows the message and the command; Check again hides it once the login works', async () => {
  const calls = stub();
  view();
  expect((await screen.findByRole('alert')).textContent).toMatch(/Claude is signed out, so runs will fail/);
  expect(screen.getByText('"/Apps/Claude Code/claude" auth login --claudeai')).toBeTruthy();
  fireEvent.click(screen.getByText('Check again'));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(calls.some(([u, m]) => u === '/api/login/check' && m === 'POST')).toBe(true);
});

test('the API-billing key case says so, and Check again keeps the banner while it is still wrong', async () => {
  stub({ first: { ...OUT, state: 'wrong_kind' }, after: { ...OUT, state: 'wrong_kind' } });
  view();
  expect((await screen.findByRole('alert')).textContent).toMatch(/API-billing key/);
  fireEvent.click(screen.getByText('Check again'));
  await waitFor(() => expect(screen.getByText('Check again')).toBeTruthy());
  expect(screen.getByRole('alert')).toBeTruthy();
});

test('Copy puts the command on the clipboard', async () => {
  stub();
  const writeText = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  view();
  await screen.findByRole('alert');
  fireEvent.click(screen.getByText('Copy'));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(OUT.command));
});

test('a server that does not answer leaves the page without a banner', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('down'))));
  const { container } = view();
  await new Promise((r) => setTimeout(r, 20));
  expect(container.querySelector('[role=alert]')).toBeNull();
});
