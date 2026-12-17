// Compatibility façade for the original paper-trading service. The real implementation is the v2 trading engine in
// src/main/trading/service.ts; these wrappers keep older call sites and tests working with the market DB plus the sibling
// journal DB.
import { dirname, join } from 'node:path';
import type {
  ClosePositionRequest,
  EvaluateBarsRequest,
  ModifyOrderRequest,
  PaperCurrency,
  PaperFillEvent,
  PlaceOrderRequest,
  ResetAccountRequest,
  UpdateBracketsRequest,
} from '../../shared/paper';
import type { PaperEvalResponse, PaperSnapshot } from '../../shared/ipc';
import type { TradingBook } from '../../shared/trading/types';
import type { CreatePaperBookInput, PaperBookSettingsPatch } from '../../shared/trading/views';
import { openJournalDb } from '../db/journal';
import { listTradeMetadata } from '../db/journal-meta';
import type { Db } from '../db/open';
import { journalDbFor } from '../trading/context';
import { updateJournalTradeMeta } from '../trading/journal-service';
import * as v2 from '../trading/service';

export type { PaperEvalResponse, PaperSnapshot } from '../../shared/ipc';

/** Hydrates closed trade tags & notes from journal.sqlite metadata onto a PaperSnapshot. */
function hydrateSnapshotJournal<T extends PaperSnapshot>(journalDb: Db, snap: T): T {
  if (snap.state.trades.length === 0 || !snap.books) return snap;
  const metaByTradeId = new Map<string, { tags: string[]; notes: string }>();
  for (const currency of ['IDR', 'USD'] as const) {
    const bookId = snap.books[currency]?.id;
    if (!bookId) continue;
    for (const [tradeId, m] of listTradeMetadata(journalDb, bookId)) {
      metaByTradeId.set(tradeId, { tags: m.tags, notes: m.notes });
    }
  }
  if (metaByTradeId.size === 0) return snap;
  const trades = snap.state.trades.map(t => {
    const meta = metaByTradeId.get(t.id);
    if (!meta) return t;
    return {
      ...t,
      ...(meta.tags.length > 0 ? { tags: [...meta.tags] } : {}),
      ...(meta.notes !== '' ? { note: meta.notes } : {}),
    };
  });
  return { ...snap, state: { ...snap.state, trades } };
}

/**
 * Runs `fn` against a journal DB. An explicit journal stays open (production passes the one opened at startup). Without
 * one, a file-backed market DB gets a short-lived sibling journal for the call, so nothing keeps the file locked after the
 * market connection closes; an in-memory market DB gets one attached in-memory journal for that connection's lifetime.
 */
function withJournal<T>(db: Db, journalDb: Db | null | undefined, fn: (journal: Db) => T): T {
  if (journalDb !== undefined && journalDb !== null) return fn(journalDb);
  const name = db.name;
  if (name && name !== ':memory:') {
    const journal = openJournalDb(join(dirname(name), 'journal.sqlite'));
    try {
      return fn(journal);
    } finally {
      journal.close();
    }
  }
  return fn(journalDbFor(db));
}

export function getPaperSnapshotFor(db: Db, nowMs = Date.now(), journalDb?: Db | null): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.getPaperSnapshot({ marketDb: db, journalDb: j }, nowMs)));
}

export function placePaperOrderFor(db: Db, req: PlaceOrderRequest, nowMs = Date.now(), journalDb?: Db | null): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.placePaperOrder({ marketDb: db, journalDb: j }, req, nowMs)));
}

export function updatePaperBracketsFor(
  db: Db, req: UpdateBracketsRequest, currentPrice?: number, nowMs = Date.now(), journalDb?: Db | null,
): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.updatePaperBrackets({ marketDb: db, journalDb: j }, req, currentPrice, nowMs)));
}

export function closePaperPositionFor(db: Db, req: ClosePositionRequest, nowMs = Date.now(), journalDb?: Db | null): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.closePaperPosition({ marketDb: db, journalDb: j }, req, nowMs)));
}

export function modifyPaperOrderFor(
  db: Db, req: ModifyOrderRequest, currentPrice?: number, nowMs = Date.now(), journalDb?: Db | null,
): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.modifyPaperOrder({ marketDb: db, journalDb: j }, req, currentPrice, nowMs)));
}

export function cancelPaperOrderFor(db: Db, id: string, nowMs = Date.now(), journalDb?: Db | null): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.cancelPaperOrder({ marketDb: db, journalDb: j }, id, nowMs)));
}

