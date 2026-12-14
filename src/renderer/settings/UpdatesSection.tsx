// Settings → Updates: the automatic-check switch, Check now, one line of status (the wording lives in update-text.ts) and, once an update
// is downloaded, Restart now. The state itself arrives with the app's status. Every rejected `api` call shows `errorText(e)`.
import { useState } from 'react';
import type { AppStatus } from '../../shared/ipc';
import { api } from '../api';
import { errorText } from '../format';
import { RestartButton } from '../RestartButton';
import { updateText } from '../update-text';

export function UpdatesSection({ status }: { status: AppStatus | null }) {
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);   // why Restart now did nothing
  const [busy, setBusy] = useState(false);

  if (status === null) {
    return (
      <section className="settings-section">
        <h2>Updates</h2>
        <p className="settings-note">Loading…</p>
      </section>
    );
  }

  const { update } = status;
  const kind = update.state.kind;

  function run(call: () => Promise<unknown>) {
    setBusy(true);
    call().then(() => setError(null), e => setError(errorText(e))).finally(() => setBusy(false));
  }

  return (
    <section className="settings-section">
      <h2>Updates</h2>
      <label className="settings-row">
        <input type="checkbox" data-testid="update-auto" checked={update.auto} disabled={busy}
          onChange={e => run(() => api.setAutoUpdate(e.target.checked))} />
        <span>Check for updates automatically</span>
      </label>
      <div className="settings-row">
        <button type="button" data-testid="update-check" disabled={busy || kind === 'unsupported' || kind === 'checking' || kind === 'downloading' || kind === 'ready'}
          onClick={() => run(() => api.checkForUpdates())}>Check now</button>
        {kind === 'ready' && <RestartButton status={status} onOutcome={setOutcome} />}
      </div>
      <p className="settings-status" data-testid="update-text">{updateText(update)}</p>
      {outcome !== null && <p className="settings-note" role="status">{outcome}</p>}
      {error !== null && <p className="settings-error">{error}</p>}
    </section>
  );
}
