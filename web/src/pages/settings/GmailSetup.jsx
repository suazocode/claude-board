import { useState } from 'react';
import { api } from '../../api.js';
import Field from '../../components/Field.jsx';
import ConnectClaude from './ConnectClaude.jsx';

const Out = ({ href, children }) => <a className="text-accent hover:underline" href={href} target="_blank" rel="noreferrer">{children}</a>;

export default function GmailSetup({ form, set, row, secret, busy, act, save, toast }) {
  const [email, setEmail] = useState(row.account || '');
  const [password, setPassword] = useState('');
  const claude = form.gmail_source === 'claude';
  const connect = () => act(async () => {
    await api('PUT', '/api/secrets/gmail_password', { email: email.trim(), password });
    setPassword('');
    await save({ use_gmail: '1', gmail_source: 'code' });
    const r = await api('POST', '/api/comms/gmail/refresh');
    toast(r.last_error ? `Gmail: ${r.last_error}` : `Gmail connected: ${r.items?.length ?? 0} to address`);
  });
  return (
    <>
      <Field id="s-gmail-source" label="Who checks Gmail">
        <select id="s-gmail-source" className="input" value={claude ? 'claude' : 'code'} onChange={set('gmail_source')}>
          <option value="code">The board itself, with an app password (no tokens)</option>
          <option value="claude">Claude's Gmail connection (uses tokens on every check)</option>
        </select>
      </Field>
      {claude ? <>
        <p className="mt-2 text-xs text-muted">Claude reads the mail and judges which ones need an answer.</p>
        <ConnectClaude label="Gmail" refresh="/api/comms/gmail/refresh" values={{ use_gmail: '1', gmail_source: 'claude' }} row={row} busy={busy} act={act} save={save} toast={toast} />
      </> : <>
        <p className="mt-2 text-xs text-muted">Lists inbox conversations where a person wrote last. Newsletters, mailing lists, automatic mail and the Promotions, Social, Updates and Forums tabs are left out by fixed rules. The rules cannot judge what needs an answer, so press Done on the rest.</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs">
          <li>Turn on <Out href="https://myaccount.google.com/signinoptions/two-step-verification">2-Step Verification</Out> for your Google account, if it is off.</li>
          <li>Create an <Out href="https://myaccount.google.com/apppasswords">app password</Out>, named for example Claude Board, and copy the 16 characters.</li>
          <li>Paste it here. Work and school accounts often do not offer app passwords; use Claude's connection there.</li>
        </ol>
        {secret?.set && <p className="mt-2 text-xs">Signed in as {secret.user?.name || '?'}. To change the account or the password, enter both again.</p>}
        <div className="grid grid-cols-2 gap-3">
          <Field id="s-gmail-email" label="Gmail address"><input id="s-gmail-email" type="email" autoComplete="off" className="input" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field id="s-gmail-password" label="App password"><input id="s-gmail-password" type="password" autoComplete="off" className="input font-mono text-xs" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        </div>
        <button type="button" className="btn mt-2" aria-label={busy ? undefined : secret?.set ? 'Sign in again to Gmail' : 'Connect Gmail with this password'} onClick={connect} disabled={busy || !email.trim() || !password.trim()}>{busy ? 'Signing in…' : secret?.set ? 'Sign in again' : 'Connect'}</button>
        <p className="mt-2 text-xs text-muted">An app password gives full access to your mail. The board only reads with it, and sends it only to imap.gmail.com. It is kept in the macOS Keychain (on Windows, in a file only your Windows account can decrypt). You can revoke it on the same Google page at any time.</p>
      </>}
      <div className="mt-2 grid grid-cols-2 gap-3">
        {claude
          ? <Field id="s-gmail-poll" label="Check every (minutes, 15–720)"><input id="s-gmail-poll" type="number" min="15" max="720" step="15" className="input" value={form.comms_poll_min ?? ''} onChange={set('comms_poll_min')} /></Field>
          : <Field id="s-gmail-poll" label="Check every (minutes, 1–60)"><input id="s-gmail-poll" type="number" min="1" max="60" step="1" className="input" value={form.gmail_poll_min ?? ''} onChange={set('gmail_poll_min')} /></Field>}
        <Field id="s-gmail-days" label="Look back (days, 1–30)"><input id="s-gmail-days" type="number" min="1" max="30" step="1" className="input" value={form.comms_days ?? ''} onChange={set('comms_days')} /></Field>
      </div>
      <p className="mt-1 text-xs text-muted">The sender, subject and first lines are kept in this computer's board database. Look back is shared with Teams.</p>
    </>
  );
}
