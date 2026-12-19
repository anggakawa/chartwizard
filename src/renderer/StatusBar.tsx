import { useEffect, useState } from 'react';
import type { AppStatus } from '../shared/ipc';
import { api } from './api';
import { FOOTER_NOTE } from './copy';
import { errorText } from './format';
import { RestartButton } from './RestartButton';
import { useLiveStatus } from './status-store';
import { statusSegments } from './status-text';

/** How long the outcome of a manual sync stays in the bar. */
const OUTCOME_MS = 10_000;

/** The bottom bar: data date and progress on the left, the Restart now prompt once an update is downloaded, the footer note on the right. */
export function StatusBar({ status: statusProp }: { status: AppStatus | null }) {
  const status = useLiveStatus(true, statusProp);
  // An object, so that a second outcome with the same text still restarts the timer.
  const [outcome, setOutcome] = useState<{ text: string } | null>(null);
  // True from the click until the outcome arrives: the sync shows in `status` only a moment after the click.
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (outcome === null) return;
    const timer = setTimeout(() => setOutcome(null), OUTCOME_MS);
    return () => clearTimeout(timer);
  }, [outcome]);

  function syncNow() {
    setBusy(true);
    api.syncNow().then(
      r => setOutcome({ text: r.message }),
      e => setOutcome({ text: errorText(e) }),
    ).finally(() => setBusy(false));
  }

  return (
    <footer className="app-footer status-bar">
      {status !== null && <span data-testid="status-text">{statusSegments(status).join(' · ')}</span>}
      <button type="button" disabled={busy || (status?.sync.running ?? false)} onClick={syncNow}>Sync now</button>
      {outcome !== null && outcome.text !== '' && <span className="status-outcome" role="status">{outcome.text}</span>}
      {status !== null && status.update.state.kind === 'ready' && (
        <span className="update-prompt">
          <span data-testid="update-prompt">Chartwizard {status.update.state.version} is ready.</span>
          <RestartButton status={status} onOutcome={text => setOutcome(text === null ? null : { text })} />
        </span>
      )}
      <span className="footer-note" data-testid="footer-note">{FOOTER_NOTE}</span>
    </footer>
  );
}
