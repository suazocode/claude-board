import { render, screen, fireEvent } from '@testing-library/react';
import LinkChips from './LinkChips.jsx';

const pr = (state, n = 1) => ({ kind: 'pr', ref: `https://github.com/a/b/pull/${n}`, label: `Title ${n}`, state });
const test_ = (state, ref = 'https://ci.example.com/run/1') => ({ kind: 'test', ref, label: '', state });
const doc = { kind: 'doc', ref: 'https://docs.google.com/document/d/1', label: 'Spec', state: '' };

test('shows PR chips first, then tests, then the rest, at most two, then +n', () => {
  render(<LinkChips links={[doc, test_('fail'), pr('open'), pr('merged', 2)]} />);
  const chips = screen.getAllByTestId('link-chip');
  expect(chips.map((c) => c.textContent.replace('↗', ''))).toEqual(['PR open', 'PR merged']);
  expect(screen.getByText('+2')).toBeTruthy();
});

test('tests come after PRs; a PR plus a test fits in two', () => {
  render(<LinkChips links={[test_('pass'), pr('draft')]} />);
  expect(screen.getAllByTestId('link-chip').map((c) => c.textContent.replace('↗', ''))).toEqual(['PR draft', 'tests pass']);
  expect(screen.queryByText(/^\+/)).toBeNull();
});

test('state tones: open green, draft grey, merged purple, closed red; pass green, fail red, pending amber', () => {
  const tone = (l) => { const { unmount } = render(<LinkChips links={[l]} />); const c = screen.getByTestId('link-chip').className; unmount(); return c; };
  expect(tone(pr('open'))).toMatch(/text-done/);
  expect(tone(pr('draft'))).toMatch(/text-muted/);
  expect(tone(pr('merged'))).toMatch(/purple/);
  expect(tone(pr('closed'))).toMatch(/text-p1/);
  expect(tone(test_('pass'))).toMatch(/text-done/);
  expect(tone(test_('fail'))).toMatch(/text-p1/);
  expect(tone(test_('pending'))).toMatch(/text-warn/);
});

test('a PR chip is a new-tab link with a title and clicking it does not reach the card', () => {
  const onCard = vi.fn();
  render(<div onClick={onCard}><LinkChips links={[pr('open')]} /></div>);
  const a = screen.getByTestId('link-chip');
  expect(a.tagName).toBe('A');
  expect(a.getAttribute('href')).toBe('https://github.com/a/b/pull/1');
  expect(a.getAttribute('target')).toBe('_blank');
  expect(a.getAttribute('rel')).toBe('noreferrer');
  expect(a.getAttribute('title')).toBe('PR open · Title 1');
  fireEvent.click(a);
  expect(onCard).not.toHaveBeenCalled();
});

test('file chips and non-http refs are not links, and a javascript: ref never becomes an href', () => {
  render(<LinkChips links={[{ kind: 'file', ref: '/Users/chris/a.md', label: '', state: '' }, { kind: 'url', ref: 'javascript:alert(1)', label: '', state: '' }, test_('pass', 'dbt build')]} max={3} />);
  const chips = screen.getAllByTestId('link-chip');
  expect(chips.length).toBe(3);
  for (const c of chips) { expect(c.tagName).toBe('SPAN'); expect(c.getAttribute('href')).toBeNull(); }
});

test('nothing renders without links', () => {
  const { container } = render(<LinkChips links={[]} />);
  expect(container.textContent).toBe('');
  const again = render(<LinkChips />);
  expect(again.container.textContent).toBe('');
});
