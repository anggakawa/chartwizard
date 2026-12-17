import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
  JOURNAL_MIGRATIONS,
  journalSchemaVersion,
  openJournalDb,
} from '../../../src/main/db/journal';
import {
  getTradeMetadata,
  listJournalAudit,
  listTradeMetadata,
  upsertTradeMetadata,
} from '../../../src/main/db/journal-meta';
import type { TradeMetadataPatch } from '../../../src/shared/trading/journal-types';

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-journal-meta-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('journal metadata migration', () => {
  it('creates journal_trade_meta and journal_audit with the expected columns and indexes', () => {
    const db = openJournalDb(':memory:');
    expect(JOURNAL_MIGRATIONS.length).toBe(3);
    expect(journalSchemaVersion(db)).toBe(3);

    const names = (
      db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')").all() as {
        name: string;
      }[]
    ).map((r) => r.name);
    expect(names).toContain('journal_trade_meta');
    expect(names).toContain('journal_audit');
    expect(names).toContain('journal_trade_meta_book_idx');
    expect(names).toContain('journal_audit_book_seq');

    const cols = (t: string) =>
      (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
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
    db.close();
  });

  it('upgrades a v1 journal database to v3 without losing existing rows', () => {
    const file = join(tmp(), 'journal.sqlite');
    const raw = new Database(file);
    raw.exec(JOURNAL_MIGRATIONS[0]);
    raw.pragma('user_version = 1');
    raw
      .prepare(
        "INSERT INTO trading_books (id, name, kind, currency, status, version, state_json, created_at, updated_at) VALUES ('b1', 'Book', 'paper', 'IDR', 'active', 1, '{}', 1, 1)",
      )
      .run();
    raw.close();

    const db = openJournalDb(file);
    expect(journalSchemaVersion(db)).toBe(3);
    expect(db.prepare("SELECT name FROM trading_books WHERE id = 'b1'").get()).toEqual({ name: 'Book' });
    for (const table of ['journal_trade_meta', 'journal_audit', 'journal_playbooks', 'journal_trade_checklists']) {
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
      ).toEqual({ name: table });
    }
    const saved = upsertTradeMetadata(db, 'b1', 't1', { setup: 'Breakout' }, 1000);
    expect(saved.setup).toBe('Breakout');
    expect(saved.createdAt).toBe(1000);
    db.close();
  });
});

