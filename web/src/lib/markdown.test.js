// web/src/lib/markdown.test.js
import { parse, inlines, plain } from './markdown.js';

const text = (t) => ({ type: 'text', text: t });
const para = (...children) => ({ type: 'paragraph', children });

test('paragraphs split on blank lines; single newlines become breaks', () => {
  expect(parse('one\ntwo\n\nthree')).toEqual([para(text('one'), { type: 'break' }, text('two')), para(text('three'))]);
  expect(parse('')).toEqual([]);
  expect(parse('  \n\n')).toEqual([]);
  expect(parse('a\r\nb')).toEqual([para(text('a'), { type: 'break' }, text('b'))]);
});

test('headings', () => {
  expect(parse('## Business Value\ntext')).toEqual([{ type: 'heading', level: 2, children: [text('Business Value')] }, para(text('text'))]);
  expect(parse('####### seven')).toEqual([para(text('####### seven'))]);
  expect(parse('#nospace')).toEqual([para(text('#nospace'))]);
});

test('inline: bold, italic, code, links, bare urls, escapes', () => {
  expect(inlines('**b** and __b2__')).toEqual([{ type: 'strong', children: [text('b')] }, text(' and '), { type: 'strong', children: [text('b2')] }]);
  expect(inlines('*i* and _i2_')).toEqual([{ type: 'em', children: [text('i')] }, text(' and '), { type: 'em', children: [text('i2')] }]);
  expect(inlines('`20261111-1338` and ``a`b``')).toEqual([{ type: 'code', text: '20261111-1338' }, text(' and '), { type: 'code', text: 'a`b' }]);
  expect(inlines('[AE-75 spike](https://accelins.atlassian.net/browse/AE-75)')).toEqual([{ type: 'link', href: 'https://accelins.atlassian.net/browse/AE-75', children: [text('AE-75 spike')] }]);
  expect(inlines('see https://example.com/a. ok')).toEqual([text('see '), { type: 'link', href: 'https://example.com/a', children: [text('https://example.com/a')] }, text('. ok')]);
  expect(inlines('**bold *with em* inside**')).toEqual([{ type: 'strong', children: [text('bold '), { type: 'em', children: [text('with em')] }, text(' inside')] }]);
  expect(inlines('\\*not em\\*')).toEqual([text('*not em*')]);
});

test('inline: markers that do not close, snake_case and arithmetic stay literal', () => {
  expect(inlines('**open')).toEqual([text('**open')]);
  expect(inlines('member_master_id and 2 * 3 * 4')).toEqual([text('member_master_id and 2 * 3 * 4')]);
  expect(inlines('code `inside **not bold**` here')).toEqual([text('code '), { type: 'code', text: 'inside **not bold**' }, text(' here')]);
  expect(inlines('[x](javascript:nope)')).toEqual([{ type: 'link', href: 'javascript:nope', children: [text('x')] }]); // the renderer decides what is safe
});

test('lists: bullets, numbers with a start, nesting, task items, a following paragraph', () => {
  expect(parse('- one\n- two\n  - nested\n\nafter')).toEqual([
    { type: 'list', ordered: false, start: 1, items: [
      { checked: null, children: [para(text('one'))] },
      { checked: null, children: [para(text('two')), { type: 'list', ordered: false, start: 1, items: [{ checked: null, children: [para(text('nested'))] }] }] },
    ] },
    para(text('after')),
  ]);
  expect(parse('3. c\n4. d')).toEqual([{ type: 'list', ordered: true, start: 3, items: [{ checked: null, children: [para(text('c'))] }, { checked: null, children: [para(text('d'))] }] }]);
  expect(parse('1. a\n  - b')).toEqual([{ type: 'list', ordered: true, start: 1, items: [{ checked: null, children: [para(text('a')), { type: 'list', ordered: false, start: 1, items: [{ checked: null, children: [para(text('b'))] }] }] }] }]);
  expect(parse('- [ ] todo\n- [x] done')).toEqual([{ type: 'list', ordered: false, start: 1, items: [{ checked: false, children: [para(text('todo'))] }, { checked: true, children: [para(text('done'))] }] }]);
  expect(parse('- a\n1. b')).toEqual([
    { type: 'list', ordered: false, start: 1, items: [{ checked: null, children: [para(text('a'))] }] },
    { type: 'list', ordered: true, start: 1, items: [{ checked: null, children: [para(text('b'))] }] },
  ]);
  expect(parse('- a\n  continued')).toEqual([{ type: 'list', ordered: false, start: 1, items: [{ checked: null, children: [para(text('a'), { type: 'break' }, text('continued'))] }] }]);
});

