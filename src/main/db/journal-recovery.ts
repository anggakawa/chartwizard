// Recovers a corrupt journal.sqlite at startup from the newest good daily journal backup, or moves it aside so a fresh
// journal can be created. The market database is never touched here.
import { renameSync, rmSync } from 'node:fs';
import { basename } from 'node:path';
import { newestGoodBackup, restoreBackup } from './backup';
import { checkDbFile } from './open';

export type JournalRecoveryResult = 'ok' | 'missing' | 'restored' | 'fresh' | 'damaged-kept';

export function prepareJournalFile(
  paths: { journalFile: string; backupDir: string },
  logger: { warn(message: string, error?: unknown): void },
  now: Date = new Date(),
  prechecked?: ReturnType<typeof checkDbFile>,
): JournalRecoveryResult {
  let state: ReturnType<typeof checkDbFile>;
  if (prechecked !== undefined) {
    state = prechecked;
  } else {
    try {
      state = checkDbFile(paths.journalFile);
    } catch (e) {
      logger.warn('journal.sqlite health check failed; the normal open will report it', e);
      return 'ok';
    }
  }
  if (state !== 'corrupt') return state;
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const damaged = `${paths.journalFile.replace(/\.sqlite$/i, '')}.damaged-${stamp}.sqlite`;
  try {
    renameSync(paths.journalFile, damaged);
    rmSync(`${paths.journalFile}-wal`, { force: true });
    rmSync(`${paths.journalFile}-shm`, { force: true });
  } catch (e) {
    logger.warn('journal.sqlite is damaged and could not be moved aside', e);
    return 'damaged-kept';
  }
  const backup = newestGoodBackup(paths.backupDir, 'journal');
  if (backup !== null) {
    try {
      restoreBackup(backup, paths.journalFile);
      logger.warn(`journal.sqlite was damaged; restored ${basename(backup)}; damaged copy kept as ${basename(damaged)}`);
      return 'restored';
    } catch (e) {
      logger.warn('the newest journal backup could not be restored; trying a fresh journal', e);
    }
  }
  logger.warn(`journal.sqlite was damaged and no good backup restored; a fresh journal will be created; damaged copy kept as ${basename(damaged)}`);
  return 'fresh';
}
