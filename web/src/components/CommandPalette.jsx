import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { navigate } from '../lib/router.js';

const ACTIONS = [
  { id: 'new', label: 'New ticket', hint: 'action', run: () => navigate('#board/new') },
  { id: 'home', label: 'Go to Home', hint: 'action', run: () => navigate('#home') },
  { id: 'board', label: 'Go to Board', hint: 'action', run: () => navigate('#board') },
  { id: 'agents', label: 'Go to Agents', hint: 'action', run: () => navigate('#agents') },
  { id: 'usage', label: 'Go to Usage', hint: 'action', run: () => navigate('#usage') },
  { id: 'import', label: 'Go to Import', hint: 'action', run: () => navigate('#import') },
  { id: 'settings', label: 'Go to Settings', hint: 'action', run: () => navigate('#settings') },
];

export default function CommandPalette({ open, onClose }) {
  const [q, setQ] = useState('');
  const [tickets, setTickets] = useState([]);
  const [i, setI] = useState(0);
  const listRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setQ(''); setI(0);
    let live = true;
    api('GET', '/api/tickets').then((d) => { if (live) setTickets(d); }).catch(() => { if (live) setTickets([]); });
    return () => { live = false; };
  }, [open]);

  useEffect(() => { listRef.current?.children[i]?.scrollIntoView?.({ block: 'nearest' }); }, [i]);

  if (!open) return null;
  const needle = q.trim().toLowerCase();
  const matchT = (t) => !needle || t.title.toLowerCase().includes(needle) || (t.jira_key || '').toLowerCase().includes(needle) || String(t.id) === needle.replace(/^#/, '');
  const items = [
    ...ACTIONS.filter((a) => !needle || a.label.toLowerCase().includes(needle)),
    ...tickets.filter(matchT).slice(0, 12).map((t) => ({ id: `t${t.id}`, label: t.title, hint: `#${t.id}${t.jira_key ? ' · ' + t.jira_key : ''}`, run: () => navigate(`#board/${t.id}`) })),
  ];
  const sel = items.length ? Math.min(i, items.length - 1) : -1;
  const pick = (it) => { onClose(); it.run(); };
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.max(0, Math.min(x + 1, items.length - 1))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(x - 1, 0)); }
    else if (e.key === 'Enter' && items[sel]) pick(items[sel]);
    // Stop Escape here so the Drawer's window listener does not also close the drawer behind the palette.
    else if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[18vh] backdrop-blur-sm" onMouseDown={onClose}>
      <div role="dialog" aria-label="Command palette" className="w-[560px] overflow-hidden rounded-2xl border border-line bg-panel shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <input autoFocus value={q} onChange={(e) => { setQ(e.target.value); setI(0); }} onKeyDown={onKey} aria-label="Command palette search"
          placeholder="Jump to a ticket or action…" className="w-full border-b border-line bg-transparent px-4 py-3 text-sm outline-none" />
        <ul ref={listRef} role="listbox" className="max-h-80 overflow-auto py-1">
          {items.map((it, idx) => (
            <li key={it.id} role="option" aria-selected={idx === sel} onMouseEnter={() => setI(idx)} onClick={() => pick(it)}
              className={`flex cursor-pointer items-center justify-between px-4 py-2 text-sm ${idx === sel ? 'bg-accent/10' : ''}`}>
              <span className="truncate">{it.label}</span><span className="ml-3 shrink-0 text-xs text-muted">{it.hint}</span>
            </li>
          ))}
          {!items.length && <li className="px-4 py-3 text-sm text-muted">Nothing matches</li>}
        </ul>
      </div>
    </div>
  );
}
