import { ago } from '../../lib/format.js';

// "Set · signed in as …", with an optional button that removes the token.
export default function TokenLine({ secret, loading, name, label, onClear, busy }) {
  return (
    <div className="mt-2 text-xs">
      {secret?.set
        ? <span>Set · signed in as {name || '?'} · checked {ago(secret.checked_at)}{onClear && <button type="button" className="ml-2 rounded-md border border-line px-2 py-0.5 text-xs text-muted hover:border-accent hover:text-accent" aria-label={`Clear ${label} token`} onClick={onClear} disabled={busy}>Clear</button>}</span>
        : <span className="text-muted">{secret?.error || (loading ? 'Checking…' : 'Not set')}</span>}
    </div>
  );
}
