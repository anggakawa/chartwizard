// When the headless service quits, and what a run that lost the single-instance lock says. No `electron` import: the app
// and the process arrive from src/main/index.ts.
import type { Log } from '../log';
import type { RunMode } from './args';

export type QuitApp = { on(event: 'window-all-closed', fn: () => void): unknown; quit(): void };
export type SignalSource = { on(signal: 'SIGTERM' | 'SIGINT', fn: () => void): unknown };

/**
 * Keeps the service up when the hidden chart window closes (a `window-all-closed` listener replaces Electron's default quit),
 * and quits once on the first SIGTERM or SIGINT, so systemd's stop after a Ctrl+C does not run the cleanup twice.
 */
export function installHeadlessQuit(app: QuitApp, proc: SignalSource, log: Log): void {
  app.on('window-all-closed', () => {});
  let quitting = false;
  const stop = (signal: 'SIGTERM' | 'SIGINT') => (): void => {
    if (quitting) return;
    quitting = true;
    log.info(`${signal}: stopping`);
    app.quit();
  };
  proc.on('SIGTERM', stop('SIGTERM'));
  proc.on('SIGINT', stop('SIGINT'));
}

/** What a run that lost the single-instance lock prints to stderr before exiting 1; null for the desktop app (it focuses the window). */
export function lockRefusedMessage(mode: RunMode): string | null {
  switch (mode.kind) {
    case 'service': return 'Chartwizard is already running.';
    case 'command': return 'stop the service first: systemctl stop chartwizard';
    default: return null;
  }
}
