// SQLite persistence for the v2 trading journal (books, events, command idempotency).
// Kept separate from market.sqlite: its own database file with its own append-only migrations.
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Db } from './open';

/**
 * Journal schema migrations, applied in order. `PRAGMA user_version` holds how many have run.
 * Never edit an applied entry; append a new one.
 */
export const JOURNAL_MIGRATIONS: readonly string[] = [
  `
CREATE TABLE trading_books (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  version INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE INDEX trading_books_lookup ON trading_books(status, kind, currency, updated_at DESC);
CREATE TABLE trading_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT NOT NULL,
  type TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  idempotency_key TEXT UNIQUE,
  actor TEXT,
  payload_json TEXT NOT NULL
);
CREATE INDEX trading_events_book_seq ON trading_events(book_id, seq);
CREATE TABLE trading_commands (
  key TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  applied_at INTEGER NOT NULL,
  result_version INTEGER NOT NULL
);
`,
  // Migration #1 (schema version 2): persisted trade review metadata and its append-only audit trail.
  // Kept outside each book's engine state so journal reviews never touch fills, cash or trade projections.
  `
CREATE TABLE journal_trade_meta (
  trade_id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  setup TEXT,
  thesis TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  mistakes_json TEXT NOT NULL DEFAULT '[]',
  emotions_json TEXT NOT NULL DEFAULT '[]',
  confidence INTEGER,
  followed_plan INTEGER,
  process_grade TEXT,
  review_status TEXT NOT NULL DEFAULT 'unreviewed',
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX journal_trade_meta_book_idx ON journal_trade_meta(book_id, updated_at DESC);
CREATE TABLE journal_audit (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id TEXT NOT NULL,
  trade_id TEXT,
  action TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX journal_audit_book_seq ON journal_audit(book_id, seq);
`,
  // Migration #2 (schema version 3): versioned playbooks and per-trade checklist snapshots.
  `
CREATE TABLE journal_playbooks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  checklist_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER
);
CREATE INDEX journal_playbooks_active_idx ON journal_playbooks(archived_at, updated_at DESC);
CREATE TABLE journal_trade_checklists (
  trade_id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  playbook_id TEXT,
  playbook_version INTEGER,
  items_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
CREATE INDEX journal_trade_checklists_book_idx ON journal_trade_checklists(book_id, updated_at DESC);
`,
];

/**
 * Applies every journal migration past `user_version`, each in its own `BEGIN IMMEDIATE` transaction
 * that also bumps `user_version`. The version is read again once the write lock is held.
 */
export function migrateJournal(db: Db): void {
  const version = (): number => db.pragma('user_version', { simple: true }) as number;
  while (version() < JOURNAL_MIGRATIONS.length) {
    db.transaction(() => {
      const applied = version();
      if (applied >= JOURNAL_MIGRATIONS.length) return;
      db.exec(JOURNAL_MIGRATIONS[applied]);
      db.pragma(`user_version = ${applied + 1}`);
    }).immediate();
  }
}

/** Current journal schema version (`PRAGMA user_version`). */
export function journalSchemaVersion(db: Db): number {
  return db.pragma('user_version', { simple: true }) as number;
}

/** Opens (creating the folder and file if needed) the trading journal DB in WAL mode and migrates it. */
export function openJournalDb(file: string): Db {
  const inMemory = file === ':memory:';
  if (!inMemory) mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    if (!inMemory) {
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
      db.pragma('cache_size = -32000');
      db.pragma('temp_store = MEMORY');
    }
    migrateJournal(db);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}
