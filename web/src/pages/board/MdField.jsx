import { useEffect, useRef } from 'react';
import Markdown from '../../components/Markdown.jsx';

// A markdown field of the ticket drawer: rendered until asked to edit, then the plain textarea. The textarea keeps
// the ids and labels the drawer always had, so Save and the field diffing are unchanged. The parent owns `editing`
// (the drawer resets it when it reloads after Save): 'focus' when the user asked to edit, plain true for a new
// ticket, so opening the drawer never steals focus. The rendered box is only a click target; the Edit button is the
// keyboard path.
export default function MdField({ id, label, value, onChange, placeholder, editing, onEdit, badge = null, minH = 'min-h-16' }) {
  const ref = useRef(null);
  useEffect(() => { if (editing === 'focus') ref.current?.focus(); }, [editing]);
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
        <textarea ref={ref} id={id} aria-label={label} className={`input ${minH}`} value={value} onChange={onChange} placeholder={placeholder}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onEdit(false); } }} />
      ) : (
        // A click that ends a text selection is reading, not a request to edit.
        <div title="Click to edit" onClick={() => { if (window.getSelection()?.isCollapsed !== false) onEdit(true); }}
          className="cursor-text rounded-lg border border-transparent px-2.5 py-1.5 hover:border-line">
          {value.trim() ? <Markdown text={value} /> : <span className="text-sm italic text-muted">{placeholder}</span>}
        </div>
      )}
    </div>
  );
}
