import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dailyBackup } from '../../../src/main/db/backup';
import { openJournalDb } from '../../../src/main/db/journal';
import { prepareJournalFile } from '../../../src/main/db/journal-recovery';

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-journal-rec-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('journal.sqlite startup recovery', () => {
  it('restores the newest good daily journal backup and keeps the damaged file beside it', async () => {
    const dir = tmp();
    const journalFile = join(dir, 'journal.sqlite');
    const backupDir = join(dir, 'backups');
    const jdb = openJournalDb(journalFile);
    jdb.prepare(`INSERT INTO trading_books (id, name, kind, currency, status, version, state_json, created_at, updated_at, archived_at)
      VALUES ('b1', 'Paper IDR', 'paper', 'IDR', 'active', 0, '{}', 1, 1, NULL)`).run();
    await dailyBackup(jdb, backupDir, new Date('2026-12-16T03:00:00Z'), 'journal');
    jdb.close();
    writeFileSync(journalFile, 'not a database '.repeat(200));

    const logger = { warn: vi.fn() };
    expect(prepareJournalFile({ journalFile, backupDir }, logger, new Date('2026-12-17T03:00:00Z'))).toBe('restored');
    expect(logger.warn).toHaveBeenCalled();
    const restored = openJournalDb(journalFile);
    expect(restored.prepare('SELECT name FROM trading_books WHERE id = ?').pluck().get('b1')).toBe('Paper IDR');
    restored.close();
    expect(readdirSync(dir).some(name => name.startsWith('journal.damaged-'))).toBe(true);
  });

  it('moves a corrupt journal aside so a fresh one can be created when no good backup exists', () => {
    const dir = tmp();
    const journalFile = join(dir, 'journal.sqlite');
    writeFileSync(journalFile, 'garbage '.repeat(500));
    const logger = { warn: vi.fn() };
    expect(prepareJournalFile({ journalFile, backupDir: join(dir, 'none') }, logger, new Date('2026-12-17T03:00:00Z'))).toBe('fresh');
    const fresh = openJournalDb(journalFile);
    expect((fresh.prepare('SELECT count(*) FROM trading_books').pluck().get() as number)).toBe(0);
    fresh.close();
    expect(readdirSync(dir).some(name => name.startsWith('journal.damaged-'))).toBe(true);
  });

  it('leaves a healthy or missing journal alone', () => {
    const dir = tmp();
    const journalFile = join(dir, 'journal.sqlite');
    const logger = { warn: vi.fn() };
    expect(prepareJournalFile({ journalFile, backupDir: join(dir, 'b') }, logger)).toBe('missing');
    const jdb = openJournalDb(journalFile);
    jdb.close();
    expect(prepareJournalFile({ journalFile, backupDir: join(dir, 'b') }, logger)).toBe('ok');
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
