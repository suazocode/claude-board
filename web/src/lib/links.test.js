import { inferKind, safeHref, checksText, reviewText } from './links.js';
import { setJiraBase } from './jira.js';

afterEach(() => setJiraBase('https://accelins.atlassian.net'));

test('inferKind mirrors the server rules, only to preselect the kind', () => {
  const cases = [
    ['https://github.com/a/b/pull/9', 'pr'], ['github.com/a/b/pull/9/files', 'pr'], ['https://github.com/a/b/issues/9', 'url'],
    ['AC-93186', 'jira'], ['ac-1', 'jira'], ['https://accelins.atlassian.net/browse/AC-5', 'jira'], ['https://other.atlassian.net/browse/AC-5', 'url'],
    ['https://accelins.atlassian.net/wiki/spaces/PT1/pages/1', 'doc'], ['https://docs.google.com/document/d/x', 'doc'], ['https://acme.sharepoint.com/x', 'doc'], ['https://miro.com/app/board/x', 'doc'], ['https://www.notion.so/x', 'doc'],
    ['/Users/chris/notes.md', 'file'], ['~/x.md', 'file'], ['file:///Users/chris/a.txt', 'file'],
    ['https://example.com/a', 'url'], ['example.com/a', 'url'],
    ['dbt build, 12 unit tests', ''], ['javascript:alert(1)', ''], ['', ''], ['   ', ''],
  ];
  for (const [input, kind] of cases) expect(inferKind(input), input).toBe(kind);
});

test('inferKind uses the configured Jira site for browse URLs', () => {
  setJiraBase('https://acme.atlassian.net');
  expect(inferKind('https://acme.atlassian.net/browse/AC-5')).toBe('jira');
  expect(inferKind('https://accelins.atlassian.net/browse/AC-5')).toBe('url');
});

test('safeHref returns a link only for http and https', () => {
  expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
  expect(safeHref('http://example.com')).toBe('http://example.com/');
  for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', '/Users/x', 'dbt build', '', null, undefined, ' javascript:alert(1)']) expect(safeHref(bad), String(bad)).toBe('');
});

test('checksText and reviewText say it in words', () => {
  expect(checksText({ pass: 3, fail: 1, pending: 0 })).toBe('3 passing, 1 failing');
  expect(checksText({ pass: 2, fail: 0, pending: 1 })).toBe('2 passing, 1 pending');
  expect(checksText({ pass: 0, fail: 0, pending: 0 })).toBe('');
  expect(checksText(undefined)).toBe('');
  expect(reviewText('APPROVED')).toBe('approved');
  expect(reviewText('CHANGES_REQUESTED')).toBe('changes requested');
  expect(reviewText('REVIEW_REQUIRED')).toBe('review required');
  expect(reviewText('')).toBe('');
});
