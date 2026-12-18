import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { wibDate } from '../sync/dates';
import { checkDbFile } from './open';
import type { Db } from './open';

export const KEEP_BACKUPS = 3;

/** The daily backups of one database: `market` for market.sqlite, `orderflow` for orderflow.sqlite, `intraday` for intraday.sqlite, `journal` for journal.sqlite. */
export type BackupKind = 'market' | 'orderflow' | 'intraday' | 'journal';
const backupName = (kind: BackupKind): RegExp => new RegExp(`^${kind}-\\d{8}\\.sqlite$`);

/** The file a manual backup of the market database carries the order flow in: `x.sqlite` gives `x-orderflow.sqlite`. */
export function orderflowSibling(file: string): string {
  return /\.sqlite$/i.test(file) ? file.replace(/\.sqlite$/i, '-orderflow.sqlite') : `${file}-orderflow.sqlite`;
}

/** The file a manual backup of the market database carries the trading journal in: `x.sqlite` gives `x-journal.sqlite`. */
export function journalSibling(file: string): string {
  return /\.sqlite$/i.test(file) ? file.replace(/\.sqlite$/i, '-journal.sqlite') : `${file}-journal.sqlite`;
}

/**
 * Writes a consistent copy of the open database, WAL contents included, using SQLite's online backup.
 * The copy is staged next to `destFile` and renamed into place, so a failed copy never leaves a partial file under the final name.
 * It is switched out of WAL mode first: SQLite carries the WAL flag over, and a WAL-flagged copy grows `-wal`/`-shm` files
 * whenever it is opened, which pruning would never remove. A copy that fails `checkDbFile` (the database went bad mid-session) is
 * removed and the call throws, so it can never rotate the good backups out.
 */
export async function backupTo(db: Db, destFile: string): Promise<void> {
  mkdirSync(dirname(destFile), { recursive: true });
  const staged = `${destFile}.tmp`;
  try {
    await db.backup(staged);
    const copy = new Database(staged);
    try {
      copy.pragma('journal_mode = DELETE');
    } finally {
      copy.close();
    }
    if (checkDbFile(staged) !== 'ok') throw new Error('backup copy failed its integrity check');
    renameSync(staged, destFile);
  } catch (e) {
    rmSync(staged, { force: true });
    throw e;
  }
}

const inFlightDaily = new Map<string, Promise<string | null>>();

/**
 * Takes the backup for the WIB day of `now` unless that day already has one, then keeps only the newest `KEEP_BACKUPS`.
 * Returns the new file's path, or `null` when the day was already backed up. `kind` names the database: each kind has its own files.
 * Concurrent calls targeting the same daily file share one in-flight backup so startup and post-sync runs never collide on `.tmp`.
 */
export async function dailyBackup(db: Db, dir: string, now: Date, kind: BackupKind = 'market'): Promise<string | null> {
  const file = join(dir, `${kind}-${wibDate(now)}.sqlite`);
  if (existsSync(file)) return null;
  const active = inFlightDaily.get(file);
  if (active) return active;
  const task = (async (): Promise<string | null> => {
    if (existsSync(file)) return null;
    await backupTo(db, file);
    for (const old of listBackups(dir, kind).slice(KEEP_BACKUPS)) {
      try {
        rmSync(old, { force: true });
      } catch {
        // A locked old backup must not turn a successful backup into a failure; the next run prunes it again.
      }
    }
    return file;
  })();
  inFlightDaily.set(file, task);
  try {
    return await task;
  } finally {
    inFlightDaily.delete(file);
  }
}

/** Full paths of the backup files in `dir`, newest first (`yyyymmdd` sorts as text). `[]` when the folder is missing. */
export function listBackups(dir: string, kind: BackupKind = 'market'): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if ((e as { code?: unknown }).code === 'ENOENT') return [];
    throw e;
  }
  return names
    .filter((n) => backupName(kind).test(n))
    .sort()
    .reverse()
    .map((n) => join(dir, n));
}

/** The newest backup that passes `checkDbFile`; corrupt, locked and unreadable files are skipped. */
export function newestGoodBackup(dir: string, kind: BackupKind = 'market'): string | null {
  for (const file of listBackups(dir, kind)) {
    try {
      if (checkDbFile(file) === 'ok') return file;
    } catch {
      // Locked or unreadable: fall back to the next older backup.
    }
  }
  return null;
}

/**
 * Replaces `dbFile` with a verified copy of `backupFile` and removes the stale `-wal` and `-shm` files.
 * The caller must close the database first. Throws, touching nothing, when the backup is not a healthy database.
 */
export function restoreBackup(backupFile: string, dbFile: string): void {
  const state = checkDbFile(backupFile);
  if (state !== 'ok') throw new Error(`Backup ${basename(backupFile)} is ${state}; the database was not restored`);
  mkdirSync(dirname(dbFile), { recursive: true });
  const staged = `${dbFile}.restore`;
  try {
    copyFileSync(backupFile, staged);
    // A leftover WAL belongs to the file being replaced and must never be replayed onto the restored one.
    rmSync(`${dbFile}-wal`, { force: true });
    rmSync(`${dbFile}-shm`, { force: true });
    renameSync(staged, dbFile);
  } catch (e) {
    rmSync(staged, { force: true });
    throw e;
  }
}
