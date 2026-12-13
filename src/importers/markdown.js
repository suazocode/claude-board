// Turns second-brain style markdown (a daily note, a todo list, a section of headings)
// into tickets. Rules, kept deliberately simple:
//   - a front-matter line `area: home` or `area: work` sets the default area
//   - `- [ ] text` / `- [x] text` lines become tickets (x = done)
//   - the nearest `#`/`##` heading above a todo becomes a tag
//   - a todo line may carry inline markers: #home #work #p1 #p2 #p3 @persona-name AC-12345 due:2026-11-20
//   - a todo's indented sub-lines (deeper indent, not themselves todos) become the ticket body
//   - lines like `TODO: text` or `TASK: text` (no checkbox) are also picked up
import fs from 'node:fs';
import { get, run, addEvent } from '../db.js';

const TODO_RE = /^(\s*)[-*+]\s+\[( |x|X)\]\s+(.*)$/;
const TODO_WORD_RE = /^\s*(?:TODO|TASK|ASK CLAUDE)\s*:\s*(.+)$/i;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const JIRA_RE = /\bAC-\d+\b/i;

export function parseMarkdown(text, { defaultArea = 'work', sourceName = 'markdown' } = {}) {
  const lines = text.split(/\r?\n/);
  let area = defaultArea;
  let i = 0;
  // front matter
  if (lines[0]?.trim() === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      for (const l of lines.slice(1, end)) {
        const m = l.match(/^area:\s*(home|work)\s*$/i);
        if (m) area = m[1].toLowerCase();
      }
      i = end + 1;
    }
  }
  const items = [];
  let heading = '';
  let current = null;
  for (; i < lines.length; i++) {
    const line = lines[i];
    const h = line.match(HEADING_RE);
    if (h) { heading = h[2].trim(); current = null; continue; }
    const t = line.match(TODO_RE);
    const w = !t && line.match(TODO_WORD_RE);
    if (t || w) {
      const indent = t ? t[1].length : 0;
      const raw = (t ? t[3] : w[1]).trim();
      const item = parseItem(raw, { area, heading, done: !!t && t[2].toLowerCase() === 'x', line: i + 1, sourceName, indent });
      items.push(item);
      current = item;
      continue;
    }
    if (current && line.trim() && (line.match(/^\s*/)[0].length > current.indent)) {
      current.body = (current.body ? current.body + '\n' : '') + line.trim();
    } else if (!line.trim()) {
      // blank line ends a body
      current = null;
    }
  }
  return items;
}

function parseItem(raw, ctx) {
  let title = raw;
  let area = ctx.area;
  let priority = 2;
  let persona = '';
  let due = '';
  const tags = ctx.heading ? [ctx.heading] : [];
  title = title.replace(/(^|\s)#(home|work)\b/gi, (_, s, a) => { area = a.toLowerCase(); return s; });
  title = title.replace(/(^|\s)#p([123])\b/gi, (_, s, p) => { priority = Number(p); return s; });
  title = title.replace(/(^|\s)@([\w-]+)/g, (_, s, p) => { persona = p; return s; });
  title = title.replace(/(^|\s)due:(\d{4}-\d{2}-\d{2})/gi, (_, s, d) => { due = d; return s; });
  title = title.replace(/(^|\s)#([\w-]+)/g, (_, s, tag) => { tags.push(tag); return s; });
  const jira = raw.match(JIRA_RE);
  return {
    title: title.replace(/\s+/g, ' ').trim(),
    body: '',
    area,
    status: ctx.done ? 'done' : 'backlog',
    priority,
    persona,
    due_date: due,
    tags: [...new Set(tags)],
    jira_key: jira ? jira[0].toUpperCase() : '',
    source: 'markdown',
    source_ref: `${ctx.sourceName}#${ctx.line}`,
    indent: ctx.indent,
  };
}

export function importMarkdown(db, text, opts = {}) {
  const items = parseMarkdown(text, opts);
  let created = 0, skipped = 0, updated = 0;
  for (const it of items) {
    if (!it.title) { skipped++; continue; }
    const existing = get(db, "SELECT id, status FROM tickets WHERE source = 'markdown' AND source_ref = ?", it.source_ref);
    let agentId = null;
    if (it.persona) {
      const a = get(db, "SELECT id FROM agents WHERE lower(replace(name, ' ', '-')) = lower(?) OR lower(name) = lower(?)", it.persona, it.persona);
      agentId = a?.id ?? null;
    }
    if (existing) {
      // Same file, same line: refresh title/body/done state only.
      run(db, "UPDATE tickets SET title=?, body=?, status = CASE WHEN status_locked=1 THEN status WHEN ? = 'done' THEN 'done' ELSE status END, updated_at=datetime('now') WHERE id=?",
        it.title, it.body, it.status, existing.id);
      updated++;
      continue;
    }
    const r = run(db, `INSERT INTO tickets (title, body, area, status, priority, source, source_ref, jira_key, tags, due_date, agent_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      it.title, it.body, it.area, it.status, it.priority, it.source, it.source_ref, it.jira_key, JSON.stringify(it.tags), it.due_date, agentId);
    addEvent(db, r.lastInsertRowid, 'created', `imported from ${it.source_ref}`);
    created++;
  }
  return { parsed: items.length, created, updated, skipped };
}

export function importMarkdownFile(db, filePath, opts = {}) {
  const text = fs.readFileSync(filePath, 'utf8');
  return importMarkdown(db, text, { sourceName: filePath, ...opts });
}
