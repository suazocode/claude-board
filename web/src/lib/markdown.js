// web/src/lib/markdown.js
// A small markdown reader for ticket text. parse() returns a tree of plain objects; nothing here touches the DOM,
// so the renderer never has to trust a string of HTML. Covers what ticket text actually contains (see the spec):
// headings, paragraphs with line breaks, bold/italic/code/links, nested lists with task items, fences, quotes,
// rules and pipe tables. Anything else is a paragraph; markers that do not close stay literal.

// Every pattern here is linear: no two adjacent quantifiers can share a run of spaces (ticket text can be hostile).
// An info string may have spaces; a backtick fence's info has no backticks, so ```foo``` is inline code, not a fence.
const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(.*)$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;

const isBlank = (l) => !l.trim();
const indentOf = (l) => l.match(/^\s*/)[0].length;
// "---", "* * *", "___": tested with the spaces removed (a regex over "- - - ..." would backtrack).
const isRule = (l) => indentOf(l) <= 3 && /^([-*_])\1{2,}$/.test(l.replace(/\s/g, ''));
// A closing fence: the opener's character only, at least as many of them.
const closes = (l, open) => { const t = l.trim(); return t.length >= open.length && t === open[0].repeat(t.length); };
// Heading text without the optional closing hashes ("## a ##"); a hash glued to a word stays ("C#").
const headingText = (m) => (m[2] ?? '').trimEnd().replace(/(^|[ \t])#+$/, '').trim();
// Does this line start a block that ends a paragraph? A numbered item only when it is "1." ("Released in\n2026. Next"
// stays one paragraph); bullets always do, recaps rely on it.
const startsBlock = (l) => {
  if (FENCE.test(l) || HEADING.test(l) || isRule(l) || QUOTE.test(l)) return true;
  const m = l.match(ITEM);
  return !!m && (!/\d/.test(m[2]) || parseInt(m[2], 10) === 1);
};
// Lists and quotes recurse; past this depth the rest is one plain paragraph so hostile input cannot blow the stack.
const MAX_DEPTH = 32;
// Cells of "| a | b |" or "a | b"; "\|" is a literal pipe inside a cell.
const splitRow = (l) => l.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
// A separator row for this header: as many cells, each "---", ":--", "--:" or ":-:".
const isSepFor = (head, l) => { const c = splitRow(l); return c.length === splitRow(head).length && c.every((x) => /^:?-+:?$/.test(x)); };
// A pipe row followed by its separator. A list line is never a header ("- a | b" then "--|--" is a list).
const startsTable = (lines, i) => lines[i].includes('|') && !ITEM.test(lines[i]) && i + 1 < lines.length && isSepFor(lines[i], lines[i + 1]);

export function parse(src) {
  return blocks(String(src ?? '').replace(/\r\n?/g, '\n').split('\n'));
}

function blocks(lines, depth = 0) {
  if (depth >= MAX_DEPTH) {
    const rest = lines.join('\n').trim();
    return rest ? [{ type: 'paragraph', children: [{ type: 'text', text: rest }] }] : [];
  }
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (isBlank(line)) { i += 1; continue; }
    if ((m = line.match(FENCE))) {
      const body = [];
      i += 1;
      while (i < lines.length && !closes(lines[i], m[1])) { body.push(lines[i]); i += 1; }
      i += 1; // the closing fence, or one past the end when it never closes
      out.push({ type: 'code', lang: m[2], text: body.join('\n') });
      continue;
    }
    if ((m = line.match(HEADING))) { out.push({ type: 'heading', level: m[1].length, children: inlines(headingText(m)) }); i += 1; continue; }
    if (isRule(line)) { out.push({ type: 'rule' }); i += 1; continue; }
    if (startsTable(lines, i)) {
      const head = line;
      const header = splitRow(line).map((c) => inlines(c));
      const rows = [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) {
        if (!isSepFor(head, lines[i])) rows.push(splitRow(lines[i]).map((c) => inlines(c)));
        i += 1;
      }
      out.push({ type: 'table', header, rows });
      continue;
    }
    if (QUOTE.test(line)) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) { inner.push(lines[i].replace(/^ {0,3}> ?/, '')); i += 1; }
      out.push({ type: 'quote', children: blocks(inner, depth + 1) });
      continue;
    }
    if (ITEM.test(line)) { const r = list(lines, i, depth); out.push(r.node); i = r.next; continue; }
    const para = [line];
    i += 1;
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines[i]) && !startsTable(lines, i)) { para.push(lines[i]); i += 1; }
    out.push({ type: 'paragraph', children: inlines(para.join('\n')) });
  }
  return out;
}