describe('journal metadata repository', () => {
  it('returns default metadata with zero timestamps when no row exists', () => {
    const db = openJournalDb(':memory:');
    const meta = getTradeMetadata(db, 'book-1', 'trade-1');
    expect(meta).toEqual({
      tradeId: 'trade-1',
      bookId: 'book-1',
      setup: null,
      thesis: '',
      notes: '',
      tags: [],
      mistakes: [],
      emotions: [],
      confidence: null,
      followedPlan: null,
      processGrade: null,
      reviewStatus: 'unreviewed',
      reviewedAt: null,
      createdAt: 0,
      updatedAt: 0,
    });
    expect(listTradeMetadata(db, 'book-1').size).toBe(0);
    db.close();
  });

  it('upserts metadata and persists it across reopen', () => {
    const file = join(tmp(), 'journal.sqlite');
    const a = openJournalDb(file);
    const patch: TradeMetadataPatch = {
      setup: 'Breakout',
      thesis: 'Higher lows above VWAP',
      notes: 'Entered on volume expansion',
      tags: ['momentum', 'vwap'],
      mistakes: ['chased entry'],
      emotions: ['confident'],
      confidence: 4,
      followedPlan: true,
      processGrade: 'B',
      reviewStatus: 'reviewed',
    };
    const saved = upsertTradeMetadata(a, 'book-1', 'trade-1', patch, 1_000);
    expect(saved).toEqual({
      tradeId: 'trade-1',
      bookId: 'book-1',
      setup: 'Breakout',
      thesis: 'Higher lows above VWAP',
      notes: 'Entered on volume expansion',
      tags: ['momentum', 'vwap'],
      mistakes: ['chased entry'],
      emotions: ['confident'],
      confidence: 4,
      followedPlan: true,
      processGrade: 'B',
      reviewStatus: 'reviewed',
      reviewedAt: 1_000,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    a.close();

    const b = openJournalDb(file);
    expect(getTradeMetadata(b, 'book-1', 'trade-1')).toEqual(saved);
    const map = listTradeMetadata(b, 'book-1');
    expect(map.get('trade-1')).toEqual(saved);
    expect(map.size).toBe(1);
    expect(listTradeMetadata(b, 'other-book').size).toBe(0);
    b.close();
  });

  it('merges a partial patch into existing metadata, preserving createdAt and other fields', () => {
    const db = openJournalDb(':memory:');
    upsertTradeMetadata(
      db,
      'book-1',
      'trade-1',
      { setup: 'Pullback', thesis: 'Trend continuation', tags: ['a', 'b'], confidence: 3, followedPlan: true },
      1_000,
    );
    const updated = upsertTradeMetadata(db, 'book-1', 'trade-1', { notes: 'Added notes', confidence: 5 }, 2_000);
    expect(updated.setup).toBe('Pullback');
    expect(updated.thesis).toBe('Trend continuation');
    expect(updated.tags).toEqual(['a', 'b']);
    expect(updated.notes).toBe('Added notes');
    expect(updated.confidence).toBe(5);
    expect(updated.followedPlan).toBe(true);
    expect(updated.createdAt).toBe(1_000);
    expect(updated.updatedAt).toBe(2_000);
    db.close();
  });

  it('stores followed_plan as 0/1/NULL and preserves explicit false and null values', () => {
    const db = openJournalDb(':memory:');
    upsertTradeMetadata(db, 'book-1', 'trade-1', { followedPlan: true }, 100);
    const followed = (): number | null =>
      (db.prepare("SELECT followed_plan FROM journal_trade_meta WHERE trade_id = 'trade-1'").get() as {
        followed_plan: number | null;
      }).followed_plan;
    expect(followed()).toBe(1);

    const noPlan = upsertTradeMetadata(db, 'book-1', 'trade-1', { followedPlan: false }, 200);
    expect(noPlan.followedPlan).toBe(false);
    expect(followed()).toBe(0);

    const unset = upsertTradeMetadata(db, 'book-1', 'trade-1', { followedPlan: null }, 300);
    expect(unset.followedPlan).toBeNull();
    expect(followed()).toBeNull();

    const withConfidence = upsertTradeMetadata(db, 'book-1', 'trade-1', { confidence: 2 }, 400);
    expect(withConfidence.confidence).toBe(2);
    const cleared = upsertTradeMetadata(db, 'book-1', 'trade-1', { confidence: null }, 500);
    expect(cleared.confidence).toBeNull();
    expect(cleared.followedPlan).toBeNull();
    db.close();
  });

  it('transitions reviewedAt on reviewStatus changes', () => {
    const db = openJournalDb(':memory:');
    const first = upsertTradeMetadata(db, 'book-1', 'trade-1', { setup: 'Breakout' }, 1_000);
    expect(first.reviewStatus).toBe('unreviewed');
    expect(first.reviewedAt).toBeNull();

    const reviewed = upsertTradeMetadata(db, 'book-1', 'trade-1', { reviewStatus: 'reviewed' }, 2_000);
    expect(reviewed.reviewStatus).toBe('reviewed');
    expect(reviewed.reviewedAt).toBe(2_000);
    expect(reviewed.updatedAt).toBe(2_000);

    // Updating other fields while staying reviewed keeps the original reviewedAt.
    const edited = upsertTradeMetadata(db, 'book-1', 'trade-1', { notes: 'still reviewed' }, 3_000);
    expect(edited.reviewStatus).toBe('reviewed');
    expect(edited.reviewedAt).toBe(2_000);
    expect(edited.updatedAt).toBe(3_000);

    // Re-asserting reviewed keeps reviewedAt too.
    const reReviewed = upsertTradeMetadata(db, 'book-1', 'trade-1', { reviewStatus: 'reviewed' }, 4_000);
    expect(reReviewed.reviewedAt).toBe(2_000);

    const unreviewed = upsertTradeMetadata(db, 'book-1', 'trade-1', { reviewStatus: 'unreviewed' }, 5_000);
    expect(unreviewed.reviewStatus).toBe('unreviewed');
    expect(unreviewed.reviewedAt).toBeNull();
    expect(unreviewed.updatedAt).toBe(5_000);

    const again = upsertTradeMetadata(db, 'book-1', 'trade-1', { reviewStatus: 'reviewed' }, 6_000);
    expect(again.reviewedAt).toBe(6_000);

    // Stored row agrees with the returned object.
    const row = db.prepare("SELECT review_status, reviewed_at FROM journal_trade_meta WHERE trade_id = 'trade-1'").get() as {
      review_status: string;
      reviewed_at: number | null;
    };
    expect(row).toEqual({ review_status: 'reviewed', reviewed_at: 6_000 });
    db.close();
  });

  it('appends audit rows and lists them newest first with a limit', () => {
    const db = openJournalDb(':memory:');
    const patches: TradeMetadataPatch[] = [
      { setup: 'Breakout' },
      { notes: 'Second edit' },
      { reviewStatus: 'reviewed' },
    ];
    patches.forEach((patch, i) => upsertTradeMetadata(db, 'book-1', 'trade-1', patch, 1_000 + i));
    upsertTradeMetadata(db, 'book-2', 'trade-2', { setup: 'Other book' }, 1_500);

    const all = listJournalAudit(db, 'book-1');
    expect(all.map((a) => a.seq)).toEqual([3, 2, 1]);
    expect(all.map((a) => a.recordedAt)).toEqual([1_002, 1_001, 1_000]);
    expect(all[0]).toEqual({
      seq: 3,
      bookId: 'book-1',
      tradeId: 'trade-1',
      action: 'trade_meta.updated',
      payload: { reviewStatus: 'reviewed' },
      recordedAt: 1_002,
    });
    expect(all[1].payload).toEqual({ notes: 'Second edit' });
    expect(all.every((a) => a.action === 'trade_meta.updated' && a.bookId === 'book-1')).toBe(true);

    const limited = listJournalAudit(db, 'book-1', 2);
    expect(limited.map((a) => a.seq)).toEqual([3, 2]);
    expect(listJournalAudit(db, 'book-1', 0)).toEqual([]);
    expect(listJournalAudit(db, 'missing-book')).toEqual([]);
    expect(listJournalAudit(db, 'book-2')).toHaveLength(1);
    db.close();
  });

  it('rejects writing metadata for a trade owned by another book', () => {
    const db = openJournalDb(':memory:');
    const original = upsertTradeMetadata(db, 'book-1', 'trade-1', { setup: 'Breakout' }, 1_000);
    expect(() => upsertTradeMetadata(db, 'book-2', 'trade-1', { setup: 'Hijack' }, 2_000)).toThrow(
      /belongs to book book-1/,
    );

    expect(getTradeMetadata(db, 'book-1', 'trade-1')).toEqual(original);
    expect(getTradeMetadata(db, 'book-2', 'trade-1').setup).toBeNull();
    expect(getTradeMetadata(db, 'book-2', 'trade-1').createdAt).toBe(0);
    expect(listTradeMetadata(db, 'book-2').size).toBe(0);
    // The rejected write also did not append an audit row for either book.
    expect(listJournalAudit(db, 'book-1')).toHaveLength(1);
    expect(listJournalAudit(db, 'book-2')).toHaveLength(0);
    db.close();
  });

  it('falls back to empty arrays for malformed stored JSON in read functions', () => {
    const db = openJournalDb(':memory:');
    upsertTradeMetadata(db, 'book-1', 'trade-1', { tags: ['ok'], mistakes: ['fomo'], emotions: ['calm'] }, 1_000);
    db.prepare(
      `UPDATE journal_trade_meta
          SET tags_json = '{not json', mistakes_json = '"a string"', emotions_json = '{"x":1}'
        WHERE trade_id = 'trade-1'`,
    ).run();

    const one = getTradeMetadata(db, 'book-1', 'trade-1');
    expect(one.tags).toEqual([]);
    expect(one.mistakes).toEqual([]);
    expect(one.emotions).toEqual([]);
    // Non-array fields remain readable.
    expect(one.setup).toBeNull();
    expect(one.reviewStatus).toBe('unreviewed');

    const listed = listTradeMetadata(db, 'book-1').get('trade-1');
    expect(listed?.tags).toEqual([]);
    expect(listed?.mistakes).toEqual([]);
    expect(listed?.emotions).toEqual([]);
    db.close();
  });

  it('rolls back the metadata write when the audit payload cannot be serialized', () => {
    const db = openJournalDb(':memory:');
    const original = upsertTradeMetadata(db, 'book-1', 'trade-1', { setup: 'Breakout' }, 1_000);

    const cyclic: TradeMetadataPatch & { self?: unknown } = { notes: 'should roll back' };
    cyclic.self = cyclic;
    expect(() => upsertTradeMetadata(db, 'book-1', 'trade-1', cyclic, 2_000)).toThrow();

    expect(getTradeMetadata(db, 'book-1', 'trade-1')).toEqual(original);
    expect(listJournalAudit(db, 'book-1')).toHaveLength(1);

    // A brand new trade also leaves no partial row behind.
    expect(() => upsertTradeMetadata(db, 'book-1', 'trade-2', cyclic, 3_000)).toThrow();
    expect(listTradeMetadata(db, 'book-1').has('trade-2')).toBe(false);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM journal_trade_meta WHERE trade_id = 'trade-2'").get(),
    ).toEqual({ n: 0 });
    db.close();
  });
});
