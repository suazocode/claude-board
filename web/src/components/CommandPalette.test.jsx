import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CommandPalette from './CommandPalette.jsx';

const ok = (data) => Promise.resolve({ ok: true, json: () => Promise.resolve(data) });
afterEach(() => { vi.unstubAllGlobals(); window.location.hash = ''; });

test('typing filters tickets and Enter jumps to the ticket', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok([{ id: 3, title: 'Fix the mart', jira_key: 'AC-1' }, { id: 4, title: 'Book dentist', jira_key: '' }])));
  const onClose = vi.fn();
  window.location.hash = '#agents';
  render(<CommandPalette open onClose={onClose} />);
  await screen.findByText('Fix the mart');
  const input = screen.getByPlaceholderText('Jump to a ticket or action…');
  fireEvent.change(input, { target: { value: 'mart' } });
  expect(screen.queryByText('Book dentist')).toBeNull();
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(window.location.hash).toBe('#board/3'));
  expect(onClose).toHaveBeenCalled();
});

test('actions are listed and matched by name', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok([])));
  render(<CommandPalette open onClose={() => {}} />);
  fireEvent.change(screen.getByPlaceholderText('Jump to a ticket or action…'), { target: { value: 'new' } });
  expect(screen.getByText('New ticket')).toBeTruthy();
  expect(screen.queryByText('Go to Agents')).toBeNull();
});

test('Escape closes the palette without reaching window listeners', () => {
  vi.stubGlobal('fetch', vi.fn(() => ok([])));
  const onClose = vi.fn();
  const windowSpy = vi.fn();
  window.addEventListener('keydown', windowSpy);
  render(<CommandPalette open onClose={onClose} />);
  fireEvent.keyDown(screen.getByPlaceholderText('Jump to a ticket or action…'), { key: 'Escape' });
  expect(onClose).toHaveBeenCalled();
  expect(windowSpy).not.toHaveBeenCalled();
  window.removeEventListener('keydown', windowSpy);
});

const two = () => [{ id: 3, title: 'Fix the mart', jira_key: 'AC-1' }, { id: 4, title: 'Book dentist', jira_key: '' }];

test('ArrowDown then Enter opens the second item', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok(two())));
  render(<CommandPalette open onClose={() => {}} />);
  await screen.findByText('Fix the mart');
  const input = screen.getByPlaceholderText('Jump to a ticket or action…');
  fireEvent.keyDown(input, { key: 'ArrowDown' });
  fireEvent.keyDown(input, { key: 'Enter' });
  await waitFor(() => expect(window.location.hash).toBe('#home'));
});

test('clicking an option picks it and the backdrop closes', async () => {
  vi.stubGlobal('fetch', vi.fn(() => ok(two())));
  const onClose = vi.fn();
  const first = render(<CommandPalette open onClose={onClose} />);
  await screen.findByText('Fix the mart');
  fireEvent.click(screen.getByText('Fix the mart'));
  await waitFor(() => expect(window.location.hash).toBe('#board/3'));
  expect(onClose).toHaveBeenCalled();
  first.unmount();
  const onClose2 = vi.fn();
  render(<CommandPalette open onClose={onClose2} />);
  fireEvent.mouseDown(screen.getByRole('dialog').parentElement);
  expect(onClose2).toHaveBeenCalled();
});