// One list: items at the same indent with the same marker kind. An item owns every following line indented to its
// text column (a nested list, a continuation), and blank lines only when more such lines follow. Blank lines before a
// sibling item (same indent, same marker kind) do not end the list.
function list(lines, start, depth) {
  const first = lines[start].match(ITEM);
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const m = lines[i].match(ITEM);
    if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
    const column = indent + m[2].length + Math.min(m[3].length, 4); // "-   a" puts the text column under the "a"
    const body = [m[4]];
    i += 1;
    while (i < lines.length) {
      const l = lines[i];
      if (isBlank(l)) {
        let j = i;
        while (j < lines.length && isBlank(lines[j])) j += 1;
        if (j < lines.length && indentOf(lines[j]) >= column) { body.push(''); i += 1; continue; }
        const n = j < lines.length && lines[j].match(ITEM);
        if (n && n[1].length === indent && /\d/.test(n[2]) === ordered) i = j;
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
    items.push({ checked, children: blocks(body, depth + 1) });
  }
  return { node: { type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items }, next: i };
}

// Inline markup, left to right, first match wins. Link and bold spans are bounded so an unclosed run stays linear: code span, [text](url), bare url, **strong**, __strong__, *em*,
// _em_ (not inside a word, so snake_case stays), backslash escapes, newline. `links: false` (inside link text) keeps
// [..](..) and bare URLs as text, so a link never holds another link.
const INLINE = /(`+)([\s\S]*?)\1(?!`)|\[([^\]\n]{1,1000})\]\(([^)\s]{1,2048})\)|(https?:\/\/[^\s<>)]+)|\*\*(?=\S)([\s\S]{1,4000}?)(?<=\S)\*\*|__(?=\S)([\s\S]{1,4000}?)(?<=\S)__(?!\w)|\*(?=\S)([^*\n]+?)(?<=\S)\*|(?<!\w)_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)|\\([\\`*_{}[\]()#+\-.!|>~])|\n/g;

export function inlines(text, opts = {}) {
  const { links = true } = opts;
  const src = String(text ?? '');
  const out = [];
  let last = 0;
  const push = (t) => { if (t) out.push({ type: 'text', text: t }); };
  for (const m of src.matchAll(INLINE)) {
    push(src.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[2] !== undefined) out.push({ type: 'code', text: m[2].trim() });
    else if (!links && (m[3] !== undefined || m[5] !== undefined)) push(m[0]);
    else if (m[3] !== undefined) out.push({ type: 'link', href: m[4], children: inlines(m[3], { links: false }) });
    else if (m[5] !== undefined) {
      const tail = m[5].match(/[.,;:!?]+$/)?.[0] || ''; // "see https://x/a." keeps the full stop out of the link
      const href = m[5].slice(0, m[5].length - tail.length);
      out.push({ type: 'link', href, children: [{ type: 'text', text: href }] });
      push(tail);
    } else if (m[6] !== undefined) out.push({ type: 'strong', children: inlines(m[6], opts) });
    else if (m[7] !== undefined) out.push({ type: 'strong', children: inlines(m[7], opts) });
    else if (m[8] !== undefined) out.push({ type: 'em', children: inlines(m[8], opts) });
    else if (m[9] !== undefined) out.push({ type: 'em', children: inlines(m[9], opts) });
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
