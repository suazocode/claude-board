// web/src/pages/home/TaskCard.fable.test.jsx
import { render, screen } from '@testing-library/react';
import TaskCard from './TaskCard.jsx';

const base = { id: 2, title: 'Buildings count', status: 'in_review', priority: 2, due_date: '', due_state: 'none', agent_name: 'Engineer', agent_emoji: '', update_text: '', next_steps: '', update_source: '', update_at: '', recap_structured: true, jira_key: '', running_run_id: null, watching: 0, links: [], last_run_at: null, last_run_cost: null };

test('a Home task with a pending Fable request shows the badge; without one it does not', () => {
  const { unmount } = render(<TaskCard task={{ ...base, fable_pending: 1 }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.getByText('Fable request')).toBeTruthy();
  unmount();
  render(<TaskCard task={{ ...base, fable_pending: 0 }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect(screen.queryByText('Fable request')).toBeNull();
});
