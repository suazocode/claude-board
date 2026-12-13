// web/src/pages/board/Card.fable.test.jsx
import { render, screen } from '@testing-library/react';
import Card from './Card.jsx';

const t = { id: 5, title: 'Fix it', area: 'work', priority: 2, status: 'in_review' };

test('a ticket with a pending Fable request shows a badge; one without shows nothing, not even a stray 0', () => {
  const { unmount } = render(<Card ticket={{ ...t, fable_pending: 1 }} onOpen={() => {}} />);
  expect(screen.getByText('Fable request').getAttribute('title')).toBe('an agent asked to use Fable: open the ticket to decide');
  unmount();
  const absent = render(<Card ticket={t} onOpen={() => {}} />);
  const plain = absent.container.textContent;
  absent.unmount();
  const none = render(<Card ticket={{ ...t, fable_pending: 0 }} onOpen={() => {}} />);
  expect(screen.queryByText('Fable request')).toBeNull();
  expect(none.container.textContent).toBe(plain);
});
