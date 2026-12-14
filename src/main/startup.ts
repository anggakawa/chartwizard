// Start-up decisions that need no Electron: the single-instance lock, what to do with the database file, the
// restore-on-restart argument and the fatal-error text. src/main/index.ts carries them out.

/** The part of Electron's `app` the lock needs; the real one satisfies it structurally. */
export type InstanceApp = { setPath(name: string, path: string): void; requestSingleInstanceLock(): boolean; quit(): void };

/**
 * Sets `userData` first, because Electron keys the single-instance lock on it (so a test or dev profile under
 * `IDX_CHART_USER_DATA` never collides with the installed app), then takes the lock. Without it, quits and returns false.
 */
export function claimSingleInstance(app: InstanceApp, userData: string): boolean {
  app.setPath('userData', userData);
  if (app.requestSingleInstanceLock()) return true;
  app.quit();
  return false;
}

export type StartupDb = { action: 'open' } | { action: 'offer-restore'; backup: string } | { action: 'offer-reset' };

/** A healthy or missing file is opened (a missing one is created); a corrupt one offers the newest good backup, else a fresh start. */
export function startupDbAction(check: 'ok' | 'missing' | 'corrupt', newestBackup: string | null): StartupDb {
  if (check !== 'corrupt') return { action: 'open' };
  return newestBackup === null ? { action: 'offer-reset' } : { action: 'offer-restore', backup: newestBackup };
}

export type HeadlessDb = { action: 'open' } | { action: 'restore'; backup: string } | { action: 'fail'; reason: string };

/**
 * The headless answer to `startupDbAction`, where nobody is there to click: the dialog's own default (restore the newest good
 * backup) when there is one, and otherwise a failure. An empty database is never started on its own, because the
 * damaged file may still be worth recovering by hand.
 */
export function headlessDbAction(a: StartupDb): HeadlessDb {
  switch (a.action) {
    case 'open': return a;
    case 'offer-restore': return { action: 'restore', backup: a.backup };
    case 'offer-reset':
      return { action: 'fail', reason: 'The market database is damaged and there is no good backup to restore. The file is left as it is.' };
  }
}

/** Where a corrupt database is kept aside, e.g. `market.sqlite.corrupt-20261013T010203Z` (UTC). */
export function corruptCopyName(dbFile: string, now: Date): string {
  const stamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  return `${dbFile}.corrupt-${stamp}`;
}

/** Settings → Restore relaunches the app with this argument; the restore runs before anything opens the database. */
export const RESTORE_ARG = '--restore-from=';

/** The backup to restore on this start: the non-empty value after `RESTORE_ARG`, or null. */
export function restoreArg(argv: readonly string[]): string | null {
  for (const a of argv) if (a.startsWith(RESTORE_ARG) && a.length > RESTORE_ARG.length) return a.slice(RESTORE_ARG.length);
  return null;
}

/** The arguments to relaunch with so that the next start restores `file`: `argv` without an earlier restore argument, plus the new one. */
export function relaunchArgs(argv: readonly string[], file: string): string[] {
  return [...argv.filter(a => !a.startsWith(RESTORE_ARG)), `${RESTORE_ARG}${file}`];
}

/** How often, and how far apart, `retryWhileBusy` tries again: at most 2 s in all. */
const BUSY_RETRIES = 10;
const BUSY_RETRY_MS = 200;

/** The errors Windows gives while another process (the previous run, still exiting) holds the file. */
function isBusy(e: unknown): boolean {
  const code = typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined;
  return code === 'EBUSY' || code === 'EPERM';
}

/**
 * Runs `op`; while it fails with EBUSY or EPERM, runs it again after `sleep(200)`, up to 10 more times. Any other error,
 * or the last busy one, is thrown. The start-up restore runs through it: the previous run may not have let go of the files yet.
 */
export async function retryWhileBusy<T>(op: () => T, sleep: (ms: number) => Promise<void>): Promise<T> {
  for (let retry = 0; ; retry++) {
    try {
      return op();
    } catch (e) {
      if (retry >= BUSY_RETRIES || !isBusy(e)) throw e;
    }
    await sleep(BUSY_RETRY_MS);
  }
}

/**
 * The error box for a start-up that failed (a locked file, an `openDb` failure, a restore that could not run). It never
 * offers a restore: a healthy database that is merely locked must not be replaced.
 */
export function fatalStartupMessage(e: unknown, dbFile: string): { title: string; text: string } {
  const reason = e instanceof Error ? e.message : String(e);
  return {
    title: 'Chartwizard could not start',
    text: `${reason}\n\nIf another program is using ${dbFile}, close it and start Chartwizard again.`,
  };
}
