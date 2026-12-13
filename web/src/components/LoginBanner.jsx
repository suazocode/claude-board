import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useToast } from '../lib/toast.jsx';

const MESSAGES = {
  signed_out: 'Claude is signed out, so runs will fail.',
  wrong_kind: 'Claude is signed in with an API-billing key, which board runs cannot use.',
};
const SLOW_MS = 60000; // while everything is fine
const FAST_MS = 15000; // while the banner is up, so it goes away soon after you sign in

// Tells you when `claude -p` has no usable login, with the command that fixes it. Hidden while the login is fine or unknown.
export default function LoginBanner() {
  const toast = useToast();
  const [s, setS] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setS(await api('GET', '/api/login')); } catch { /* the banner is a nicety: stay quiet if the server does not answer */ } }, []);
  const shown = !!(s && MESSAGES[s.state]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState !== 'hidden') load(); }, shown ? FAST_MS : SLOW_MS);
    return () => clearInterval(t);
  }, [load, shown]);
  if (!shown) return null;
  const recheck = async () => {
    setBusy(true);
    try { const r = await api('POST', '/api/login/check'); setS(r); if (!MESSAGES[r.state]) toast('Claude is signed in'); else toast('Still not signed in'); }
    catch (e) { toast(e.message); }
    finally { setBusy(false); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(s.command); toast('Command copied'); } catch { toast('Could not copy: select the command and copy it'); } };
  return (
    <div role="alert" className="mb-4 rounded-xl border border-p1/40 bg-p1/10 px-4 py-3 text-sm">
      <div className="font-medium text-p1">{MESSAGES[s.state]}</div>
      <p className="mt-1 text-xs text-muted">In a terminal, run this and finish the sign-in in the browser. Choose the Claude account, not the Console.</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 select-all break-all rounded-lg bg-line/40 px-2 py-1 text-xs">{s.command}</code>
        <button type="button" onClick={copy} className="rounded-lg border border-line px-2.5 py-1 text-xs hover:bg-line/50">Copy</button>
        <button type="button" onClick={recheck} disabled={busy} className="rounded-lg border border-line px-2.5 py-1 text-xs hover:bg-line/50 disabled:opacity-50">{busy ? 'Checking…' : 'Check again'}</button>
      </div>
    </div>
  );
}
