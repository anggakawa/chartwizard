// Main-process Journal v1 service: book summaries/analytics and trade review metadata on top of the
// v2 trading books, raw market marks and journal.sqlite metadata tables. No engine state is mutated here.
import { idxDateOfEpochMs } from '../../shared/trading/calendar';
import { buildJournalBookAnalytics, buildJournalBookSummary } from '../../shared/trading/journal';
import { normalizeTradeMetadataPatch } from '../../shared/trading/journal-meta';
import {
  JOURNAL_TIMEFRAMES,
  type JournalBookDetail,
  type JournalBookSummary,
  type JournalTimeframe,
  type TradeMetadata,
  type TradeMetadataPatch,
} from '../../shared/trading/journal-types';
import type {
  Playbook,
  PlaybookInput,
  TradeChecklist,
  TradeChecklistInput,
} from '../../shared/trading/journal-v2-types';
import { normalizeTradeChecklistInput } from '../../shared/trading/journal-playbooks';
import type { TradingBook } from '../../shared/trading/types';
import {
  archivePlaybook,
  listPlaybooks,
  listTradeChecklists,
  savePlaybook,
  saveTradeChecklist,
} from '../db/journal-playbooks';
import { listTradeMetadata, upsertTradeMetadata } from '../db/journal-meta';
import { getBook, listBooks } from './repository';
import { ensurePaperBooks, latestRawMarks, type TradingEnv } from './service';

function isJournalTimeframe(value: unknown): value is JournalTimeframe {
  return typeof value === 'string' && (JOURNAL_TIMEFRAMES as readonly string[]).includes(value);
}

/** Latest raw stored close for each open position code in a book, used as the mark price. */
function marksForBook(env: TradingEnv, book: TradingBook): Record<string, number> {
  const codes = [...new Set(book.positions.map(pos => pos.code))];
  return codes.length === 0 ? {} : latestRawMarks(env.marketDb, codes);
}

/** Trims and validates a required string id, throwing a clear error naming the field. */
function requireId(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} is required`);
  }
  return value.trim();
}

/**
 * Active and archived paper books, in repository order (active first, then most recently updated),
 * each with its all-time summary. Never aggregates across currencies: every summary is per book.
 */
export function listJournalBooks(env: TradingEnv, nowMs = Date.now()): JournalBookSummary[] {
  ensurePaperBooks(env, nowMs);
  const asOfDate = idxDateOfEpochMs(nowMs);
  const books = listBooks(env.journalDb, { kind: 'paper' });
  return books.map(book =>
    buildJournalBookSummary(book, {
      marks: marksForBook(env, book),
      asOfDate,
      metadata: listTradeMetadata(env.journalDb, book.id),
    }),
  );
}

/**
 * Full Journal detail for one paper book: all-time summary, time-filtered analytics (WIB date keys,
 * default timeframe `all`) and the WIB as-of date key. Throws for missing or non-paper books.
 */
export function getJournalBook(
  env: TradingEnv,
  req: { bookId: string; timeframe?: JournalTimeframe },
  nowMs = Date.now(),
): JournalBookDetail {
  ensurePaperBooks(env, nowMs);
  const r = (typeof req === 'object' && req !== null ? req : {}) as {
    bookId?: unknown;
    timeframe?: unknown;
  };
  const bookId = requireId(r.bookId, 'Book ID');
  let timeframe: JournalTimeframe = 'all';
  if (r.timeframe !== undefined) {
    if (!isJournalTimeframe(r.timeframe)) throw new Error('Invalid journal timeframe');
    timeframe = r.timeframe;
  }

  const book = getBook(env.journalDb, bookId);
  if (book === null || book.kind !== 'paper') throw new Error('Journal book not found');

  const marks = marksForBook(env, book);
  const metadata = listTradeMetadata(env.journalDb, bookId);
  const asOfDate = idxDateOfEpochMs(nowMs);
  const analytics = buildJournalBookAnalytics(book, { marks, asOfDate, timeframe, metadata });
  const summary = buildJournalBookSummary(book, { marks, asOfDate, metadata });
  const checklists = listTradeChecklists(env.journalDb, bookId);
  return { book: summary, analytics, asOfDate, checklists };
}

/**
 * Persists a review metadata patch for a trade that currently exists in a paper book (open or
 * closed). The patch is validated/normalized before any write; archived books are allowed at this
 * layer so history stays reviewable (the UI decides read-only presentation).
 */
export function updateJournalTradeMeta(
  env: TradingEnv,
  req: { bookId: string; tradeId: string; patch: TradeMetadataPatch | unknown },
  nowMs = Date.now(),
): TradeMetadata {
  ensurePaperBooks(env, nowMs);
  const r = (typeof req === 'object' && req !== null ? req : {}) as {
    bookId?: unknown;
    tradeId?: unknown;
    patch?: unknown;
  };
  const bookId = requireId(r.bookId, 'Book ID');
  const tradeId = requireId(r.tradeId, 'Trade ID');

  const book = getBook(env.journalDb, bookId);
  if (book === null || book.kind !== 'paper') throw new Error('Journal book not found');
  if (!book.trades.some(trade => trade.id === tradeId)) {
    throw new Error('Trade not found in book');
  }

  const normalized = normalizeTradeMetadataPatch(r.patch);
  return upsertTradeMetadata(env.journalDb, bookId, tradeId, normalized, nowMs);
}

/** Lists Journal v2 playbooks: active only by default, or active then archived when requested. */
export function listJournalPlaybooks(env: TradingEnv, includeArchived = false): Playbook[] {
  return listPlaybooks(env.journalDb, includeArchived);
}

/**
 * Creates a playbook or publishes a new version of an existing active one. Validation errors from
 * the shared normalizer and archived/unknown-id errors from the DB propagate unchanged.
 */
export function saveJournalPlaybook(
  env: TradingEnv,
  input: PlaybookInput | unknown,
  nowMs = Date.now(),
): Playbook {
  return savePlaybook(env.journalDb, input, nowMs);
}

/** Archives a playbook (idempotent for already-archived rows); requires a non-empty id. */
export function archiveJournalPlaybook(
  env: TradingEnv,
  id: string,
  nowMs = Date.now(),
): Playbook {
  const playbookId = requireId(id, 'Playbook ID');
  return archivePlaybook(env.journalDb, playbookId, nowMs);
}

/**
 * Upserts a trade's checklist snapshot. The input is normalized first, then the book must be a
 * paper book (archived books are allowed so history stays reviewable) and the trade must exist in
 * that book (open or closed). The playbook reference is validated by the DB layer.
 */
export function saveJournalTradeChecklist(
  env: TradingEnv,
  input: TradeChecklistInput | unknown,
  nowMs = Date.now(),
): TradeChecklist {
  const normalizedInput = normalizeTradeChecklistInput(input);
  ensurePaperBooks(env, nowMs);
  const book = getBook(env.journalDb, normalizedInput.bookId);
  if (book === null || book.kind !== 'paper') throw new Error('Journal book not found');
  if (!book.trades.some(trade => trade.id === normalizedInput.tradeId)) {
    throw new Error('Trade not found in book');
  }
  return saveTradeChecklist(env.journalDb, normalizedInput, nowMs);
}
