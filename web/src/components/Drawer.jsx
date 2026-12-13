import { useEffect, useRef } from 'react';

// rail: optional fixed column on the left (the ticket drawer's tabs). It does not scroll; the content beside it does.
export default function Drawer({ title, onClose, children, footer, rail = null }) {
  const ref = useRef(null);
  useEffect(() => { ref.current?.focus(); }, []);
  useEffect(() => {
    const on = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30 backdrop-blur-[2px]" onMouseDown={onClose}>
      <aside ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}
        className="flex h-full w-1/2 min-w-[580px] max-w-full outline-none flex-col border-l border-line bg-panel shadow-2xl">
        <header className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="text-base font-semibold">{title}</h2>
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </header>
        <div className="flex min-h-0 flex-1">
          {rail && <nav aria-label="Sections" className="w-[96px] shrink-0 border-r border-line px-2 py-3">{rail}</nav>}
          <div className="min-w-0 flex-1 overflow-auto px-5 py-3">{children}</div>
        </div>
        {footer && <footer className="flex flex-wrap gap-2 border-t border-line px-5 py-3">{footer}</footer>}
      </aside>
    </div>
  );
}
