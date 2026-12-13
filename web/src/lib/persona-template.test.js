import { HEADINGS, TEMPLATE, templateFor, missingHeadings, withoutGuidance } from './persona-template.js';

test('the template carries all five headings and nothing is missing from it', () => {
  expect(HEADINGS).toHaveLength(5);
  expect(missingHeadings(TEMPLATE)).toEqual([]);
});

test('templateFor builds only the sections asked for', () => {
  expect(templateFor(['Done means'])).toBe('## Done means\n<The evidence you need before you say you are finished.>\n');
});

test('missingHeadings tells a half-written persona what is left', () => {
  expect(missingHeadings('## Mission\nx\n## Hard rules\ny')).toEqual(['How you work', 'Done means', 'Hand-off']);
});

test('withoutGuidance blanks an untouched template and keeps what was written', () => {
  expect(withoutGuidance(TEMPLATE)).toBe('');
  expect(withoutGuidance('## Mission\nBuild.\n\n## Hard rules\n<Things you never do.>\n')).toBe('## Mission\nBuild.\n\n## Hard rules\n');
});