export function resetPaperAccountFor(db: Db, req: ResetAccountRequest, nowMs = Date.now(), journalDb?: Db | null): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.resetPaperAccount({ marketDb: db, journalDb: j }, req, nowMs)));
}

export function evaluatePaperTickerFor(db: Db, req: EvaluateBarsRequest, nowMs = Date.now(), journalDb?: Db | null): PaperEvalResponse {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.evaluatePaperTicker({ marketDb: db, journalDb: j }, req, nowMs)));
}

export function evaluateOpenPaperTickersFor(db: Db, nowMs = Date.now(), journalDb?: Db | null): PaperFillEvent[] {
  return withJournal(db, journalDb, j => v2.evaluateOpenPaperTickers({ marketDb: db, journalDb: j }, nowMs));
}

export function updatePaperBookSettingsFor(
  db: Db, patch: PaperBookSettingsPatch, nowMs = Date.now(), journalDb?: Db | null,
): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.updatePaperBookSettings({ marketDb: db, journalDb: j }, patch, nowMs)));
}

export function createPaperBookFor(
  db: Db, input: CreatePaperBookInput, nowMs = Date.now(), journalDb?: Db | null,
): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.createPaperBook({ marketDb: db, journalDb: j }, input, nowMs)));
}

export function activatePaperBookFor(db: Db, id: string, nowMs = Date.now(), journalDb?: Db | null): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.activatePaperBook({ marketDb: db, journalDb: j }, id, nowMs)));
}

export function updatePaperTradeJournalFor(
  db: Db,
  tradeId: string,
  patch: { tags?: string[]; note?: string },
  nowMs = Date.now(),
  journalDb?: Db | null,
): PaperSnapshot {
  return withJournal(db, journalDb, j => {
    const snap = v2.getPaperSnapshot({ marketDb: db, journalDb: j }, nowMs);
    const trade = snap.state.trades.find(t => t.id === tradeId);
    const bookId = trade ? snap.books?.[trade.currency]?.id : undefined;
    if (!trade || !bookId) throw new Error(`Trade not found: ${tradeId}`);
    updateJournalTradeMeta(
      { marketDb: db, journalDb: j },
      {
        bookId,
        tradeId,
        patch: {
          ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
          ...(patch.note !== undefined ? { notes: patch.note } : {}),
        },
      },
      nowMs,
    );
    return hydrateSnapshotJournal(j, v2.getPaperSnapshot({ marketDb: db, journalDb: j }, nowMs));
  });
}

export function archivePaperBookFor(db: Db, id: string, nowMs = Date.now(), journalDb?: Db | null): PaperSnapshot {
  return withJournal(db, journalDb, j => hydrateSnapshotJournal(j, v2.archivePaperBook({ marketDb: db, journalDb: j }, id, nowMs)));
}

export function listPaperBooks(db: Db, currency?: PaperCurrency, journalDb?: Db | null): TradingBook[] {
  return withJournal(db, journalDb, j => v2.listPaperBooks({ marketDb: db, journalDb: j }, currency));
}

export function getActivePaperBook(
  db: Db, currency: PaperCurrency = 'IDR', nowMs = Date.now(), journalDb?: Db | null,
): TradingBook {
  return withJournal(db, journalDb, j => v2.getActivePaperBook({ marketDb: db, journalDb: j }, currency, nowMs));
}

// Original export names (used by tests and older modules) keep their positional signatures; the journal DB is optional
// and resolves to the sibling `journal.sqlite` (or an in-memory journal for an in-memory market DB).
export const getPaperSnapshot = getPaperSnapshotFor;
export const placePaperOrder = placePaperOrderFor;
export const updatePaperBrackets = updatePaperBracketsFor;
export const closePaperPosition = closePaperPositionFor;
export const modifyPaperOrder = modifyPaperOrderFor;
export const cancelPaperOrder = cancelPaperOrderFor;
export const resetPaperAccount = resetPaperAccountFor;
export const evaluatePaperTicker = evaluatePaperTickerFor;
export const evaluateOpenPaperTickers = evaluateOpenPaperTickersFor;
export const updatePaperBookSettings = updatePaperBookSettingsFor;
export const createPaperBook = createPaperBookFor;
export const activatePaperBook = activatePaperBookFor;
export const archivePaperBook = archivePaperBookFor;
export const updatePaperTradeJournal = updatePaperTradeJournalFor;
