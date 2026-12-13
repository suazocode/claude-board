import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useToast } from '../../lib/toast.jsx';

const UNQUARANTINE = 'xattr -dr com.apple.quarantine "/Applications/Claude Board.app"';
const mb = (n) => `${(n / 1048576).toFixed(0)} MB`;

// Settings > Share this app: zips the installed app into Downloads so it can be sent to a colleague.
export default function SharePanel() {
  const toast = useToast();
  const [info, setInfo] = useState(null);
  const [made, setMade] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('GET', '/api/share').then(setInfo).catch(() => setInfo(null)); }, []);
  if (!info) return null;
  const create = async () => {
    if (busy) return;
    setBusy(true); setMade(null);
    try { const r = await api('POST', '/api/share/package'); setMade(r); toast('Copy ready in Downloads'); }
    catch (e) { toast(e.message); } finally { setBusy(false); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(UNQUARANTINE); toast('Command copied'); } catch { toast('Could not copy: select the command and copy it'); } };
  return (
    <section aria-label="Share this app" className="mt-8 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">Share this app</h3>
      <p className="mt-1 text-xs text-muted">Makes a copy of Claude Board that a colleague can install. It holds the app only: none of your tickets, agents, tokens or settings go with it, and they start with their own.</p>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
        <button type="button" className="btn" onClick={create} disabled={busy || !info.packaged}>{busy ? 'Making the copy…' : 'Create a copy for a colleague'}</button>
        <span className="text-muted">Version {info.version || '?'}{info.packaged ? ` · saves ${info.file_name} to Downloads` : ''}</span>
      </div>
      {!info.packaged && info.reason && <p className="mt-2 text-xs text-muted">{info.reason}</p>}
      {made && <p role="status" className="mt-2 text-xs">Saved <span className="font-mono">{made.path}</span> ({mb(made.size_bytes)}) and showed it in Finder. Send that file.</p>}
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer text-muted hover:text-ink">What your colleague does</summary>
        <ol className="mt-2 list-decimal space-y-2 pl-5">
          <li>Unzip the file and drag <b>Claude Board</b> into Applications. This copy is for Macs with Apple silicon.</li>
          <li>macOS will refuse the first open because the app is not notarised by Apple. In Terminal, run this once, then open the app:
            <div className="mt-1 flex items-center gap-2"><code className="select-all break-all rounded-lg bg-line/40 px-2 py-1">{UNQUARANTINE}</code><button type="button" className="rounded-lg border border-line px-2 py-1 hover:bg-line/50" onClick={copy}>Copy</button></div>
          </li>
          <li>They need the Claude desktop app installed and signed in with their Claude account (not a Console account). The board finds it by itself and shows a banner if the sign-in is missing.</li>
          <li>In Settings they add their own git folder and, if they use them, their Jira and Slack tokens.</li>
        </ol>
      </details>
    </section>
  );
}
