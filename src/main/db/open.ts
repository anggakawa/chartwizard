import Database from 'better-sqlite3';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { migrate } from './migrations';

export type Db = Database.Database;

/** Opens (creating the folder and file if needed) the market database in WAL mode and brings its schema up to date. */
export function openDb(file: string): Db {
  const inMemory = file === ':memory:';
  if (!inMemory) mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    if (!inMemory) {
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
      db.pragma('busy_timeout = 5000');
      db.pragma('cache_size = -32000');
      db.pragma('temp_store = MEMORY');
    }
    migrate(db);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/**
 * Classifies a database file without modifying it. Throws for any failure that is not corruption
 * (a busy or locked file, for example), because restoring over a healthy but locked DB would lose data.
 */
export function checkDbFile(file: string): 'ok' | 'missing' | 'corrupt' {
  if (!existsSync(file)) return 'missing';
  let db: Db | undefined;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    return db.pragma('quick_check(1)', { simple: true }) === 'ok' ? 'ok' : 'corrupt';
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && (code === 'SQLITE_NOTADB' || code.startsWith('SQLITE_CORRUPT'))) return 'corrupt';
    throw e;
  } finally {
    db?.close();
  }
}
