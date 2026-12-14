// Settings → Arthara live data: the paid add-on's state, price and the Activate or Renew button. The wording lives in
// arthara-addon-text.ts. Nothing shows when the add-on switch is turned off. After the button opens the browser, the view is
// read again every 10 s (the main process polls the relay the same way) until the add-on is active, for up to 30 minutes.
import { useEffect, useState } from 'react';
import type { AddonView } from '../../shared/arthara-addon';
import type { AppStatus } from '../../shared/ipc';
import { api } from '../api';
import { errorText } from '../format';
import { addonText, withStatusSnapshot } from './arthara-addon-text';

const POLL_MS = 10_000;
const POLL_FOR_MS = 30 * 60_000;

/** `status`: the pushed app status, whose `addonSnapshot` keeps the order-flow snapshot line current after each pass. */
export function ArtharaAddonSection({ status }: { status?: AppStatus | null }) {
  const [view, setView] = useState<AddonView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const licenseState = status?.license.state;

  useEffect(() => {
    let live = true;
    api.getArtharaAddon().then(
      v => { if (live) setView(v); },
      e => { if (live) setError(errorText(e)); },
    );
    return () => { live = false; };
  }, [licenseState]);

  const state = view?.state;
  useEffect(() => {
    if (waitingSince === null) return;
    if (state === 'active') { setWaitingSince(null); return; }
    const timer = setInterval(() => {
      if (Date.now() - waitingSince >= POLL_FOR_MS) { setWaitingSince(null); return; }
      api.getArtharaAddon().then(setView, () => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waitingSince, state]);

  if (view === null || !view.enabled) return null;
  const text = addonText(withStatusSnapshot(view, status));

  function activate() {
    setBusy(true);
    api.activateArtharaAddon().then(
      v => { setView(v); setError(null); if (v.state !== 'licence_required' && v.state !== 'suspended' && v.state !== 'unreachable') setWaitingSince(Date.now()); },
      e => setError(errorText(e)),
    ).finally(() => setBusy(false));
  }

  return (
    <section className="settings-section">
      <h2>Arthara live data</h2>
      <p>{text.headline}</p>
      <p className="settings-note">{text.detail}</p>
      {text.snapshot !== null && <p className="settings-note">{text.snapshot}</p>}
      {text.button !== null && (
        <div className="settings-row">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={activate}>{text.button}</button>
        </div>
      )}
      {waitingSince !== null && <p className="settings-status">Waiting for Arthara to confirm. This page updates by itself.</p>}
      {error !== null && <p className="settings-error">{error}</p>}
    </section>
  );
}
