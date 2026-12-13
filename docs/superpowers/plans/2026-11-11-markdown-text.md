# Markdown ticket text — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ticket text (body, update, next steps, comments, the Jira comment) is markdown and is shown rendered everywhere it is read; the drawer renders by default and swaps to a textarea on click.

**Architecture:** A dependency-free parser (`web/src/lib/markdown.js`) builds a small tree; a `Markdown` component turns it into React elements with no `dangerouslySetInnerHTML`. Storage, API and the prompt builder are untouched. The ADF walker starts emitting pipe tables with a separator so Jira tables render.

**Tech Stack:** React 19, Vitest 5 + jsdom + Testing Library (`rtk proxy npm run web:test`), Tailwind 4 (`.md` rules in `web/src/styles.css`), `node:test` for the one server change (`rtk proxy node --no-warnings --test "test/*.test.js"`).

Spec: `docs/superpowers/specs/2026-11-11-markdown-text-design.md`. Branch: `feat/markdown-text` off `main` (7e4e281).

Conventions for every task: tests first, run them red, implement, run green, one commit per task with the message given and the trailer `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`. The rtk hook swallows test summaries, so run tests through `rtk proxy …` exactly as written. Node tests: `node:sqlite` is not involved here. Vitest pins `TZ=Europe/London`.

Task order: 1 and 3 are independent (may run in parallel); 2 needs 1; 4 and 5 need 2 and touch disjoint files (may run in parallel).

---

### Task 1: the parser (`web/src/lib/markdown.js`)

**Files:**
- Create: `web/src/lib/markdown.js`
- Test: `web/src/lib/markdown.test.js`

Tree shape (plain objects, no DOM):

- Blocks: `{type:'heading', level, children}` · `{type:'paragraph', children}` · `{type:'code', lang, text}` · `{type:'quote', children: blocks}` · `{type:'list', ordered, start, items:[{checked: null|true|false, children: blocks}]}` · `{type:'rule'}` · `{type:'table', header: inline[][], rows: inline[][][]}`
- Inlines: `{type:'text', text}` · `{type:'strong', children}` · `{type:'em', children}` · `{type:'code', text}` · `{type:'link', href, children}` · `{type:'break'}`

- [ ] **Step 1: Write the failing tests**

```js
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
```

- [ ] **Step 2: Run to see them fail**

Run: `rtk proxy npm run web:test -- src/lib/markdown.test.js`
Expected: FAIL (module not found).

- [ ] **Step 3: Write the parser**

```js
// web/src/lib/markdown.js
// A small markdown reader for ticket text. parse() returns a tree of plain objects; nothing here touches the DOM,
// so the renderer never has to trust a string of HTML. Covers what ticket text actually contains (see the spec):
// headings, paragraphs with line breaks, bold/italic/code/links, nested lists with task items, fences, quotes,
// rules and pipe tables. Anything else is a paragraph; markers that do not close stay literal.

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*(\S*)\s*$/;
const CLOSE = /^ {0,3}(`{3,}|~{3,})\s*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;

const isBlank = (l) => !l.trim();
const indentOf = (l) => l.match(/^\s*/)[0].length;
// A table separator: only pipes, dashes, colons and spaces, with at least one pipe and one dash ("| --- | --- |", "---|---").
const isSep = (l) => /^[\s|:-]+$/.test(l) && l.includes('|') && l.includes('-');
const startsBlock = (l) => FENCE.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || ITEM.test(l);
// Cells of "| a | b |" or "a | b"; "\|" is a literal pipe inside a cell.
const splitRow = (l) => l.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

export function parse(src) {
  return blocks(String(src ?? '').replace(/\r\n?/g, '\n').split('\n'));
}

function blocks(lines) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (isBlank(line)) { i += 1; continue; }
    if ((m = line.match(FENCE))) {
      const fence = m[1][0];
      const body = [];
      i += 1;
      while (i < lines.length && !(CLOSE.test(lines[i]) && lines[i].trim()[0] === fence)) { body.push(lines[i]); i += 1; }
      i += 1; // the closing fence, or one past the end when it never closes
      out.push({ type: 'code', lang: m[2], text: body.join('\n') });
      continue;
    }
    if ((m = line.match(HEADING))) { out.push({ type: 'heading', level: m[1].length, children: inlines(m[2]) }); i += 1; continue; }
    if (RULE.test(line)) { out.push({ type: 'rule' }); i += 1; continue; }
    if (line.includes('|') && i + 1 < lines.length && isSep(lines[i + 1])) {
      const header = splitRow(line).map(inlines);
      const rows = [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) {
        if (!isSep(lines[i])) rows.push(splitRow(lines[i]).map(inlines));
        i += 1;
      }
      out.push({ type: 'table', header, rows });
      continue;
    }
    if (QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) { inner.push(lines[i].replace(/^ {0,3}> ?/, '')); i += 1; }
      out.push({ type: 'quote', children: blocks(inner) });
      continue;
    }
    if (ITEM.test(line)) { const r = list(lines, i); out.push(r.node); i = r.next; continue; }
    const para = [line];
    i += 1;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i])) { para.push(lines[i]); i += 1; }
    out.push({ type: 'paragraph', children: inlines(para.join('\n')) });
  }
  return out;
}

