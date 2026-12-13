import { render, screen, fireEvent } from '@testing-library/react';
import SlackList from './SlackList.jsx';

const NOW = Date.parse('2026-11-11T12:00:00Z');
beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ['Date'] }); });
afterEach(() => vi.useRealTimers());
const items = [
  { channel: 'C9', ts: '1.1', kind: 'mention', author_name: 'natalie', channel_name: 'data-platform', text: 'Can you confirm?', permalink: 'https://acme.slack.com/archives/C9/p1', posted_at: '2026-11-11 11:20:00' },
  { channel: 'C1', ts: '2.2', kind: 'mention', author_name: 'ben', channel_name: 'exposure-squad', text: 'ready?', permalink: '', posted_at: '2026-11-11 09:00:00' },
];

test('lists messages with where and age, Open in Slack only when there is a permalink, Done dismisses', () => {
  const onDismiss = vi.fn();
  render(<SlackList slack={{ configured: true, user: { id: 'U1', name: 'chris' }, fetched_at: '2026-11-11 11:58:00', last_error: '', items }} onDismiss={onDismiss} onRefresh={() => {}} />);
  expect(screen.getByText('Slack · 2 to address')).toBeTruthy();
  expect(screen.getByText('natalie · #data-platform · 40m ago')).toBeTruthy();
  expect(screen.queryByText(/\bDM\b/)).toBeNull();
  expect(screen.getByText('ben · #exposure-squad · 3h ago')).toBeTruthy();
  const links = screen.getAllByText('Open in Slack');
  expect(links.length).toBe(1);
  expect(links[0].getAttribute('href')).toBe('https://acme.slack.com/archives/C9/p1');
  expect(links[0].getAttribute('target')).toBe('_blank');
  fireEvent.click(screen.getAllByText('Done')[1]);
  expect(onDismiss).toHaveBeenCalledWith('C1', '2.2');
  expect(screen.getByText('fetched 2m ago')).toBeTruthy();
});

test('not configured, error and empty states; Refresh calls back', () => {
  const onRefresh = vi.fn();
  const { rerender } = render(<SlackList slack={{ configured: false, user: null, fetched_at: null, last_error: '', items: [] }} onDismiss={() => {}} onRefresh={onRefresh} />);
  expect(screen.getByText('Connect Slack in Settings to see Slack mentions in channels waiting for a reply.')).toBeTruthy();
  rerender(<SlackList slack={{ configured: true, user: null, fetched_at: '2026-11-11 11:00:00', last_error: 'slack: invalid_auth', items: [] }} onDismiss={() => {}} onRefresh={onRefresh} />);
  expect(screen.getByText('slack: invalid_auth')).toBeTruthy();
  expect(screen.getByText('Nothing to address')).toBeTruthy();
  fireEvent.click(screen.getByText('Refresh'));
  expect(onRefresh).toHaveBeenCalled();
});

test('through Claude: says so, and tells you to press Refresh before the first check', () => {
  render(<SlackList slack={{ configured: true, source: 'claude', user: null, fetched_at: null, last_error: '', items: [] }} onDismiss={() => {}} onRefresh={() => {}} />);
  expect(screen.getByText('via Claude')).toBeTruthy();
  expect(screen.getByText(/Not checked yet. Press Refresh/)).toBeTruthy();
});

test('a row without a channel name still reads as a channel, never as a DM', () => {
  render(<SlackList slack={{ configured: true, user: null, fetched_at: null, last_error: '', items: [{ ...items[1], channel_name: '' }] }} onDismiss={() => {}} onRefresh={() => {}} />);
  expect(screen.getByText('ben · #channel · 3h ago')).toBeTruthy();
  expect(screen.queryByText(/\bDM\b/)).toBeNull();
});

test('a stray "off" source no longer has its own message: it reads like any unconfigured Slack', () => {
  render(<SlackList slack={{ configured: false, source: 'off', user: null, fetched_at: null, last_error: '', items: [] }} onDismiss={() => {}} onRefresh={() => {}} />);
  expect(screen.queryByText(/turned off/)).toBeNull();
  expect(screen.getByText('Connect Slack in Settings to see Slack mentions in channels waiting for a reply.')).toBeTruthy();
  expect(screen.queryByText(/DM|direct message/i)).toBeNull();
  expect(screen.queryByText('Refresh')).toBeNull();
});
