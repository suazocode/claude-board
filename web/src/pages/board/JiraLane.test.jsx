import { render, screen, fireEvent, act } from '@testing-library/react';
import JiraLane from './JiraLane.jsx';

const T = (id, title, status = 'backlog') => ({ id, title, area: 'work', priority: 2, status, tags: [], source: 'jira', jira_key: `AC-${id}`, jira_inbox: true, jira_status: 'To Do' });

test('the lane shows a header with the count, a card per ticket with its status and Accept buttons', async () => {
  const onAccept = vi.fn();
  render(<JiraLane tickets={[T(1, 'First'), T(2, 'Second', 'in_progress')]} onOpen={() => {}} onAccept={onAccept} />);
  expect(screen.getByText('From Jira · 2')).toBeTruthy();
  expect(screen.getByText('First').closest('[data-lane="jira"]')).toBeTruthy();
  expect(screen.getByText('Second').closest('[draggable]').textContent).toMatch(/In progress/i);
  const accepts = screen.getAllByRole('button', { name: /^Accept (?!all$)/ });
  expect(accepts.length).toBe(2);
  fireEvent.click(screen.getByRole('button', { name: 'Accept First' }));
  expect(onAccept).toHaveBeenCalledWith([1]);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));
  expect(onAccept).toHaveBeenCalledWith(null);
});

test('Accept does not open the drawer, clicking the card does', () => {
  const onOpen = vi.fn();
  render(<JiraLane tickets={[T(3, 'Third')]} onOpen={onOpen} onAccept={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Accept Third' }));
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Third'));
  expect(onOpen).toHaveBeenCalledWith(3);
});

test('lane cards carry the drag payload', () => {
  render(<JiraLane tickets={[T(4, 'Fourth')]} onOpen={() => {}} onAccept={() => {}} />);
  const setData = vi.fn();
  fireEvent.dragStart(screen.getByText('Fourth').closest('[draggable]'), { dataTransfer: { setData } });
  expect(setData).toHaveBeenCalledWith('application/x-claude-board-ticket', '4');
});

test('the lane renders nothing when empty', () => {
  const { container } = render(<JiraLane tickets={[]} onOpen={() => {}} onAccept={() => {}} />);
  expect(container.innerHTML).toBe('');
});

test('Accept and Accept all are disabled while an accept is in flight, and the lane cards show no new chip', async () => {
  let resolve;
  const onAccept = vi.fn(() => new Promise((r) => { resolve = r; }));
  render(<JiraLane tickets={[T(5, 'Fifth'), T(6, 'Sixth')]} onOpen={() => {}} onAccept={onAccept} />);
  expect(screen.queryByText('new')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Accept Fifth' }));
  expect(screen.getByRole('button', { name: 'Accept all' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Accept Sixth' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Accept all' }));
  expect(onAccept).toHaveBeenCalledTimes(1);
  await act(async () => { resolve(); });
  expect(screen.getByRole('button', { name: 'Accept all' }).disabled).toBe(false);
});

test('Reject needs a second click, then calls onReject with the ticket id; it never opens the drawer', async () => {
  const onReject = vi.fn(() => Promise.resolve());
  const onOpen = vi.fn();
  render(<JiraLane tickets={[T(7, 'Seventh'), T(8, 'Eighth')]} onOpen={onOpen} onAccept={() => {}} onReject={onReject} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reject Seventh' }));
  expect(onReject).not.toHaveBeenCalled(); // first click only asks
  expect(screen.getByRole('button', { name: 'Confirm reject Seventh' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Reject Eighth' })).toBeTruthy(); // other cards are unaffected
  fireEvent.click(screen.getByRole('button', { name: 'Confirm reject Seventh' }));
  expect(onReject).toHaveBeenCalledWith([7]);
  expect(onOpen).not.toHaveBeenCalled();
  await act(async () => {});
});

test('the Reject confirmation times out, and the buttons are disabled while one is in flight', async () => {
  vi.useFakeTimers();
  let resolve;
  const onReject = vi.fn(() => new Promise((r) => { resolve = r; }));
  render(<JiraLane tickets={[T(9, 'Ninth'), T(10, 'Tenth')]} onOpen={() => {}} onAccept={() => {}} onReject={onReject} />);
  fireEvent.click(screen.getByRole('button', { name: 'Reject Ninth' }));
  act(() => { vi.advanceTimersByTime(4100); });
  expect(screen.getByRole('button', { name: 'Reject Ninth' })).toBeTruthy(); // back to the first state
  fireEvent.click(screen.getByRole('button', { name: 'Reject Ninth' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm reject Ninth' }));
  expect(screen.getByRole('button', { name: 'Accept all' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Reject Tenth' }).disabled).toBe(true);
  await act(async () => { resolve(); });
  vi.useRealTimers();
});
