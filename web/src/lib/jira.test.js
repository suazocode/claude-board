import { setJiraBase, jiraUrl } from './jira.js';

afterEach(() => setJiraBase('https://accelins.atlassian.net'));

test('defaults to the Accelerant site', () => {
  expect(jiraUrl('AC-89751')).toBe('https://accelins.atlassian.net/browse/AC-89751');
});

test('a configured base is used, trailing slash dropped, key upper-cased', () => {
  setJiraBase('https://x.atlassian.net/');
  expect(jiraUrl('ac-1')).toBe('https://x.atlassian.net/browse/AC-1');
});

test('blank base or an odd key gives no URL', () => {
  expect(jiraUrl('nope')).toBe('');
  setJiraBase('');
  expect(jiraUrl('AC-1')).toBe('');
});
