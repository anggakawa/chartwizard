// The Invezgo API key row of Settings: saving a key asks for the Invezgo notice first; a rejected save is shown by the notice
// dialog, which stays open. The typed key is cleared once saved or when the dialog or Replace is cancelled, and never shown or
// logged. Drawn once, under Providers: broker summary and order flow use the same key.
import { useState } from 'react';
import { INVEZGO_NOTICE_TITLE, invezgoNoticeParagraphs } from '../../shared/data-notice';
import type { InvezgoView } from '../../shared/invezgo';
import type { SettingsView } from '../../shared/ipc';
import { api } from '../api';
import { DataNoticeDialog } from '../DataNoticeDialog';
import { errorText } from '../format';
import { invezgoAccountText } from './invezgo-text';

type Props = { view: InvezgoView; onSettings(s: SettingsView): void; onError(message: string | null): void };

export function InvezgoKeyRow({ view, onSettings, onError }: Props) {
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const askForKey = !view.hasKey || replacing;

  /** Saves the typed key and clears the box only once it is saved; a rejection propagates to the dialog, which shows it. */
  async function agree() {
    const s = await api.saveInvezgoKey(key);
    setKey('');
    setAsking(false);
    setReplacing(false);
    onError(null);
    onSettings(s);
    // A saved key whose account could not be read is asked again, so a bad key says why.
    if (s.invezgo !== null && s.invezgo.account === null) api.refreshInvezgoAccount().then(onSettings, e => onError(errorText(e)));
  }

  function remove() {
    setBusy(true);
    api.clearInvezgoKey().then(s => { onSettings(s); onError(null); }, e => onError(errorText(e))).finally(() => setBusy(false));
  }

  return (
    <>
      {askForKey ? (
        <div className="settings-row">
          <input type="password" aria-label="Invezgo API key" data-testid="invezgo-key" autoComplete="off" spellCheck={false}
            value={key} onChange={e => setKey(e.target.value)} />
          <button type="button" className="btn btn-primary" data-testid="invezgo-save" disabled={busy || key.trim() === ''}
            onClick={() => setAsking(true)}>Save</button>
          {replacing && <button type="button" disabled={busy} onClick={() => { setReplacing(false); setKey(''); }}>Cancel</button>}
        </div>
      ) : (
        <div className="settings-row">
          <span className="settings-status" data-testid="invezgo-key">Key saved: {view.keyMask}</span>
          <button type="button" disabled={busy} onClick={() => setReplacing(true)}>Replace</button>
          <button type="button" data-testid="invezgo-remove" disabled={busy} onClick={remove}>Remove</button>
        </div>
      )}
      <p className="settings-note">Removing the key stops every download and keeps what was collected.</p>
      <p className="settings-note" data-testid="invezgo-account">{invezgoAccountText(view.account)}</p>
      {asking && <DataNoticeDialog title={INVEZGO_NOTICE_TITLE} paragraphs={invezgoNoticeParagraphs()} onAgree={agree} onCancel={() => { setAsking(false); setKey(''); }} />}
    </>
  );
}
