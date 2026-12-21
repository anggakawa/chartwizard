// Opening intraday.sqlite at start-up. The file holds history that may no longer be fetchable, so it is never recreated over:
// one that cannot be opened is moved aside under a dated name, and the newest good backup takes its place when there is one.
import { existsSync, renameSync } from 'node:fs';
import { basename } from 'node:path';
import { newestGoodBackup, restoreBackup } from '../db/backup';
import { openIntradayStoreDb } from '../db/intraday-store';
import { checkDbFile, type Db } from '../db/open';
import type { Log } from '../log';

/** What happened to a damaged file, for the log and for Settings; null when the file was fine or new. */
export type IntradayStoreRecovery = { movedTo: string; restoredFrom: string | null };

/** `intraday.sqlite` beside the dated name it is moved to: `intraday.damaged-20261218T093015.sqlite`. */
function asideName(file: string, now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '');
  return file.replace(/\.sqlite$/i, `.damaged-${stamp}.sqlite`);
}

/**
 * Opens (creating and migrating) the intraday store. A file that is not a healthy database is renamed aside first, with its
 * `-wal` and `-shm`, and nothing of it is deleted; the newest daily backup that passes its check is then copied into its place.
 * Throws when the file cannot be moved or the database cannot be opened: the app then runs without stored intraday bars.
 */
export function openIntradayStoreSafely(
  file: string, backupDir: string, log: Log, now: Date, prechecked?: 'ok' | 'missing' | 'corrupt',
): { store: Db; recovery: IntradayStoreRecovery | null } {
  let state: 'ok' | 'missing' | 'corrupt';
  if (prechecked !== undefined) {
    state = prechecked;
  } else {
    try {
      state = checkDbFile(file);
    } catch {
      state = 'corrupt';
    }
  }
  let recovery: IntradayStoreRecovery | null = null;
  if (state === 'corrupt') {
    const movedTo = asideName(file, now);
    renameSync(file, movedTo);
    for (const suffix of ['-wal', '-shm']) if (existsSync(file + suffix)) renameSync(file + suffix, movedTo + suffix);
    const backup = newestGoodBackup(backupDir, 'intraday');
    if (backup !== null) restoreBackup(backup, file);
    recovery = { movedTo, restoredFrom: backup };
    log.error(
      `intraday.sqlite could not be read and was moved to ${basename(movedTo)}; `
      + (backup === null ? 'there is no backup, so storage starts again' : `the backup ${basename(backup)} took its place`),
    );
  }
  return { store: openIntradayStoreDb(file), recovery };
}
