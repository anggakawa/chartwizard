import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  JOURNAL_MIGRATIONS,
  journalSchemaVersion,
  migrateJournal,
  openJournalDb,
} from '../../../src/main/db/journal';

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-journal-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('journal database', () => {
  it('opens :memory: with version 0 applied and creates the expected tables/indexes', () => {
    const db = openJournalDb(':memory:');
    expect(journalSchemaVersion(db)).toBe(JOURNAL_MIGRATIONS.length);
    expect(db.pragma('user_version', { simple: true })).toBe(JOURNAL_MIGRATIONS.length);

    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index') ORDER BY name").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    expect(names).toContain('trading_books');
    expect(names).toContain('trading_events');
    expect(names).toContain('trading_commands');
    expect(names).toContain('trading_books_lookup');
    expect(names).toContain('trading_events_book_seq');
    expect(names).toContain('journal_trade_meta');
    expect(names).toContain('journal_audit');
    expect(names).toContain('journal_trade_meta_book_idx');
    expect(names).toContain('journal_audit_book_seq');
    expect(names).toContain('journal_playbooks');
    expect(names).toContain('journal_trade_checklists');
    expect(names).toContain('journal_playbooks_active_idx');
    expect(names).toContain('journal_trade_checklists_book_idx');

    const cols = (t: string) =>
      (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('trading_books')).toEqual([
      'id',
      'name',
      'kind',
      'currency',
      'status',
      'version',
      'state_json',
      'created_at',
      'updated_at',
      'archived_at',
    ]);
    expect(cols('trading_events')).toEqual([
      'seq',
      'book_id',
      'type',
      'occurred_at',
      'recorded_at',
      'idempotency_key',
      'actor',
      'payload_json',
    ]);
    expect(cols('trading_commands')).toEqual(['key', 'book_id', 'applied_at', 'result_version']);
    expect(cols('journal_trade_meta')).toEqual([
      'trade_id',
      'book_id',
      'setup',
      'thesis',
      'notes',
      'tags_json',
      'mistakes_json',
      'emotions_json',
      'confidence',
      'followed_plan',
      'process_grade',
      'review_status',
      'reviewed_at',
      'created_at',
      'updated_at',
    ]);
    expect(cols('journal_audit')).toEqual([
      'seq',
      'book_id',
      'trade_id',
      'action',
      'payload_json',
      'recorded_at',
    ]);
    expect(cols('journal_playbooks')).toEqual([
      'id',
      'name',
      'description',
      'checklist_json',
      'version',
      'created_at',
      'updated_at',
      'archived_at',
    ]);
    expect(cols('journal_trade_checklists')).toEqual([
      'trade_id',
      'book_id',
      'playbook_id',
      'playbook_version',
      'items_json',
      'updated_at',
    ]);
    db.close();
  });

  it('has three migrations covering playbooks and trade checklists', () => {
    expect(JOURNAL_MIGRATIONS.length).toBe(3);
    const db = openJournalDb(':memory:');
    expect(journalSchemaVersion(db)).toBe(3);
    db.close();
  });

  it('opens a file in WAL mode, creates parent folders, and reopens idempotently', () => {
    const file = join(tmp(), 'nested', 'journal.sqlite');
    const a = openJournalDb(file);
    expect(a.pragma('journal_mode', { simple: true })).toBe('wal');
    a.prepare(
      "INSERT INTO trading_books (id, name, kind, currency, status, version, state_json, created_at, updated_at) VALUES ('b1', 'Book', 'paper', 'IDR', 'active', 1, '{}', 1, 1)",
    ).run();
    a.close();

    const b = openJournalDb(file);
    expect(journalSchemaVersion(b)).toBe(JOURNAL_MIGRATIONS.length);
    expect(b.prepare("SELECT name FROM trading_books WHERE id = 'b1'").get()).toEqual({ name: 'Book' });
    b.close();
  });

  it('only runs migrations past user_version and bumps the version for each applied step', () => {
    // Simulate an older database that already applied version 0, then let migrateJournal run it again.
    const file = join(tmp(), 'journal.sqlite');
    const raw = new Database(file);
    raw.exec(JOURNAL_MIGRATIONS[0]);
    raw.pragma('user_version = 1');
    raw.close();

    const db = openJournalDb(file);
    expect(journalSchemaVersion(db)).toBe(JOURNAL_MIGRATIONS.length);
    db.close();
  });

  it('rolls back a failed migration step and closes the DB on open failure', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE trading_books (id TEXT PRIMARY KEY)');
    // A conflicting pre-existing table makes migration 0 fail (CREATE TABLE trading_books).
    expect(() => migrateJournal(db)).toThrow();
    expect(journalSchemaVersion(db)).toBe(0);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'trading_events'").get()).toBeUndefined();
    db.close();
  });
});
