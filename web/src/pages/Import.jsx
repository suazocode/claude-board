import { useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../lib/toast.jsx';
import Field from '../components/Field.jsx';

export default function Import() {
  const toast = useToast();
  const [area, setArea] = useState('work');
  const [path, setPath] = useState('');
  const [text, setText] = useState('');
  const [out, setOut] = useState('');
  const [busy, setBusy] = useState(false);

  const preview = async () => {
    try {
      const items = await api('POST', '/api/import/markdown/preview', { text, area });
      setOut(`${items.length} ticket(s) would be created\n` + items.map((i) => `${i.status === 'done' ? '[x]' : '[ ]'} ${i.area} P${i.priority} ${i.title}${i.persona ? ' @' + i.persona : ''}${i.due_date ? ' due ' + i.due_date : ''}${i.tags.length ? ' #' + i.tags.join(' #') : ''}`).join('\n'));
    } catch (e) { toast(e.message); }
  };
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const body = { area };
      if (path.trim()) body.path = path.trim(); else body.text = text;
      const r = await api('POST', '/api/import/markdown', body);
      setOut(JSON.stringify(r, null, 2));
      toast(`${r.created} created, ${r.updated} updated${r.skipped ? `, ${r.skipped} skipped` : ''}`);
    } catch (e) { toast(e.message); } finally { setBusy(false); }
  };

  return (
    <div className="max-w-3xl">
      <h2 className="text-lg font-semibold">Import notes as tickets</h2>
      <p className="mt-1 text-sm text-muted">
        Paste a daily note or todo list, or give a file path on this machine. Lines like <code>- [ ] thing</code> become tickets (<code>[x]</code> = done).
        Markers on a line: <code>#home</code> <code>#work</code> <code>#p1</code>..<code>#p3</code> <code>@persona-name</code> <code>due:2026-11-20</code> <code>AC-12345</code>;
        other <code>#tags</code> and the nearest heading become tags. A front-matter line <code>area: home</code> sets the default area.
        Re-importing the same file updates the same tickets; pasted text always creates new ones.
      </p>
      <div className="grid grid-cols-[160px_1fr] gap-3">
        <Field id="i-area" label="Default area">
          <select id="i-area" className="input" value={area} onChange={(e) => setArea(e.target.value)}><option value="work">work</option><option value="home">home</option></select>
        </Field>
        <Field id="i-path" label="File path (optional, read on this machine)">
          <input id="i-path" className="input" value={path} onChange={(e) => setPath(e.target.value)} placeholder="/path/to/daily-note.md" />
        </Field>
      </div>
      <Field id="i-text" label="Or paste text (ignored when a file path is set)">
        <textarea id="i-text" className="input min-h-48 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder={'# Monday\n- [ ] Book dentist #p1 due:2026-11-12\n- [ ] Review AC-89783 PR @pr-reviewer #work'} />
      </Field>
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn" onClick={preview} disabled={!!path.trim()} title="Preview works on pasted text only">Preview</button>
        <button type="button" className="btn-primary" onClick={go} disabled={busy}>Import</button>
      </div>
      {out && <pre className="mt-3 overflow-auto rounded-lg border border-line bg-panel p-3 text-xs whitespace-pre-wrap">{out}</pre>}
    </div>
  );
}
