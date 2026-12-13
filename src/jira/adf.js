// Atlassian Document Format -> plain text with light markdown. One way only; nothing here writes back to Jira.
const BLOCK = new Set(['paragraph', 'heading', 'bulletList', 'orderedList', 'codeBlock', 'blockquote', 'rule', 'table', 'panel', 'mediaSingle', 'mediaGroup', 'expand', 'nestedExpand', 'blockCard', 'embedCard', 'taskList', 'taskItem']);

const list = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);

function inline(node) {
  if (!node) return '';
  switch (node.type) {
    case 'text': return node.text || '';
    case 'hardBreak': return '\n';
    case 'mention': {
      const n = String(node.attrs?.text || node.attrs?.id || '');
      return n ? (n.startsWith('@') ? n : `@${n}`) : '';
    }
    case 'emoji': return node.attrs?.text || node.attrs?.shortName || '';
    case 'status': return node.attrs?.text || '';
    case 'inlineCard': return node.attrs?.url || '';
    case 'date': {
      const d = new Date(Number(node.attrs?.timestamp));
      return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
    }
    default: return list(node.content).map(inline).join('');
  }
}

const isList = (c) => c.type === 'bulletList' || c.type === 'orderedList';

function block(node, depth = 0) {
  const kids = list(node.content);
  const pad = '  '.repeat(depth);
  switch (node.type) {
    case 'paragraph': return kids.map(inline).join('');
    case 'heading': return `${'#'.repeat(Math.min(6, Math.max(1, node.attrs?.level || 1)))} ${kids.map(inline).join('')}`;
    case 'codeBlock': return `\`\`\`${node.attrs?.language || ''}\n${kids.map(inline).join('')}\n\`\`\``;
    case 'blockquote': return blocks(kids, depth).split('\n').map((l) => `> ${l}`).join('\n');
    case 'rule': return '---';
    case 'blockCard':
    case 'embedCard': return node.attrs?.url || '';
    case 'bulletList':
    case 'orderedList': {
      const start = Number(node.attrs?.order) || 1;
      return kids.map((li, i) => {
        const marker = node.type === 'bulletList' ? '-' : `${start + i}.`;
        const inner = list(li.content).map((c) => {
          const text = block(c, isList(c) ? depth + 1 : depth);
          return isList(c) ? text : text.split('\n').map((l) => `${pad}  ${l}`).join('\n');
        });
        const [first = '', ...rest] = inner;
        return [`${pad}${marker} ${first.replace(/^\s+/, '')}`, ...rest].filter((l) => l !== '').join('\n');
      }).join('\n');
    }
    case 'taskList': return kids.map((k) => block(k, depth)).join('\n');
    case 'taskItem': return `${node.attrs?.state === 'DONE' ? '[x]' : '[ ]'} ${kids.map(inline).join('')}`;
    case 'table': {
      // Pipe table: "| a | b |", a "| --- | --- |" separator after the first row, then the rest. Cell pipes are escaped.
      const rows = kids.map((row) => list(row.content).map((cell) => blocks(list(cell.content), 0).replace(/\n+/g, ' ').replace(/\|/g, '\\|')));
      if (!rows.length) return '';
      const line = (r) => `| ${r.join(' | ')} |`;
      return [line(rows[0]), `| ${rows[0].map(() => '---').join(' | ')} |`, ...rows.slice(1).map(line)].join('\n');
    }
    case 'expand':
    case 'nestedExpand': {
      const body = blocks(kids, depth);
      return node.attrs?.title ? (body ? `**${node.attrs.title}**\n\n${body}` : `**${node.attrs.title}**`) : body;
    }
    default: return blocks(kids, depth); // panel, mediaSingle (no text), unknown blocks
  }
}

const blocks = (nodes, depth) => (Array.isArray(nodes) ? nodes : []).filter(Boolean).map((n) => (BLOCK.has(n.type) || n.content ? block(n, depth) : inline(n))).filter((s) => s !== '').join('\n\n');

export function adfToText(doc) {
  if (doc == null) return '';
  if (typeof doc === 'string') return doc;
  if (typeof doc !== 'object') return String(doc);
  return blocks(doc.content, 0).trim();
}
