// web/src/pages/board/Card.subtasks.test.jsx
import { render, screen } from '@testing-library/react';
import Card from './Card.jsx';

const t = { id: 5, title: 'Fix it', area: 'work', priority: 2, status: 'in_progress' };

test('a parent shows its progress under the title; a subtask says whose it is; a plain ticket shows neither', () => {
  const { unmount } = render(<Card ticket={{ ...t, subtask_counts: { total: 5, done: 2, running: 3, queued: 1 } }} onOpen={() => {}} />);
  expect(screen.getByText('2/5 done, 3 running, 1 waiting')).toBeTruthy();
  unmount();
  const second = render(<Card ticket={{ ...t, subtask_counts: { total: 2, done: 2, running: 0, queued: 0 } }} onOpen={() => {}} />);
  expect(screen.getByText('2/2 done')).toBeTruthy();
  second.unmount();
  const third = render(<Card ticket={{ ...t, parent_id: 9 }} onOpen={() => {}} />);
  expect(screen.getByText('Subtask of #9')).toBeTruthy();
  third.unmount();
  const plain = render(<Card ticket={{ ...t, subtask_counts: null, parent_id: null }} onOpen={() => {}} />);
  expect(screen.queryByText(/done/)).toBeNull();
  expect(screen.queryByText(/Subtask of/)).toBeNull();
  expect(plain.container.textContent).not.toMatch(/null|^0|0$/);
});
