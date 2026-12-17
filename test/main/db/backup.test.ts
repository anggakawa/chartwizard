import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEEP_BACKUPS, backupTo, dailyBackup, journalSibling, listBackups, newestGoodBackup, restoreBackup } from '../../../src/main/db/backup';
import { openJournalDb } from '../../../src/main/db/journal';
import { storeFlowDay } from '../../../src/main/db/foreign-flow';
import { checkDbFile, openDb } from '../../../src/main/db/open';
import type { Db } from '../../../src/main/db/open';
import { getSetting, setSetting } from '../../../src/main/db/settings';

// The real check, observable, so one test can make the staged copy fail it.
vi.mock('../../../src/main/db/open', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/main/db/open')>();
  return { ...actual, checkDbFile: vi.fn(actual.checkDbFile) };
});

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const GARBAGE = 'garbage '.repeat(500);
const name = (day: string): string => `market-${day.replaceAll('-', '')}.sqlite`;

describe('journal backup', () => {
  it('names the journal sibling beside a manual backup and backs up journal.sqlite in its own daily files', async () => {
    expect(journalSibling(join('dir', 'chartwizard-backup-20261012.sqlite'))).toBe(join('dir', 'chartwizard-backup-20261012-journal.sqlite'));
    const dir = tmp();
    const jdb = openJournalDb(join(dir, 'journal.sqlite'));
    jdb.prepare(`INSERT INTO trading_books (id, name, kind, currency, status, version, state_json, created_at, updated_at, archived_at)
      VALUES ('b1', 'Paper IDR', 'paper', 'IDR', 'active', 0, '{}', 1, 1, NULL)`).run();
    const dest = join(dir, 'manual.sqlite');
    await backupTo(jdb, dest);
    await dailyBackup(jdb, join(dir, 'backups'), new Date('2026-10-12T03:00:00Z'), 'journal');
    expect(listBackups(join(dir, 'backups'), 'journal').map(f => basename(f))).toEqual(['journal-20261012.sqlite']);
    jdb.close();
    const copy = openJournalDb(dest);
    expect(copy.prepare('SELECT name FROM trading_books WHERE id = ?').pluck().get('b1')).toBe('Paper IDR');
    copy.close();
  });
});

