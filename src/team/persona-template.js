// The five headings every starter persona uses, and the template the agent editor inserts.
// Mirrored in web/src/lib/persona-template.js (the browser cannot import from src/); test/persona-template.test.js fails if they differ.
export const HEADINGS = ['Mission', 'How you work', 'Hard rules', 'Done means', 'Hand-off'];

const GUIDE = {
  'Mission': '<What you are for, in one or two sentences, and what you are not for.>',
  'How you work': '<The steps you follow, in the order you follow them.>',
  'Hard rules': '<Things you never do.>',
  'Done means': '<The evidence you need before you say you are finished.>',
  'Hand-off': '<The exact shape of your reply.>',
};

const escapeRe = (s) => s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');

// The template text for the given headings (default all five), each heading followed by its guidance line.
export function templateFor(headings = HEADINGS) {
  return `${headings.map((h) => `## ${h}\n${GUIDE[h]}`).join('\n\n')}\n`;
}

export const TEMPLATE = templateFor();

// The headings the text lacks. A heading counts only as a whole line "## Heading" (case and spacing ignored).
export function missingHeadings(text) {
  const t = String(text ?? '');
  return HEADINGS.filter((h) => !new RegExp(`^##[ \\t]+${escapeRe(h)}[ \\t]*$`, 'mi').test(t));
}

// The text without the template's own guidance lines (a line is dropped only when it is exactly one of them). Text that is
// nothing but headings and guidance, an untouched template, becomes blank, so placeholder lines never reach a run.
export function withoutGuidance(text) {
  const guides = new Set(Object.values(GUIDE));
  const out = String(text ?? '').split('\n').filter((l) => !guides.has(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\s+/, '');
  return out.split('\n').some((l) => l.trim() && !/^##[ \t]+/.test(l)) ? out : '';
}
