// web/src/pages/board/Column.test.jsx
import { render, screen, fireEvent, act } from '@testing-library/react';
import Column from './Column.jsx';

const T = (id, title, extra = {}) => ({ id, title, area: 'work', priority: 2, status: 'done', tags: [], links: [], ...extra });
const noop = () => {};

test('the Done header offers Archive all; the first click shows the count, the second sends exactly those ids', () => {
  const onArchiveAll = vi.fn();
  render(<Column status="done" tickets={[T(1, 'One'), T(2, 'Two'), T(3, 'Three', { archived: true })]} onDrop={noop} onOpen={noop} onArchiveAll={onArchiveAll} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive all' }));
  expect(onArchiveAll).not.toHaveBeenCalled(); // first click only asks
  fireEvent.click(screen.getByRole('button', { name: 'Confirm archive 2' })); // the archived card is not counted
  expect(onArchiveAll).toHaveBeenCalledWith([1, 2]);
  expect(screen.getByRole('button', { name: 'Archive all' })).toBeTruthy(); // back to the first state
});

test('the ids confirmed are the ones that were counted, even if the board reloads in between', () => {
  const onArchiveAll = vi.fn();
  const props = { status: 'done', onDrop: noop, onOpen: noop, onArchiveAll };
  const { rerender } = render(<Column {...props} tickets={[T(1, 'One')]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive all' }));
  rerender(<Column {...props} tickets={[T(1, 'One'), T(2, 'Two')]} />); // a new card arrived
  fireEvent.click(screen.getByRole('button', { name: 'Confirm archive 1' }));
  expect(onArchiveAll).toHaveBeenCalledWith([1]);
});

test('a card filtered out between the two clicks is not archived', () => {
  const onArchiveAll = vi.fn();
  const props = { status: 'done', onDrop: noop, onOpen: noop, onArchiveAll };
  const { rerender } = render(<Column {...props} tickets={[T(1, 'One'), T(2, 'Two')]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive all' }));
  rerender(<Column {...props} tickets={[T(2, 'Two')]} />); // a filter now hides card 1
  fireEvent.click(screen.getByRole('button', { name: 'Confirm archive 2' }));
  expect(onArchiveAll).toHaveBeenCalledWith([2]);
});

test('the confirmation lapses after four seconds without sending anything', () => {
  vi.useFakeTimers();
  const onArchiveAll = vi.fn();
  render(<Column status="done" tickets={[T(1, 'One')]} onDrop={noop} onOpen={noop} onArchiveAll={onArchiveAll} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive all' }));
  act(() => { vi.advanceTimersByTime(4100); });
  expect(screen.getByRole('button', { name: 'Archive all' })).toBeTruthy();
  expect(onArchiveAll).not.toHaveBeenCalled();
  vi.useRealTimers();
});

test('there is no Archive all on other columns, with nothing to archive, or without a handler', () => {
  const { unmount } = render(<Column status="in_review" tickets={[T(1, 'One', { status: 'in_review' })]} onDrop={noop} onOpen={noop} onArchiveAll={noop} />);
  expect(screen.queryByRole('button', { name: 'Archive all' })).toBeNull();
  unmount();
  const second = render(<Column status="done" tickets={[T(1, 'One', { archived: true })]} onDrop={noop} onOpen={noop} onArchiveAll={noop} />);
  expect(screen.queryByRole('button', { name: 'Archive all' })).toBeNull(); // only archived cards left
  second.unmount();
  render(<Column status="done" tickets={[T(1, 'One')]} onDrop={noop} onOpen={noop} />);
  expect(screen.queryByRole('button', { name: 'Archive all' })).toBeNull();
});

test('each Done card gets its own Archive button from the column', () => {
  const onArchive = vi.fn();
  render(<Column status="done" tickets={[T(1, 'One'), T(2, 'Two')]} onDrop={noop} onOpen={noop} onArchive={onArchive} onArchiveAll={noop} />);
  fireEvent.click(screen.getByRole('button', { name: 'Archive Two' }));
  expect(onArchive).toHaveBeenCalledWith(2);
});