describe('backupTo', () => {
  it('copies committed rows that still sit in the WAL, with the database open', async () => {
    const dir = tmp();
    const db = openDb(join(dir, 'market.sqlite'));
    setSetting(db, 'watchlist', '["BBCA"]');
    expect(existsSync(join(dir, 'market.sqlite-wal'))).toBe(true);
    const dest = join(dir, 'nested', 'copy.sqlite');
    await backupTo(db, dest);
    db.close();
    const copy = new Database(dest, { readonly: true, fileMustExist: true });
    expect(copy.prepare("SELECT value FROM settings WHERE key = 'watchlist'").pluck().get()).toBe('["BBCA"]');
    copy.close();
    expect(readdirSync(join(dir, 'nested'))).toEqual(['copy.sqlite']);
  });

  it('carries the foreign-flow tables', async () => {
    const dir = tmp();
    const db = openDb(join(dir, 'market.sqlite'));
    storeFlowDay(db, 20261016, [{ code: 'BBCA', buy: 10, sell: 4, avgPrice: 5000 }], '2026-10-16T11:00:00.000Z');
    const dest = join(dir, 'copy.sqlite');
    await backupTo(db, dest);
    db.close();
    const copy = new Database(dest, { readonly: true, fileMustExist: true });
    expect(copy.prepare('SELECT code, date, buy, sell FROM foreign_flow').all()).toEqual([{ code: 'BBCA', date: 20261016, buy: 10, sell: 4 }]);
    expect(copy.prepare('SELECT status FROM foreign_flow_days').pluck().all()).toEqual(['ok']);
    copy.close();
  });

  it('leaves no partial file behind when the copy fails', async () => {
    const dir = tmp();
    const failing = {
      backup: async (file: string) => {
        writeFileSync(file, 'half a database');
        throw new Error('disk full');
      },
    } as unknown as Db;
    await expect(backupTo(failing, join(dir, 'copy.sqlite'))).rejects.toThrow('disk full');
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('dailyBackup', () => {
  it('writes one file per WIB day and keeps the newest 3', async () => {
    const dir = tmp();
    const db = openDb(join(dir, 'market.sqlite'));
    const b = join(dir, 'backups');
    for (const day of ['2026-10-10', '2026-10-11', '2026-10-12', '2026-10-13'])
      expect(await dailyBackup(db, b, new Date(`${day}T03:00:00Z`))).toBe(join(b, `market-${day.replaceAll('-', '')}.sqlite`));
    expect(await dailyBackup(db, b, new Date('2026-10-13T09:00:00Z'))).toBeNull();
    expect(listBackups(b).map((f) => basename(f))).toEqual(['market-20261013.sqlite', 'market-20261012.sqlite', 'market-20261011.sqlite']);
    expect(KEEP_BACKUPS).toBe(3);
    db.close();
  });

  it('names the file by the WIB calendar date, not the UTC one', async () => {
    const dir = tmp();
    const db = openDb(join(dir, 'market.sqlite'));
    const b = join(dir, 'backups');
    // 18:00Z on the 12th is already 01:00 on the 13th in Jakarta.
    expect(basename((await dailyBackup(db, b, new Date('2026-10-12T18:00:00Z')))!)).toBe(name('2026-10-13'));
    // 16:59Z on the 13th is 23:59 WIB, still the same Jakarta day.
    expect(await dailyBackup(db, b, new Date('2026-10-13T16:59:00Z'))).toBeNull();
    // 17:00Z on the 13th is 00:00 on the 14th in Jakarta.
    expect(basename((await dailyBackup(db, b, new Date('2026-10-13T17:00:00Z')))!)).toBe(name('2026-10-14'));
    db.close();
  });

  it('does not overwrite the backup already taken for the day', async () => {
    const dir = tmp();
    const db = openDb(join(dir, 'market.sqlite'));
    const b = join(dir, 'backups');
    const first = (await dailyBackup(db, b, new Date('2026-10-13T03:00:00Z')))!;
    setSetting(db, 'late', 'x');
    await dailyBackup(db, b, new Date('2026-10-13T09:00:00Z'));
    const copy = new Database(first, { readonly: true, fileMustExist: true });
    expect(copy.prepare("SELECT count(*) FROM settings WHERE key = 'late'").pluck().get()).toBe(0);
    copy.close();
    db.close();
  });

  it('does not leave a partial file that would block the next attempt of the day', async () => {
    const dir = tmp();
    const b = join(dir, 'backups');
    const failing = {
      backup: async (file: string) => {
        writeFileSync(file, 'half a database');
        throw new Error('disk full');
      },
    } as unknown as Db;
    const now = new Date('2026-10-13T03:00:00Z');
    await expect(dailyBackup(failing, b, now)).rejects.toThrow('disk full');
    expect(listBackups(b)).toEqual([]);
    const db = openDb(join(dir, 'market.sqlite'));
    expect(await dailyBackup(db, b, now)).toBe(join(b, name('2026-10-13')));
    expect(checkDbFile(join(b, name('2026-10-13')))).toBe('ok');
    db.close();
  });

  it('a copy that fails its integrity check is removed, never renamed into place, and nothing is pruned', async () => {
    const dir = tmp();
    const db = openDb(join(dir, 'market.sqlite'));
    const b = join(dir, 'backups');
    for (const day of ['2026-10-09', '2026-10-10', '2026-10-11']) await dailyBackup(db, b, new Date(`${day}T03:00:00Z`));
    // A fourth, older backup that a successful run would prune.
    await backupTo(db, join(b, name('2026-10-08')));
    const before = listBackups(b);
    expect(before).toHaveLength(KEEP_BACKUPS + 1);
    vi.mocked(checkDbFile).mockClear().mockReturnValueOnce('corrupt');
    await expect(dailyBackup(db, b, new Date('2026-10-12T03:00:00Z'))).rejects.toThrow('backup copy failed its integrity check');
    expect(checkDbFile).toHaveBeenCalledWith(`${join(b, name('2026-10-12'))}.tmp`);
    expect(existsSync(join(b, name('2026-10-12')))).toBe(false);
    expect(existsSync(`${join(b, name('2026-10-12'))}.tmp`)).toBe(false);
    expect(listBackups(b)).toEqual(before);
    db.close();
  });

  it('still reports the new backup when an old one cannot be deleted', async () => {
    const dir = tmp();
    const db = openDb(join(dir, 'market.sqlite'));
    const b = join(dir, 'backups');
    // A directory occupying the oldest backup name cannot be unlinked.
    mkdirSync(join(b, name('2026-10-09')), { recursive: true });
    writeFileSync(join(b, name('2026-10-09'), 'keep.txt'), 'x');
    for (const day of ['2026-10-10', '2026-10-11', '2026-10-12']) await dailyBackup(db, b, new Date(`${day}T03:00:00Z`));
    expect(await dailyBackup(db, b, new Date('2026-10-13T03:00:00Z'))).toBe(join(b, name('2026-10-13')));
    // The stuck entry stays listed (it is retried next run); everything else beyond the newest 3 is gone.
    expect(listBackups(b).map((f) => basename(f))).toEqual([name('2026-10-13'), name('2026-10-12'), name('2026-10-11'), name('2026-10-09')]);
    db.close();
  });
});

describe('listBackups', () => {
  it('returns only backup files, newest first, and [] for a missing folder', () => {
    const b = join(tmp(), 'backups');
    expect(listBackups(b)).toEqual([]);
    mkdirSync(b);
    for (const f of [name('2026-10-11'), name('2026-10-13'), name('2026-10-12'), 'market-2026101.sqlite', 'market-20261013.sqlite.tmp', 'notes.txt', 'market.sqlite'])
      writeFileSync(join(b, f), 'x');
    expect(listBackups(b)).toEqual([join(b, name('2026-10-13')), join(b, name('2026-10-12')), join(b, name('2026-10-11'))]);
  });
});

describe('newestGoodBackup', () => {
  it('skips a corrupt newest backup', async () => {
    const dir = tmp();
    const db = openDb(join(dir, 'market.sqlite'));
    const b = join(dir, 'backups');
    await dailyBackup(db, b, new Date('2026-10-12T03:00:00Z'));
    const newest = await dailyBackup(db, b, new Date('2026-10-13T03:00:00Z'));
    db.close();
    writeFileSync(newest!, GARBAGE);
    expect(basename(newestGoodBackup(b)!)).toBe('market-20261012.sqlite');
    expect(newestGoodBackup(join(dir, 'none'))).toBeNull();
  });

  it('skips a backup that cannot be opened instead of failing the search', async () => {
    const dir = tmp();
    const db = openDb(join(dir, 'market.sqlite'));
    const b = join(dir, 'backups');
    await dailyBackup(db, b, new Date('2026-10-12T03:00:00Z'));
    db.close();
    // A directory in place of the newest backup cannot be opened as a database: checkDbFile throws a non-corruption error.
    mkdirSync(join(b, name('2026-10-13')));
    expect(() => checkDbFile(join(b, name('2026-10-13')))).toThrow();
    expect(basename(newestGoodBackup(b)!)).toBe(name('2026-10-12'));
  });

  it('returns null when no backup is good', () => {
    const b = join(tmp(), 'backups');
    mkdirSync(b);
    writeFileSync(join(b, name('2026-10-12')), GARBAGE);
    expect(newestGoodBackup(b)).toBeNull();
  });
});

describe('restoreBackup', () => {
  it('replaces a corrupt database and removes WAL leftovers', async () => {
    const dir = tmp();
    const file = join(dir, 'market.sqlite');
    const db = openDb(file);
    setSetting(db, 'watchlist', '["BBCA"]');
    await backupTo(db, join(dir, 'manual', 'copy.sqlite'));
    db.close();
    writeFileSync(file, GARBAGE);
    writeFileSync(`${file}-wal`, 'x');
    writeFileSync(`${file}-shm`, 'x');
    expect(checkDbFile(file)).toBe('corrupt');
    restoreBackup(join(dir, 'manual', 'copy.sqlite'), file);
    expect(existsSync(`${file}-wal`)).toBe(false);
    expect(existsSync(`${file}-shm`)).toBe(false);
    expect(checkDbFile(file)).toBe('ok');
    const again = openDb(file);
    expect(getSetting(again, 'watchlist')).toBe('["BBCA"]');
    again.close();
    expect(readdirSync(dir).sort()).toEqual(['manual', 'market.sqlite']);
  });

  it('refuses a backup that is itself corrupt or missing and leaves the database untouched', () => {
    const dir = tmp();
    const file = join(dir, 'market.sqlite');
    writeFileSync(file, 'current');
    writeFileSync(`${file}-wal`, 'wal');
    writeFileSync(join(dir, 'bad.sqlite'), GARBAGE);
    expect(() => restoreBackup(join(dir, 'bad.sqlite'), file)).toThrow(/corrupt/);
    expect(() => restoreBackup(join(dir, 'none.sqlite'), file)).toThrow(/missing/);
    expect(readFileSync(file, 'utf8')).toBe('current');
    expect(existsSync(`${file}-wal`)).toBe(true);
  });

  it('restores when the database file is missing', async () => {
    const dir = tmp();
    const src = openDb(join(dir, 'src.sqlite'));
    setSetting(src, 'k', 'v');
    await backupTo(src, join(dir, 'copy.sqlite'));
    src.close();
    const file = join(dir, 'fresh', 'market.sqlite');
    restoreBackup(join(dir, 'copy.sqlite'), file);
    const db = openDb(file);
    expect(getSetting(db, 'k')).toBe('v');
    db.close();
  });
});
