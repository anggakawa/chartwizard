// Opening orderflow.sqlite at start-up (spec §4.4). The file holds what cannot be downloaded again, so it is never recreated over:
// one that cannot be opened is moved aside under a dated name, and the newest good backup takes its place when there is one.
import { existsSync, renameSync } from 'node:fs';
import { basename } from 'node:path';
import { newestGoodBackup, restoreBackup } from '../db/backup';
import { openOrderflowDb } from '../db/orderflow';
import { checkDbFile, type Db } from '../db/open';
import type { Log } from '../log';

/** What happened to a damaged file, for the log and for Settings; null when the file was fine or new. */
export type OrderflowRecovery = { movedTo: string; restoredFrom: string | null };

/** `orderflow.sqlite` beside the dated name it is moved to: `orderflow.damaged-20261120T093015.sqlite`. */
function asideName(file: string, now: Date): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '');
  return file.replace(/\.sqlite$/i, `.damaged-${stamp}.sqlite`);
}

/**
 * Opens (creating and migrating) the order-flow database. A file that is not a healthy database is renamed aside first, with its
 * `-wal` and `-shm`, and nothing of it is deleted; the newest daily backup that passes its check is then copied into its place.
 * Throws when the file cannot be moved or the database cannot be opened: the app then runs without order flow.
 */
export function openOrderflowSafely(
  file: string, backupDir: string, log: Log, now: Date, prechecked?: 'ok' | 'missing' | 'corrupt',
): { of: Db; recovery: OrderflowRecovery | null } {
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
  let recovery: OrderflowRecovery | null = null;
  if (state === 'corrupt') {
    const movedTo = asideName(file, now);
    renameSync(file, movedTo);
    for (const suffix of ['-wal', '-shm']) if (existsSync(file + suffix)) renameSync(file + suffix, movedTo + suffix);
    const backup = newestGoodBackup(backupDir, 'orderflow');
    if (backup !== null) restoreBackup(backup, file);
    recovery = { movedTo, restoredFrom: backup };
    log.error(
      `orderflow.sqlite could not be read and was moved to ${basename(movedTo)}; `
      + (backup === null ? 'there is no backup, so collection starts again' : `the backup ${basename(backup)} took its place`),
    );
  }
  return { of: openOrderflowDb(file), recovery };
}
