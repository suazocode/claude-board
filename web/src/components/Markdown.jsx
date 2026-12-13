// web/src/components/Markdown.jsx
import { Fragment, useMemo } from 'react';
import { parse } from '../lib/markdown.js';

// Rendered markdown built from the parser's tree: React elements only, no dangerouslySetInnerHTML, so text from
// Jira or an agent cannot inject markup. Links open outside the app (the Electron shell hands target=_blank to the
// OS) and only web/mail hrefs become links; anything else is shown as text.
const SAFE_HREF = /^(https?:|mailto:)/i;
const stop = (e) => e.stopPropagation(); // a link or checkbox inside a card must not open the card (or the editor)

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
            it.checked == null
              ? <li key={i}><Blocks nodes={it.children} tight /></li>
              // One wrapper beside the checkbox so inline text and a nested list share a column.
              : <li key={i} className="task">
                <input type="checkbox" checked={it.checked} readOnly tabIndex={-1} aria-label={it.checked ? 'done' : 'not done'} onClick={stop} />
                <div className="min-w-0 flex-1"><Blocks nodes={it.children} tight /></div>
              </li>
          ))}
        </L>
      );
    }
    case 'table': return ( // wide tables scroll sideways instead of pushing the drawer wider
      <div className="overflow-x-auto">
        <table>
          <thead><tr>{b.header.map((c, i) => <th key={i}><Inline nodes={c} /></th>)}</tr></thead>
          <tbody>{b.rows.map((r, i) => <tr key={i}>{b.header.map((_, j) => <td key={j}><Inline nodes={r[j] || []} /></td>)}</tr>)}</tbody>
        </table>
      </div>
    );
    default: return null;
  }
}

// `tight`: inside a list item a lone paragraph renders inline so the item reads as one line; an item with several
// paragraphs (a loose item) keeps them as paragraphs.
function Blocks({ nodes, tight = false }) {
  const lone = tight && nodes.filter((n) => n.type === 'paragraph').length === 1;
  return nodes.map((n, i) => (lone && n.type === 'paragraph'
    ? <Fragment key={i}><Inline nodes={n.children} /></Fragment>
    : <Block key={i} node={n} />));
}

export default function Markdown({ text, className = '' }) {
  const nodes = useMemo(() => parse(text), [text]);
  if (!nodes.length) return null;
  return <div className={`md ${className}`.trim()}><Blocks nodes={nodes} /></div>;
}
