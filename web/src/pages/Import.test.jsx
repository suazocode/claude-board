import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Import from './Import.jsx';
import { ToastProvider } from '../lib/toast.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
afterEach(() => vi.unstubAllGlobals());

test('preview shows the parsed tickets and import posts text', async () => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    calls.push([String(url), init]);
    if (String(url).endsWith('/preview')) return ok([{ title: 'Book dentist', status: 'backlog', area: 'home', priority: 1, tags: [], persona: '', due_date: '2026-11-12' }]);
    return ok({ created: 1, updated: 0 });
  }));
  render(<ToastProvider><Import /></ToastProvider>);
  fireEvent.change(screen.getByLabelText(/Or paste text/), { target: { value: '- [ ] Book dentist #p1 due:2026-11-12' } });
  fireEvent.click(screen.getByText('Preview'));
  expect(await screen.findByText(/\[ \] home P1 Book dentist due 2026-11-12/)).toBeTruthy();
  fireEvent.click(screen.getByText('Import'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/import/markdown' && i.method === 'POST' && JSON.parse(i.body).text.includes('Book dentist'))).toBe(true));
  expect(await screen.findByText('1 created, 0 updated')).toBeTruthy();
});
