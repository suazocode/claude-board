import { render, screen, fireEvent } from '@testing-library/react';
import JiraLink from './JiraLink.jsx';
import { setJiraBase } from '../lib/jira.js';

afterEach(() => setJiraBase('https://accelins.atlassian.net'));

test('renders a new-tab link to the issue that does not bubble clicks', () => {
  const onParent = vi.fn();
  render(<div onClick={onParent}><JiraLink jiraKey="AC-89751" /></div>);
  const a = screen.getByText(/AC-89751/).closest('a');
  expect(a.getAttribute('href')).toBe('https://accelins.atlassian.net/browse/AC-89751');
  expect(a.getAttribute('target')).toBe('_blank');
  expect(a.getAttribute('rel')).toBe('noreferrer');
  fireEvent.click(a);
  expect(onParent).not.toHaveBeenCalled();
});

test('with links off it shows the key without a link', () => {
  setJiraBase('');
  render(<JiraLink jiraKey="AC-1" />);
  expect(screen.getByText('AC-1').closest('a')).toBeNull();
});
