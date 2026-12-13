import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SharePanel from './SharePanel.jsx';
import { ToastProvider } from '../../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
const INFO = { version: '0.1.0', packaged: true, app_path: '/Applications/Claude Board.app', file_name: 'Claude-Board-0.1.0-apple-silicon.zip', downloads: '/Users/x/Downloads', reason: '' };
afterEach(() => vi.unstubAllGlobals());
function stub(info = INFO, calls = []) {
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => { calls.push([String(url), init.method || 'GET']); return init.method === 'POST' ? ok({ path: '/Users/x/Downloads/Claude-Board-0.1.0-apple-silicon.zip', size_bytes: 150 * 1048576, file_name: INFO.file_name }) : ok(info); }));
  return calls;
}
const view = () => render(<ToastProvider><SharePanel /></ToastProvider>);

test('creates the copy and says where it went, with the steps for the colleague', async () => {
  const calls = stub();
  view();
  fireEvent.click(await screen.findByRole('button', { name: 'Create a copy for a colleague' }));
  await waitFor(() => expect(screen.getAllByRole('status').some((e) => /Saved .*Claude-Board-0\.1\.0-apple-silicon\.zip.*150 MB/.test(e.textContent))).toBe(true));
  expect(calls.some(([u, m]) => u === '/api/share/package' && m === 'POST')).toBe(true);
  expect(screen.getByText(/xattr -dr com\.apple\.quarantine/)).toBeTruthy();
  expect(screen.getByText(/signed in with their Claude account/)).toBeTruthy();
});

test('from source the button is off and the reason shows', async () => {
  stub({ ...INFO, packaged: false, reason: 'This is running from source, so there is no app to copy.' });
  view();
  expect((await screen.findByRole('button', { name: 'Create a copy for a colleague' })).disabled).toBe(true);
  expect(screen.getByText(/running from source/)).toBeTruthy();
});

test('a server without the route leaves the section out', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('x'))));
  const { container } = view();
  await new Promise((r) => setTimeout(r, 20));
  expect(container.querySelector('section')).toBeNull();
});