test('fenced code, quotes and rules', () => {
  expect(parse('```sql\nselect 1;\n**x**\n```\nafter')).toEqual([{ type: 'code', lang: 'sql', text: 'select 1;\n**x**' }, para(text('after'))]);
  expect(parse('```\nunterminated')).toEqual([{ type: 'code', lang: '', text: 'unterminated' }]);
  expect(parse('> quoted\n> **line**')).toEqual([{ type: 'quote', children: [para(text('quoted'), { type: 'break' }, { type: 'strong', children: [text('line')] })] }]);
  expect(parse('---\n* * *')).toEqual([{ type: 'rule' }, { type: 'rule' }]);
});

test('tables: header + separator, extra separators ignored, escaped pipes, ragged rows', () => {
  expect(parse('| **Item** | N/A |\n| --- | --- |\n| **Priority** | P2 |\n| --- | --- |\n| Gen | Gen1 \\| Gen2 |')).toEqual([{
    type: 'table',
    header: [[{ type: 'strong', children: [text('Item')] }], [text('N/A')]],
    rows: [[[{ type: 'strong', children: [text('Priority')] }], [text('P2')]], [[text('Gen')], [text('Gen1 | Gen2')]]],
  }]);
  expect(parse('a | b\n---|---\n1 | 2')).toEqual([{ type: 'table', header: [[text('a')], [text('b')]], rows: [[[text('1')], [text('2')]]] }]);
  expect(parse('a | b\n1 | 2')).toEqual([para(text('a | b'), { type: 'break' }, text('1 | 2'))]); // no separator: not a table
  expect(parse('| a |\n| --- |\n| 1 |\n\nafter')).toEqual([{ type: 'table', header: [[text('a')]], rows: [[[text('1')]]] }, para(text('after'))]);
});

test('plain flattens to one line without markers', () => {
  expect(plain('## Head\n\n- **merge** it\n- `x`\n\n| a | b |\n| --- | --- |\n| 1 | 2 |')).toBe('Head merge it x a b 1 2');
  expect(plain('line one\nline two')).toBe('line one line two');
  expect(plain('')).toBe('');
});

test('a table right after a paragraph line starts a table', () => {
  expect(parse('Summary:\n| a | b |\n| --- | --- |\n| 1 | 2 |')).toEqual([
    para(text('Summary:')),
    { type: 'table', header: [[text('a')], [text('b')]], rows: [[[text('1')], [text('2')]]] },
  ]);
});

test('a numbered line breaks a paragraph only when it starts at 1', () => {
  expect(parse('Released in\n2026. Next we')).toEqual([para(text('Released in'), { type: 'break' }, text('2026. Next we'))]);
  expect(parse('Steps:\n1. a')).toEqual([para(text('Steps:')), { type: 'list', ordered: true, start: 1, items: [{ checked: null, children: [para(text('a'))] }] }]);
  expect(parse('Notes:\n- a')).toEqual([para(text('Notes:')), { type: 'list', ordered: false, start: 1, items: [{ checked: null, children: [para(text('a'))] }] }]);
});

