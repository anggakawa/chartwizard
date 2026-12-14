import { useState } from 'react';
import type { AppStatus } from '../shared/ipc';
import type { InstallResult } from '../shared/update';
import { api } from './api';
import { errorText } from './format';

/** Why Restart now did nothing, or null when the app is restarting and needs no message. */
export function installOutcomeText(r: InstallResult): string | null {
  switch (r) {
    case 'busy': return 'A sync is running. Restart once it finishes.';
    case 'not-ready': return 'The update is not ready yet.';
    case 'restarting': return null;
  }
}

/** Restart now, shared by the status bar and Settings → Updates: it installs the downloaded update and reports a refusal through `onOutcome`. */
export function RestartButton({ status, onOutcome }: { status: AppStatus; onOutcome(text: string | null): void }) {
  // True from the click until the answer arrives, so a second click cannot send a second install.
  const [installing, setInstalling] = useState(false);
  const syncRunning = status.sync.running;

  function restart() {
    setInstalling(true);
    api.installUpdate().then(
      r => onOutcome(installOutcomeText(r)),
      e => onOutcome(errorText(e)),
    ).finally(() => setInstalling(false));
  }

  return (
    <button type="button" data-testid="update-restart" disabled={installing || syncRunning} title={syncRunning ? 'Available once the sync finishes' : undefined}
      onClick={restart}>Restart now</button>
  );
}
