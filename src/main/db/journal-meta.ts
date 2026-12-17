// Persistence for Journal v1 trade review metadata and its append-only audit log.
// Stored in journal.sqlite beside the book projections so reviews never touch engine fills/trades/cash.
import type { Db } from './open';
import type {
  JournalProcessGrade,
  JournalReviewStatus,
  TradeMetadata,
  TradeMetadataPatch,
} from '../../shared/trading/journal-types';
import {
  DEFAULT_TRADE_METADATA,
  applyTradeMetadataPatch,
} from '../../shared/trading/journal-meta';

type TradeMetaRow = {
  trade_id: string;
  book_id: string;
  setup: string | null;
  thesis: string;
  notes: string;
  tags_json: string;
  mistakes_json: string;
  emotions_json: string;
  confidence: number | null;
  followed_plan: number | null;
  process_grade: string | null;
  review_status: string;
  reviewed_at: number | null;
  created_at: number;
  updated_at: number;
};

type AuditRow = {
  seq: number;
  book_id: string;
  trade_id: string | null;
  action: string;
  payload_json: string;
  recorded_at: number;
};

export type JournalAuditEntry = {
  seq: number;
  bookId: string;
  tradeId: string | null;
  action: string;
  payload: unknown;
  recordedAt: number;
};

/** Safe parse for stored JSON string arrays: malformed JSON or non-arrays fall back to `[]`. */
function parseStringArray(json: string | null): string[] {
  if (json === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((v): v is string => typeof v === 'string');
}

function parseMetaRow(row: TradeMetaRow): TradeMetadata {
  return {
    tradeId: row.trade_id,
    bookId: row.book_id,
    setup: row.setup ?? null,
    thesis: row.thesis ?? '',
    notes: row.notes ?? '',
    tags: parseStringArray(row.tags_json),
    mistakes: parseStringArray(row.mistakes_json),
    emotions: parseStringArray(row.emotions_json),
    confidence: row.confidence ?? null,
    followedPlan: row.followed_plan === null || row.followed_plan === undefined ? null : row.followed_plan !== 0,
    processGrade: (row.process_grade as JournalProcessGrade | null) ?? null,
    reviewStatus: (row.review_status === 'reviewed' ? 'reviewed' : 'unreviewed') as JournalReviewStatus,
    reviewedAt: row.reviewed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function booleanToSql(value: boolean | null): number | null {
  if (value === null) return null;
  return value ? 1 : 0;
}

/**
 * Stored metadata for a trade, or a default `TradeMetadata` with zero timestamps when no row exists.
 * A row that belongs to another book is treated as absent.
 */
export function getTradeMetadata(jdb: Db, bookId: string, tradeId: string): TradeMetadata {
  const row = jdb
    .prepare('SELECT * FROM journal_trade_meta WHERE trade_id = ? AND book_id = ?')
    .get(tradeId, bookId) as TradeMetaRow | undefined;
  return row ? parseMetaRow(row) : DEFAULT_TRADE_METADATA(bookId, tradeId, 0);
}

/** All stored metadata rows for a book, keyed by tradeId. */
export function listTradeMetadata(jdb: Db, bookId: string): Map<string, TradeMetadata> {
  const rows = jdb
    .prepare('SELECT * FROM journal_trade_meta WHERE book_id = ? ORDER BY updated_at DESC, trade_id ASC')
    .all(bookId) as TradeMetaRow[];
  const map = new Map<string, TradeMetadata>();
  for (const row of rows) map.set(row.trade_id, parseMetaRow(row));
  return map;
}

/**
 * Merges `patch` into the existing metadata row (or a fresh default) and records an audit row.
 * Runs in one immediate transaction so a failed write never leaves metadata without its audit entry.
 */
export function upsertTradeMetadata(
  jdb: Db,
  bookId: string,
  tradeId: string,
  patch: TradeMetadataPatch,
  nowMs: number,
): TradeMetadata {
  const run = jdb.transaction((): TradeMetadata => {
    const row = jdb
      .prepare('SELECT * FROM journal_trade_meta WHERE trade_id = ?')
      .get(tradeId) as TradeMetaRow | undefined;
    if (row !== undefined && row.book_id !== bookId) {
      throw new Error(
        `Trade metadata for ${tradeId} belongs to book ${row.book_id}, not ${bookId}`,
      );
    }
    const existing = row
      ? parseMetaRow(row)
      : DEFAULT_TRADE_METADATA(bookId, tradeId, nowMs);
    const next = applyTradeMetadataPatch(existing, patch, nowMs);

    jdb
      .prepare(
        `INSERT INTO journal_trade_meta (
           trade_id, book_id, setup, thesis, notes, tags_json, mistakes_json, emotions_json,
           confidence, followed_plan, process_grade, review_status, reviewed_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(trade_id) DO UPDATE SET
           book_id = excluded.book_id,
           setup = excluded.setup,
           thesis = excluded.thesis,
           notes = excluded.notes,
           tags_json = excluded.tags_json,
           mistakes_json = excluded.mistakes_json,
           emotions_json = excluded.emotions_json,
           confidence = excluded.confidence,
           followed_plan = excluded.followed_plan,
           process_grade = excluded.process_grade,
           review_status = excluded.review_status,
           reviewed_at = excluded.reviewed_at,
           created_at = excluded.created_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        tradeId,
        bookId,
        next.setup,
        next.thesis,
        next.notes,
        JSON.stringify(next.tags),
        JSON.stringify(next.mistakes),
        JSON.stringify(next.emotions),
        next.confidence,
        booleanToSql(next.followedPlan),
        next.processGrade,
        next.reviewStatus,
        next.reviewedAt,
        next.createdAt,
        next.updatedAt,
      );

    const payloadJson = JSON.stringify(patch) ?? '{}';
    jdb
      .prepare(
        `INSERT INTO journal_audit (book_id, trade_id, action, payload_json, recorded_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(bookId, tradeId, 'trade_meta.updated', payloadJson, nowMs);

    return next;
  });
  return run.immediate();
}

/**
 * Append-only audit entries for a book, newest first (highest `seq` first). `limit` caps the rows returned.
 * Malformed `payload_json` is returned as the raw stored string rather than throwing.
 */
export function listJournalAudit(jdb: Db, bookId: string, limit = 200): JournalAuditEntry[] {
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  if (cap === 0) return [];
  const rows = jdb
    .prepare('SELECT * FROM journal_audit WHERE book_id = ? ORDER BY seq DESC LIMIT ?')
    .all(bookId, cap) as AuditRow[];
  return rows.map((row) => {
    let payload: unknown;
    try {
      payload = JSON.parse(row.payload_json);
    } catch {
      payload = row.payload_json;
    }
    return {
      seq: row.seq,
      bookId: row.book_id,
      tradeId: row.trade_id,
      action: row.action,
      payload,
      recordedAt: row.recorded_at,
    };
  });
}