test('blank lines between sibling items keep one list', () => {
  const item = (t) => ({ checked: null, children: [para(text(t))] });
  expect(parse('- a\n\n- b')).toEqual([{ type: 'list', ordered: false, start: 1, items: [item('a'), item('b')] }]);
  expect(parse('1. a\n\n2. b')).toEqual([{ type: 'list', ordered: true, start: 1, items: [item('a'), item('b')] }]);
  expect(parse('- a\n\n1. b')).toEqual([
    { type: 'list', ordered: false, start: 1, items: [item('a')] },
    { type: 'list', ordered: true, start: 1, items: [item('b')] },
  ]);
});

test('deep nesting is capped instead of overflowing the stack', () => {
  expect(Array.isArray(parse('- '.repeat(3000) + 'x'))).toBe(true);
  expect(Array.isArray(parse('>'.repeat(6000) + 'x'))).toBe(true);
});

test('link text never holds another link', () => {
  expect(inlines('[see https://inner.x](https://outer.y)')).toEqual([{ type: 'link', href: 'https://outer.y', children: [text('see https://inner.x')] }]);
});

const fast = (src) => { const t = performance.now(); parse(src); return performance.now() - t; };

test('unclosed link and bold runs stay linear', () => {
  for (const piece of ['[a](', '**a ', '__a ', '[a']) expect(fast(piece.repeat(20000))).toBeLessThan(300);
});

test('headings: long space runs parse fast; a trailing # that is part of a word stays', () => {
  expect(fast('# a' + ' '.repeat(10000) + 'b')).toBeLessThan(50);
  expect(parse('## Notes on C#')).toEqual([{ type: 'heading', level: 2, children: [text('Notes on C#')] }]);
  expect(parse('## closed ##')).toEqual([{ type: 'heading', level: 2, children: [text('closed')] }]);
});

test('fences: info strings with spaces, longer openers, inline triple backticks are not fences, tilde fences', () => {
  expect(parse('```js title\ncode\n```\nafter')).toEqual([{ type: 'code', lang: 'js', text: 'code' }, para(text('after'))]);
  expect(parse('````\n```\nx\n````')).toEqual([{ type: 'code', lang: '', text: '```\nx' }]);
  expect(parse('```foo```')[0].type).toBe('paragraph');
  expect(parse('~~~\na\n~~~')).toEqual([{ type: 'code', lang: '', text: 'a' }]);
});

test('table separators must match the header cell count; a list line is never a table header', () => {
  expect(parse('a|b\n-|-')[0].type).toBe('table');
  expect(parse('a|b|c\n-|-')).toEqual([para(text('a|b|c'), { type: 'break' }, text('-|-'))]);
  expect(parse('- a | b\n--|--')[0].type).toBe('list');
});

test('rules: a long "- " run parses fast', () => {
  expect(fast('- '.repeat(20000) + 'x')).toBeLessThan(50);
  expect(parse(' - - -')).toEqual([{ type: 'rule' }]);
});

test('list items: extra spaces after the marker set the text column; 1) markers; a quote holding a list', () => {
  expect(parse('-   a\n    b')).toEqual([{ type: 'list', ordered: false, start: 1, items: [{ checked: null, children: [para(text('a'), { type: 'break' }, text('b'))] }] }]);
  expect(parse('1) a\n2) b')).toEqual([{ type: 'list', ordered: true, start: 1, items: [{ checked: null, children: [para(text('a'))] }, { checked: null, children: [para(text('b'))] }] }]);
  expect(parse('> - a\n> - b')).toEqual([{ type: 'quote', children: [{ type: 'list', ordered: false, start: 1, items: [{ checked: null, children: [para(text('a'))] }, { checked: null, children: [para(text('b'))] }] }] }]);
});

test('[url](url) is one link', () => {
  expect(inlines('[https://a.b](https://a.b)')).toEqual([{ type: 'link', href: 'https://a.b', children: [text('https://a.b')] }]);
});