// One list: items at the same indent with the same marker kind. An item owns every following line indented to its
// text column (a nested list, a continuation), and blank lines only when more such lines follow.
function list(lines, start) {
  const first = lines[start].match(ITEM);
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const m = lines[i].match(ITEM);
    if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
    const column = indent + m[2].length + 1;
    const body = [m[3]];
    i += 1;
    while (i < lines.length) {
      const l = lines[i];
      if (isBlank(l)) {
        let j = i;
        while (j < lines.length && isBlank(lines[j])) j += 1;
        if (j < lines.length && indentOf(lines[j]) >= column) { body.push(''); i += 1; continue; }
        break;
      }
      if (indentOf(l) >= column) { body.push(l.slice(column)); i += 1; continue; }
      const n = l.match(ITEM); // a nested item indented less than the text column ("1. a" then "  - b") still nests
      if (n && n[1].length > indent) { body.push(l.slice(n[1].length)); i += 1; continue; }
      break;
    }
    let checked = null;
    const t = body[0].match(TASK);
    if (t) { checked = t[1] !== ' '; body[0] = t[2]; }
    items.push({ checked, children: blocks(body) });
  }
  return { node: { type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items }, next: i };
}

// Inline markup, left to right, first match wins: code span, [text](url), bare url, **strong**, __strong__, *em*,
// _em_ (not inside a word, so snake_case stays), backslash escapes, newline.
const INLINE = /(`+)([\s\S]*?)\1(?!`)|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>)]+)|\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*|__(?=\S)([\s\S]+?)(?<=\S)__(?!\w)|\*(?=\S)([^*\n]+?)(?<=\S)\*|(?<!\w)_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)|\\([\\`*_{}[\]()#+\-.!|>~])|\n/g;

export function inlines(text) {
  const src = String(text ?? '');
  const out = [];
  let last = 0;
  const push = (t) => { if (t) out.push({ type: 'text', text: t }); };
  for (const m of src.matchAll(INLINE)) {
    push(src.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] !== undefined) out.push({ type: 'code', text: m[2].trim() });
    else if (m[3] !== undefined) out.push({ type: 'link', href: m[4], children: inlines(m[3]) });
    else if (m[5] !== undefined) {
      const tail = m[5].match(/[.,;:!?]+$/)?.[0] || ''; // "see https://x/a." keeps the full stop out of the link
      const href = m[5].slice(0, m[5].length - tail.length);
      out.push({ type: 'link', href, children: [{ type: 'text', text: href }] });
      push(tail);
    } else if (m[6] !== undefined) out.push({ type: 'strong', children: inlines(m[6]) });
    else if (m[7] !== undefined) out.push({ type: 'strong', children: inlines(m[7]) });
    else if (m[8] !== undefined) out.push({ type: 'em', children: inlines(m[8]) });
    else if (m[9] !== undefined) out.push({ type: 'em', children: inlines(m[9]) });
    else if (m[10] !== undefined) push(m[10]);
    else out.push({ type: 'break' });
  }
  push(src.slice(last));
  return merge(out);
}

// Adjacent text nodes (an escape next to plain text) become one.
const merge = (nodes) => nodes.reduce((acc, n) => {
  const prev = acc[acc.length - 1];
  if (n.type === 'text' && prev?.type === 'text') prev.text += n.text; else acc.push(n);
  return acc;
}, []);

// The text of a markdown string on one line, markers dropped: previews and tooltips.
export function plain(src) {
  return parse(src).map(blockText).join(' ').replace(/\s+/g, ' ').trim();
}

const inlineText = (nodes) => nodes.map((n) => (n.type === 'break' ? ' ' : n.children ? inlineText(n.children) : n.text ?? '')).join('');
function blockText(b) {
  switch (b.type) {
    case 'code': return b.text;
    case 'rule': return '';
    case 'quote': return b.children.map(blockText).join(' ');
    case 'list': return b.items.map((it) => it.children.map(blockText).join(' ')).join(' ');
    case 'table': return [b.header, ...b.rows].map((r) => r.map(inlineText).join(' ')).join(' ');
    default: return inlineText(b.children);
  }
}
```

Note for the implementer: `merge` mutates `prev.text`; the test fixtures build fresh objects so that is fine, but if you prefer, copy the node before appending.

- [ ] **Step 4: Run green**

Run: `rtk proxy npm run web:test -- src/lib/markdown.test.js`
Expected: all tests pass. If a fixture disagrees with the implementation on a detail that the spec does not pin (for example the exact tree for a nested list), fix the implementation, not the fixture, unless the fixture contradicts the spec; say which in your report.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/markdown.js web/src/lib/markdown.test.js
git commit -m "feat(web): markdown parser for ticket text"
```

---

### Task 2: the renderer (`Markdown` component) and styles

**Files:**
- Create: `web/src/components/Markdown.jsx`
- Test: `web/src/components/Markdown.test.jsx`
- Modify: `web/src/styles.css` (add `.md` rules inside `@layer components`)

- [ ] **Step 1: Write the failing tests**

```jsx
// web/src/components/Markdown.test.jsx
import { render } from '@testing-library/react';
import Markdown from './Markdown.jsx';

test('renders blocks and inlines as elements, never as raw HTML', () => {
  const { container } = render(<Markdown text={'## Head\n\nA **bold** `code` <b>raw</b>\nnext line\n\n- one\n- [x] done\n\n1. first\n\n> quote\n\n---\n\n```sql\nselect 1;\n```'} />);
  const root = container.firstChild;
  expect(root.className).toBe('md');
  expect(root.querySelector('h2').textContent).toBe('Head');
  expect(root.querySelector('p strong').textContent).toBe('bold');
  expect(root.querySelector('p code').textContent).toBe('code');
  expect(root.querySelector('p').textContent).toContain('<b>raw</b>'); // shown as text
  expect(root.querySelector('p b')).toBeNull();
  expect(root.querySelector('p br')).toBeTruthy();
  expect([...root.querySelectorAll('ul > li')].map((li) => li.textContent)).toEqual(['one', 'done']);
  const box = root.querySelector('li.task input[type=checkbox]');
  expect(box.checked).toBe(true);
  expect(root.querySelector('ol > li').textContent).toBe('first');
  expect(root.querySelector('blockquote p').textContent).toBe('quote');
  expect(root.querySelector('hr')).toBeTruthy();
  expect(root.querySelector('pre code').textContent).toBe('select 1;');
});

test('links open externally and only http(s)/mailto become links', () => {
  const { container } = render(<Markdown text={'[ok](https://example.com) [mail](mailto:a@b.c) [bad](javascript:nope) https://x.y/z'} />);
  const links = [...container.querySelectorAll('a')];
  expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com', 'mailto:a@b.c', 'https://x.y/z']);
  links.forEach((a) => { expect(a.getAttribute('target')).toBe('_blank'); expect(a.getAttribute('rel')).toBe('noreferrer'); });
  expect(container.textContent).toContain('bad');
});

test('a click on a link does not bubble to the card behind it', () => {
  const onClick = vi.fn();
  const { container } = render(<div onClick={onClick}><Markdown text="[x](https://example.com)" /></div>);
  container.querySelector('a').addEventListener('click', (e) => e.preventDefault()); // jsdom: no navigation
  container.querySelector('a').click();
  expect(onClick).not.toHaveBeenCalled();
});

test('tables, ordered start, nested lists, extra className and empty text', () => {
  const { container } = render(<Markdown className="mt-1" text={'| a | b |\n| --- | --- |\n| 1 |\n\n3. c\n\n- outer\n  - inner'} />);
  const root = container.firstChild;
  expect(root.className).toBe('md mt-1');
  expect([...root.querySelectorAll('th')].map((c) => c.textContent)).toEqual(['a', 'b']);
  expect([...root.querySelectorAll('td')].map((c) => c.textContent)).toEqual(['1', '']); // ragged row padded
  expect(root.querySelector('ol').getAttribute('start')).toBe('3');
  expect(root.querySelector('ul > li > ul > li').textContent).toBe('inner');
  expect(root.querySelector('ul > li > p')).toBeNull(); // a lone paragraph in an item renders inline
  expect(render(<Markdown text="" />).container.firstChild).toBeNull();
});
```

- [ ] **Step 2: Run red**

Run: `rtk proxy npm run web:test -- src/components/Markdown.test.jsx`
Expected: FAIL (module not found).

- [ ] **Step 3: Write the component**

```jsx
// web/src/components/Markdown.jsx
import { Fragment, useMemo } from 'react';
import { parse } from '../lib/markdown.js';

// Rendered markdown built from the parser's tree: React elements only, no dangerouslySetInnerHTML, so text from
// Jira or an agent cannot inject markup. Links open outside the app (the Electron shell hands target=_blank to the
// OS) and only web/mail hrefs become links; anything else is shown as text.
const SAFE_HREF = /^(https?:|mailto:)/i;
const stop = (e) => e.stopPropagation(); // a link inside a card must not open the card

function Inline({ nodes }) {
  return nodes.map((n, i) => {
    switch (n.type) {
      case 'break': return <br key={i} />;
      case 'code': return <code key={i}>{n.text}</code>;
      case 'strong': return <strong key={i}><Inline nodes={n.children} /></strong>;
      case 'em': return <em key={i}><Inline nodes={n.children} /></em>;
      case 'link': return SAFE_HREF.test(n.href)
        ? <a key={i} href={n.href} target="_blank" rel="noreferrer" onClick={stop}><Inline nodes={n.children} /></a>
        : <Fragment key={i}><Inline nodes={n.children} /></Fragment>;
      default: return <Fragment key={i}>{n.text}</Fragment>;
    }
  });
}

function Block({ node: b }) {
  switch (b.type) {
    case 'heading': { const H = `h${b.level}`; return <H><Inline nodes={b.children} /></H>; }
    case 'paragraph': return <p><Inline nodes={b.children} /></p>;
    case 'code': return <pre><code data-lang={b.lang || undefined}>{b.text}</code></pre>;
    case 'quote': return <blockquote><Blocks nodes={b.children} /></blockquote>;
    case 'rule': return <hr />;
    case 'list': {
      const L = b.ordered ? 'ol' : 'ul';
      return (
        <L start={b.ordered && b.start !== 1 ? b.start : undefined}>
          {b.items.map((it, i) => (
            <li key={i} className={it.checked == null ? undefined : 'task'}>
              {it.checked != null && <input type="checkbox" checked={it.checked} readOnly tabIndex={-1} aria-label={it.checked ? 'done' : 'not done'} />}
              <Blocks nodes={it.children} tight />
            </li>
          ))}
        </L>
      );
    }
    case 'table': return (
      <table>
        <thead><tr>{b.header.map((c, i) => <th key={i}><Inline nodes={c} /></th>)}</tr></thead>
        <tbody>{b.rows.map((r, i) => <tr key={i}>{b.header.map((_, j) => <td key={j}><Inline nodes={r[j] || []} /></td>)}</tr>)}</tbody>
      </table>
    );
    default: return null;
  }
}

// `tight`: inside a list item a lone paragraph renders inline so the item reads as one line.
function Blocks({ nodes, tight = false }) {
  return nodes.map((n, i) => (tight && n.type === 'paragraph'
    ? <Fragment key={i}><Inline nodes={n.children} /></Fragment>
    : <Block key={i} node={n} />));
}

export default function Markdown({ text, className = '' }) {
  const nodes = useMemo(() => parse(text), [text]);
  if (!nodes.length) return null;
  return <div className={`md ${className}`.trim()}><Blocks nodes={nodes} /></div>;
}
```

For the task-item test the `li.task` must contain the checkbox then the inline text; the `tight` paragraph handles that. The `ul > li > p` assertion covers the tight rule.

- [ ] **Step 4: Styles**

Append inside the existing `@layer components { … }` block in `web/src/styles.css`, after `.label`:

```css
  /* Rendered markdown (components/Markdown.jsx). Preflight strips bullets and heading sizes; put them back at the app's scale. */
  .md { @apply text-sm leading-relaxed break-words; }
  .md > * + * { @apply mt-2; }
  .md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { @apply font-semibold leading-snug; }
  .md h1 { @apply text-base; }
  .md h2 { @apply text-[15px]; }
  .md ul { @apply list-disc pl-5; }
  .md ol { @apply list-decimal pl-5; }
  .md li > ul, .md li > ol { @apply mt-0.5; }
  .md li.task { @apply -ml-5 flex list-none items-start gap-1.5; }
  .md li.task input { @apply mt-1 shrink-0; }
  .md code { @apply rounded bg-line/50 px-1 py-px font-mono text-[12px]; }
  .md pre { @apply overflow-auto rounded-lg bg-bg p-2.5 font-mono text-[12px] leading-normal; }
  .md pre code { @apply bg-transparent p-0; }
  .md blockquote { @apply border-l-2 border-line pl-3 text-muted; }
  .md hr { @apply border-line; }
  .md a { @apply text-accent underline-offset-2 hover:underline; }
  .md table { @apply w-full border-collapse text-[13px]; }
  .md th, .md td { @apply border border-line px-2 py-1 text-left align-top; }
  .md th { @apply bg-bg font-semibold; }
```

- [ ] **Step 5: Run green and build**

Run: `rtk proxy npm run web:test -- src/components/Markdown.test.jsx` → PASS.
Run: `rtk proxy npm run web:build` → builds with no CSS error (Tailwind 4 rejects an unknown utility in `@apply`; if one fails, replace it with plain CSS inside the same rule).

- [ ] **Step 6: Commit**

```bash
git add web/src/components/Markdown.jsx web/src/components/Markdown.test.jsx web/src/styles.css
git commit -m "feat(web): Markdown component and styles"
```

---

### Task 3: Jira tables as pipe tables (server)

**Files:**
- Modify: `src/jira/adf.js` (the `case 'table':` branch)
- Test: `test/adf.test.js`

- [ ] **Step 1: Change the test expectation**

In `test('headings, lists, code blocks, quotes, rules and tables'…)` the expected string ends `\n\n---\n\na | b\n1 | 2`. Change that tail to `\n\n---\n\n| a | b |\n| --- | --- |\n| 1 | 2 |`.

Add below it:

```js
test('table cells escape pipes and an empty table emits nothing', () => {
  const cell = (...c) => ({ type: 'tableCell', content: c });
  const row = (...c) => ({ type: 'tableRow', content: c });
  assert.equal(adfToText(doc({ type: 'table', content: [row(cell(p(t('a|b'))), cell(p(t('c'))))] })), '| a\\|b | c |\n| --- | --- |');
  assert.equal(adfToText(doc({ type: 'table', content: [] })), '');
});
```

(`doc`, `p`, `t` are the helpers already defined in the file; `doc` is defined after this test's position in the current file, so place the new test below the `const doc = …` line.)

- [ ] **Step 2: Run red**

Run: `rtk proxy node --no-warnings --test test/adf.test.js`
Expected: the two table assertions fail.

- [ ] **Step 3: Implement**

Replace the `case 'table':` branch in `src/jira/adf.js` with:

```js
    case 'table': {
      // Pipe table: "| a | b |", a "| --- | --- |" separator after the first row, then the rest. Cell pipes are escaped.
      const rows = kids.map((row) => list(row.content).map((cell) => blocks(list(cell.content), 0).replace(/\n+/g, ' ').replace(/\|/g, '\\|')));
      if (!rows.length) return '';
      const line = (r) => `| ${r.join(' | ')} |`;
      return [line(rows[0]), `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
    }
```

Also update the file's top comment if it says "light markdown" only; it may stay. In the spec `docs/superpowers/plans/2026-11-11-slice6-jira-sync.md` nothing needs to change.

- [ ] **Step 4: Run green**

Run: `rtk proxy node --no-warnings --test "test/*.test.js"` → all pass (the sync tests do not assert table text; if one does, update it to the new shape).

- [ ] **Step 5: Commit**

```bash
git add src/jira/adf.js test/adf.test.js
git commit -m "fix(jira): ADF tables become pipe tables with a separator"
```

---

### Task 4: drawer click-to-edit (Body, Update, Next steps) and the Jira comment

**Files:**
- Create: `web/src/pages/board/MdField.jsx`
- Modify: `web/src/pages/board/TicketDrawer.jsx`
- Test: `web/src/pages/board/TicketDrawer.test.jsx` (existing tests adjusted + new ones)

Behaviour: each of the three fields shows `<Markdown>` by default with an `Edit` button beside its label (aria-label `Edit Body` / `Edit Update` / `Edit Next steps`); clicking the rendered text or the button swaps in the textarea the drawer has today (same `id`, same `aria-label`: `Body`, `Update`, `Next steps`), the button then reads `Done` (aria-label `Done editing Body` …) and puts the rendered view back without discarding the typed text (the form state keeps it; Save still diffs the form). The drawer's `load()` resets all three to rendered, so Save (which reloads) closes them. A new ticket (`id == null`) starts with all three editing. An empty value renders its placeholder in muted italics.

- [ ] **Step 1: Adjust and add tests**

In `TicketDrawer.test.jsx`:

1. `test('shows the Update section with source badges and PATCHes only changed fields'…)`: before reading `.value` of Update and Next steps, click their Edit buttons:

```jsx
  await screen.findByLabelText('Title');
  fireEvent.click(screen.getByLabelText('Edit Update'));
  fireEvent.click(screen.getByLabelText('Edit Next steps'));
  expect(screen.getByLabelText('Update').value).toBe('PR open.');
  expect(screen.getByLabelText('Next steps').value).toBe('merge');
```

(keep the rest of that test as it is).

2. In the Jira section test, replace the last two lines (`const text = …; expect(text.className)…`) with:

```jsx
  const md = section.querySelector('.md');
  expect(md.querySelector('p').textContent).toBe('line oneline two');
  expect(md.querySelector('p br')).toBeTruthy();
```

3. Add:

```jsx
test('Body, Update and Next steps render markdown until Edit is clicked; Done returns to the rendered view', async () => {
  stub({ ...TICKET, body: '## Scope\n\n- **first** item', next_steps: '- merge\n- release' });
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.queryByLabelText('Body')).toBeNull();
  expect(screen.getByRole('heading', { level: 2, name: 'Scope' })).toBeTruthy();
  expect(screen.getByText('first').tagName).toBe('STRONG');
  expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(expect.arrayContaining(['first item', 'merge', 'release']));
  fireEvent.click(screen.getByLabelText('Body (click to edit)'));
  const body = screen.getByLabelText('Body');
  expect(body.tagName).toBe('TEXTAREA');
  expect(body.value).toBe('## Scope\n\n- **first** item');
  fireEvent.change(body, { target: { value: '## Scope\n\nchanged' } });
  fireEvent.click(screen.getByLabelText('Done editing Body'));
  expect(screen.queryByLabelText('Body')).toBeNull();
  expect(screen.getByText('changed')).toBeTruthy(); // the edit survives the switch back
});

test('an empty field shows its placeholder and opens the textarea on click; a new ticket starts in edit mode', async () => {
  stub({ ...TICKET, body: '', update_text: '', next_steps: '', update_source: '', update_at: '' });
  const { unmount } = render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  fireEvent.click(screen.getByText('What should happen next. The Run button hands this to the agent.'));
  expect(screen.getByLabelText('Next steps').tagName).toBe('TEXTAREA');
  unmount();
  stub();
  render(<ToastProvider><TicketDrawer id={null} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  expect(screen.getByLabelText('Body').tagName).toBe('TEXTAREA');
  expect(screen.getByLabelText('Update').tagName).toBe('TEXTAREA');
  expect(screen.getByLabelText('Next steps').tagName).toBe('TEXTAREA');
});

test('saving an edited Body PATCHes it and the drawer returns to the rendered view', async () => {
  const calls = stub();
  render(<ToastProvider><TicketDrawer id={7} defaultArea="work" agents={[]} onClose={() => {}} /></ToastProvider>);
  await screen.findByLabelText('Title');
  fireEvent.click(screen.getByLabelText('Edit Body'));
  fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'new **body**' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(calls.some(([u, i]) => u === '/api/tickets/7' && i.method === 'PATCH' && JSON.parse(i.body).body === 'new **body**')).toBe(true));
  await waitFor(() => expect(screen.queryByLabelText('Body')).toBeNull());
});
```

Check the other existing drawer tests for `getByLabelText('Update')`/`'Next steps'`/`'Body'` reads and add the Edit click where needed (the summary grep found only the one test above).

- [ ] **Step 2: Run red**

Run: `rtk proxy npm run web:test -- src/pages/board/TicketDrawer.test.jsx`
Expected: the new tests fail; the adjusted ones fail on the missing Edit buttons.

- [ ] **Step 3: Write `MdField.jsx`**

```jsx
// web/src/pages/board/MdField.jsx
import Markdown from '../../components/Markdown.jsx';

// A markdown field of the ticket drawer: rendered until asked to edit, then the plain textarea. The textarea keeps
// the ids and labels the drawer always had, so Save and the field diffing are unchanged. The parent owns `editing`
// (the drawer resets it when it reloads after Save).
export default function MdField({ id, label, value, onChange, placeholder, editing, onEdit, badge = null, minH = 'min-h-16' }) {
  return (
    <div>
      <div className="mt-3 mb-1 flex items-center justify-between text-xs text-muted">
        <span>{label}</span>
        <span className="flex items-center gap-2">
          {badge}
          <button type="button" className="text-accent hover:underline" aria-label={editing ? `Done editing ${label}` : `Edit ${label}`} onClick={() => onEdit(!editing)}>{editing ? 'Done' : 'Edit'}</button>
        </span>
      </div>
      {editing ? (
        <textarea id={id} aria-label={label} className={`input ${minH}`} value={value} onChange={onChange} placeholder={placeholder} autoFocus />
      ) : (
        <div role="button" tabIndex={0} aria-label={`${label} (click to edit)`} onClick={() => onEdit(true)}
          onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onEdit(true); } }}
          className="cursor-text rounded-lg border border-transparent px-2.5 py-1.5 hover:border-line">
          {value.trim() ? <Markdown text={value} /> : <span className="text-sm italic text-muted">{placeholder}</span>}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Wire it into `TicketDrawer.jsx`**

1. Imports: add `import MdField from './MdField.jsx';` and `import Markdown from '../../components/Markdown.jsx';`. `Field` stays imported (Title and the rest still use it).
2. State: after `const [busy, setBusy] = useState(false);` add
   `const [editing, setEditing] = useState({});` and `const edit = (k) => (on) => setEditing((e) => ({ ...e, [k]: on }));`.
3. In `load`, after `setT(data); setForm(toForm(data));` add `setEditing(id ? {} : { body: true, update_text: true, next_steps: true });`.
4. Replace the Body `<Field …><textarea id="f-body" …/></Field>` line with:
   `<MdField id="f-body" label="Body" value={form.body} onChange={set('body')} placeholder="What this ticket is about, in markdown." editing={!!editing.body} onEdit={edit('body')} minH="min-h-24" />`
5. Replace the Update block (the `<div className="mt-3 flex …">…<SourceBadge/></div>` plus its `<textarea id="f-update" …/>`) with:
   `<MdField id="f-update" label="Update" value={form.update_text} onChange={set('update_text')} placeholder="What happened, where it stands. Filled by the next run; edit to override." editing={!!editing.update_text} onEdit={edit('update_text')} badge={<SourceBadge t={t} />} />`
6. Same for Next steps:
   `<MdField id="f-next" label="Next steps" value={form.next_steps} onChange={set('next_steps')} placeholder="What should happen next. The Run button hands this to the agent." editing={!!editing.next_steps} onEdit={edit('next_steps')} badge={<SourceBadge t={t} />} />`
7. In `JiraSection`, replace `<p className="mt-0.5 whitespace-pre-wrap text-sm">{t.jira_comment}</p>` with `<Markdown text={t.jira_comment} className="mt-0.5" />`.

- [ ] **Step 5: Run green**

Run: `rtk proxy npm run web:test -- src/pages/board/TicketDrawer.test.jsx` → PASS. Then the whole suite: `rtk proxy npm run web:test` → PASS (Board tests open the drawer; if one types into Body/Update/Next steps, add the Edit click).

- [ ] **Step 6: Commit**

```bash
git add web/src/pages/board/MdField.jsx web/src/pages/board/TicketDrawer.jsx web/src/pages/board/TicketDrawer.test.jsx
git commit -m "feat(web): drawer renders Body, Update, Next steps and the Jira comment as markdown; click to edit"
```

---

### Task 5: home cards, board card tooltip, thread comments, docs

**Files:**
- Modify: `web/src/pages/home/TaskCard.jsx`, `web/src/pages/home/TaskCard.test.jsx`
- Modify: `web/src/pages/board/Card.jsx`, `web/src/pages/board/Card.test.jsx`
- Modify: `web/src/pages/board/ThreadPanel.jsx`, `web/src/pages/board/ThreadPanel.test.jsx`
- Modify: `README.md` (the Home / thread paragraph), `docs/superpowers/specs/2026-11-10-claude-board-desktop-design.md` (nothing to change: "rendered markdown" is already listed under UI)

- [ ] **Step 1: Tests**

`TaskCard.test.jsx`, add:

```jsx
test('next steps and the expanded update render markdown; the collapsed preview is plain', () => {
  const { container } = render(<TaskCard task={{ ...base, next_steps: '- **merge** it\n- release', update_text: '## Done\n\nPR `#934` is **green**.' }} onOpen={() => {}} onRun={() => {}} onStop={() => {}} />);
  expect([...container.querySelectorAll('.md li')].map((li) => li.textContent)).toEqual(['merge it', 'release']);
  expect(container.querySelector('.md li strong').textContent).toBe('merge');
  expect(screen.getByText(/▸ Update from you, 2h ago: Done PR #934 is green\./)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  expect(screen.getByRole('heading', { level: 2, name: 'Done' })).toBeTruthy();
  expect(container.querySelector('.md code').textContent).toBe('#934');
});
```

`Card.test.jsx`, add:

```jsx
test('the Jira status tooltip shows the comment as plain text', () => {
  render(<Card ticket={{ ...t, jira_status: 'In Review', jira_comment: '**Looks** `good`', jira_comment_by: 'Natalie' }} onOpen={() => {}} />);
  expect(screen.getByText('In Review').getAttribute('title')).toBe('Natalie: Looks good');
});
```

(`t` is the base ticket already in that file; check its name and the `Pill` title rendering — the pill has the `title` attribute on its own element; if the text sits in a child, use `.closest('[title]')`.)

`ThreadPanel.test.jsx`, add:

```jsx
test('comments render markdown', async () => {
  stub({ ...THREAD, comments: [{ id: 1, author: 'claude', body: 'Did it.\n\n- **merged** PR\n- `tests` green', agent_name: 'Engineer', agent_emoji: '🛠️', run_id: 5 }] });
  const { container } = render(<ToastProvider><ThreadPanel ticketId={7} agents={AGENTS} defaultAgentId={1} /></ToastProvider>);
  await screen.findByText('Did it.');
  expect(container.querySelector('li .md li strong').textContent).toBe('merged');
  expect(container.querySelector('li .md code').textContent).toBe('tests');
  expect(container.querySelector('li pre')).toBeNull(); // saved comments are no longer preformatted
});
```

The existing thread tests read comment text with `findByText('please fix')`; a paragraph still matches. The live-run test asserts on the live `<pre>`; it stays.

- [ ] **Step 2: Run red**

Run: `rtk proxy npm run web:test -- src/pages/home/TaskCard.test.jsx src/pages/board/Card.test.jsx src/pages/board/ThreadPanel.test.jsx`
Expected: the three new tests fail.

- [ ] **Step 3: Implement**

`TaskCard.jsx`:
- Imports: `import Markdown from '../../components/Markdown.jsx';` and `import { plain } from '../../lib/markdown.js';`
- `const preview = plain(t.update_text);` (replaces the `.replace(/\s+/g, ' ')` line).
- Next steps line: `<div className="text-sm">{t.next_steps ? <Markdown text={t.next_steps} /> : <span className="italic text-muted">No next steps yet</span>}</div>` (drop `whitespace-pre-wrap`).
- Expanded update: `{showUpdate && <Markdown text={t.update_text} className="mt-1 rounded-lg bg-bg px-2.5 py-1.5" />}`.

`Card.jsx`:
- `import { plain } from '../../lib/markdown.js';`
- The Jira status pill title: `` `${t.jira_comment_by || 'comment'}: ${plain(t.jira_comment).slice(0, 200)}` ``.

`ThreadPanel.jsx`:
- `import Markdown from '../../components/Markdown.jsx';`
- Replace `<pre className="whitespace-pre-wrap font-sans">{c.body}</pre>` with `<Markdown text={c.body} />`. Leave the live `<pre className="max-h-80 …">{live.text || '…'}</pre>` as it is (streaming text stays plain until the run ends and the saved comment renders).

`README.md`: in the paragraph that describes the ticket drawer / thread / home page, add one sentence: "Ticket text (body, update, next steps, comments, the synced Jira comment) is markdown and is shown rendered; in the drawer, click a field or its Edit link to get the textarea." Keep the rest.

- [ ] **Step 4: Run green**

Run: `rtk proxy npm run web:test` → all pass. `rtk proxy npm run web:build` → ok.

- [ ] **Step 5: Commit**

```bash
git add web/src/pages/home/TaskCard.jsx web/src/pages/home/TaskCard.test.jsx web/src/pages/board/Card.jsx web/src/pages/board/Card.test.jsx web/src/pages/board/ThreadPanel.jsx web/src/pages/board/ThreadPanel.test.jsx README.md
git commit -m "feat(web): home cards, thread comments and the Jira tooltip use rendered markdown"
```

---

### Final review

Whole-branch review against the spec, then a manual check in the dev server (`claude-board-3211`, dev DB): the AC-88760 body (headings, links, inline code), a Jira table body, a recap with bullets in a home card, Edit → Save on Next steps, a thread comment.

### Deferred

- Strikethrough, images, autolinked Jira keys inside text, syntax highlighting in code blocks.
- A preview while typing in the textarea (the rendered view is one click away).
- Rendering the live run stream as markdown while it streams.
