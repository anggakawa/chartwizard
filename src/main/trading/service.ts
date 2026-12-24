// Main-process trading service: the v2 pure engine, its journal.sqlite persistence and the legacy paper-trading view
// the existing renderer understands. Every command loads the active book, runs one pure engine transition inside an
// immediate journal transaction, then returns a fresh snapshot.
import { randomUUID } from 'node:crypto';
import { dayOf } from '../../shared/bar-time';
import {
  DEFAULT_PAPER_BALANCE,
  MAX_FEE_BPS,
  PAPER_CURRENCIES,
  currencyForCode,
  type ClosePositionRequest,
  type EvaluateBarsRequest,
  type ExitReason,
  type ModifyOrderRequest,
  type PaperCurrency,
  type PaperFillEvent,
  type PlaceOrderRequest,
  type ResetAccountRequest,
  type UpdateBracketsRequest,
} from '../../shared/paper';
import { legacyFillEventsFromResult, legacyStateFromBooks } from '../../shared/trading/legacy-state';
import type { PaperEvalResponse, PaperSnapshot } from '../../shared/ipc';
import { idxDateOfEpochMs, idxSettlementDate } from '../../shared/trading/calendar';
import { applyCorporateAction, type CorporateActionInput } from '../../shared/trading/corporate-actions';
import {
  archiveBook,
  cancelOrder,
  closePosition,
  createBook,
  evaluateBars,
  modifyOrder,
  placeOrder,
  updateBrackets,
  TradingError,
} from '../../shared/trading/engine';
import { fromMinor, toMinor } from '../../shared/trading/money';
import { getFeeSchedule, legacyFeeSchedule } from '../../shared/trading/rulebook';
import { accountSummary, sellableQty } from '../../shared/trading/valuation';
import type {
  EngineResult,
  TradingBook,
  TradingEvent,
  TradingFill,
  FeePresetKind,
  FeeSchedule,
  SettlementPolicy,
  IdxBoard,
} from '../../shared/trading/types';
import type { CreatePaperBookInput, PaperBookSettingsPatch, TradingBookInfo } from '../../shared/trading/views';
import { getBars, codeBarsSql } from '../db/bars';
import { listTradeMetadata, upsertTradeMetadata } from '../db/journal-meta';
import type { Db } from '../db/open';
import {
  getActiveBook,
  getBook,
  hasCommand,
  insertBook,
  listBooks,
  runBookCommand,
  saveBook,
} from './repository';
import { migrateLegacyPaper } from './legacy-migration';

export type TradingEnv = { marketDb: Db; journalDb: Db };

const isCurrency = (v: unknown): v is PaperCurrency => v === 'IDR' || v === 'USD';

/** Default fee schedule for a brand-new paper book. */
export function defaultFeeSchedule(currency: PaperCurrency): FeeSchedule {
  return currency === 'IDR' ? getFeeSchedule('idx-online-standard') : getFeeSchedule('none');
}

/** Default settlement policy for a brand-new paper book: strict IDX T+2 for rupiah, instant for USD. */
export function defaultSettlementPolicy(currency: PaperCurrency): SettlementPolicy {
  return currency === 'IDR' ? 'cash-t2' : 'instant';
}

function nextBookId(currency: PaperCurrency, prefix = 'paper'): string {
  return `${prefix}-${currency.toLowerCase()}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}

function scheduleFromPatch(
  current: FeeSchedule,
  preset: FeePresetKind | undefined,
  opts: { buyBps?: number; sellBps?: number; feeBps?: number },
): FeeSchedule {
  if (preset === undefined) return { ...current };
  if (preset === 'custom-bps') {
    return getFeeSchedule('custom-bps', {
      buyBps: opts.buyBps ?? current.buyBps,
      sellBps: opts.sellBps ?? opts.buyBps ?? current.sellBps,
    });
  }
  if (preset === 'legacy-bps') {
    return legacyFeeSchedule(opts.feeBps ?? opts.buyBps ?? current.buyBps);
  }
  return getFeeSchedule(preset, opts);
}

/**
 * Migrates legacy market.sqlite paper_* tables once into journal.sqlite, then makes sure each currency has an active
 * paper book. New IDR books default to strict IDX cash T+2 and the IDX Online Standard fee schedule.
 */
export function ensurePaperBooks(env: TradingEnv, nowMs = Date.now()): void {
  migrateLegacyPaper({ marketDb: env.marketDb, journalDb: env.journalDb, nowMs });
  for (const currency of PAPER_CURRENCIES) {
    if (getActiveBook(env.journalDb, currency, 'paper') !== null) continue;
    const book = createBook(
      {
        id: nextBookId(currency),
        name: currency === 'IDR' ? 'Paper IDR' : 'Paper USD',
        kind: 'paper',
        currency,
        startingCashMinor: toMinor(DEFAULT_PAPER_BALANCE[currency], currency),
        startingBalance: DEFAULT_PAPER_BALANCE[currency],
        allowShort: currency !== 'IDR',
        settlementPolicy: defaultSettlementPolicy(currency),
        feeSchedule: defaultFeeSchedule(currency),
        createdAt: nowMs,
      },
      { nowMs },
    );
    insertBook(env.journalDb, book, 'paper');
  }
}

type CorpActionRow = { code: string; date: number; type: string; value: string };

/** Parses one stored corp_actions row (EODHD/Yahoo format) into the pure action command; null when unusable. */
export function parseCorporateActionRow(row: CorpActionRow): CorporateActionInput | null {
  const code = row.code.toUpperCase();
  const value = String(row.value ?? '').trim();
  if (row.type === 'split') {
    const fraction = /^([0-9.]+)\s*\/\s*([0-9.]+)$/.exec(value);
    const ratio = fraction ? Number(fraction[1]) / Number(fraction[2]) : Number(value);
    if (!Number.isFinite(ratio) || ratio <= 0) return null;
    return { id: `${code}:${row.date}:split:${value}`, code, type: 'split', ratio, exDate: row.date, source: 'corp_actions' };
  }
  if (row.type === 'dividend') {
    const amountPerShare = Number(value);
    if (!Number.isFinite(amountPerShare) || amountPerShare < 0) return null;
    return {
      id: `${code}:${row.date}:dividend:${value}`,
      code, type: 'dividend', amountPerShare, exDate: row.date, source: 'corp_actions',
    };
  }
  return null;
}

/**
 * Applies stored splits/dividends to open paper positions once per book. Only actions on or after a book's creation and
 * on shares acquired before the ex-date are eligible; historical fills and closed trades are never rewritten. Pending
 * orders are left for the user to review after a split.
 */
export function applyPendingCorporateActions(env: TradingEnv, nowMs = Date.now()): void {
  const asOf = idxDateOfEpochMs(nowMs);
  const active = PAPER_CURRENCIES.flatMap(currency => listBooks(env.journalDb, { kind: 'paper', currency, status: 'active' }));
  const heldCodes = new Set(active.flatMap(b => b.positions.map(p => p.code)));
  if (heldCodes.size === 0) return;
  let stmt: ReturnType<Db['prepare']>;
  try {
    stmt = env.marketDb.prepare(
      `SELECT code, date, type, value FROM corp_actions WHERE code = @code AND date <= @asOf ORDER BY date`,
    );
  } catch {
    return; // A market DB without the corp_actions table has no actions to apply.
  }
  for (const code of heldCodes) {
    const rows = stmt.all({ code, asOf }) as CorpActionRow[];
    for (const row of rows) {
      const action = parseCorporateActionRow(row);
      if (action === null) continue;
      const currency = currencyForCode(action.code);
      for (const book of active) {
        if (book.currency !== currency) continue;
        if (action.exDate < idxDateOfEpochMs(book.createdAt)) continue;
        const key = `corp:${book.id}:${action.id}`;
        if (hasCommand(env.journalDb, key)) continue;
        runBookCommand(
          env.journalDb,
          book.id,
          { idempotencyKey: key, actor: 'corporate-action', nowMs },
          b => applyCorporateAction(b, action, { nowMs }),
        );
      }
    }
  }
}

function activeBooks(env: TradingEnv, nowMs: number): Record<PaperCurrency, TradingBook> {
  ensurePaperBooks(env, nowMs);
  applyPendingCorporateActions(env, nowMs);
  const idr = getActiveBook(env.journalDb, 'IDR', 'paper');
  const usd = getActiveBook(env.journalDb, 'USD', 'paper');
  if (idr === null || usd === null) throw new Error('No active paper book');
  return { IDR: idr, USD: usd };
}

/** The active paper book for one currency; the live-quote watch reads the IDR book directly. */
export function getActivePaperBook(env: TradingEnv, currency: PaperCurrency, nowMs = Date.now()): TradingBook {
  return activeBooks(env, nowMs)[currency];
}

/** Latest raw stored close per code (today's live bar included), for marks and legacy snapshot prices. */
export function latestRawMarks(marketDb: Db, codes: readonly string[]): Record<string, number> {
  const stmt = marketDb.prepare(codeBarsSql(['date', 'close'], { order: 'DESC', limit: true }));
  const marks: Record<string, number> = {};
  for (const code of codes) {
    const row = stmt.get({ code, limit: 1 }) as { close: number } | undefined;
    if (row !== undefined && Number.isFinite(row.close) && row.close > 0) marks[code] = row.close;
  }
  return marks;
}

/** Raw close of the newest session strictly before `date` (yyyymmdd), used as the ARA/ARB reference. */
export function previousCloseBefore(marketDb: Db, code: string, date: number): number | undefined {
  const bars = getBars(marketDb, code, { adjusted: false });
  for (let i = bars.length - 1; i >= 0; i -= 1) {
    const barDate = dayOf(bars[i].t);
    if (barDate < date) return bars[i].c;
  }
  return undefined;
}

function countArchived(env: TradingEnv, currency: PaperCurrency): number {
  return listBooks(env.journalDb, { kind: 'paper', currency, status: 'archived' }).length;
}

function infoFor(book: TradingBook, marks: Record<string, number>, asOfDate: number): TradingBookInfo {
  return {
    id: book.id,
    name: book.name,
    kind: book.kind,
    currency: book.currency,
    status: book.status,
    version: book.version,
    rulebookVersion: book.rulebookVersion,
    board: book.board,
    feeSchedule: { ...book.feeSchedule },
    settlementPolicy: book.settlementPolicy,
    allowShort: book.allowShort,
    archivedAt: book.archivedAt,
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
    summary: accountSummary(book, marks, asOfDate),
  };
}

/** Full legacy-compatible paper snapshot plus v2 book metadata. */
export function getPaperSnapshot(env: TradingEnv, nowMs = Date.now()): PaperSnapshot {
  const active = activeBooks(env, nowMs);
  const idr = active.IDR;
  const usd = active.USD;
  const codes = [...new Set([
    ...idr.positions.map(p => p.code), ...idr.orders.filter(o => o.status === 'open').map(o => o.code),
    ...usd.positions.map(p => p.code), ...usd.orders.filter(o => o.status === 'open').map(o => o.code),
  ])];
  const markPrices = latestRawMarks(env.marketDb, codes);
  const asOfDate = idxDateOfEpochMs(nowMs);
  return {
    state: legacyStateFromBooks(idr, usd),
    markPrices,
    books: {
      IDR: infoFor(idr, markPrices, asOfDate),
      USD: infoFor(usd, markPrices, asOfDate),
    },
    archivedCounts: {
      IDR: countArchived(env, 'IDR'),
      USD: countArchived(env, 'USD'),
    },
  };
}

function runEngine<T>(
  env: TradingEnv,
  bookId: string,
  nowMs: number,
  fn: (book: TradingBook) => EngineResult<T>,
): { book: TradingBook; result: EngineResult<T> | undefined } {
  let captured: EngineResult<T> | undefined;
  const outcome = runBookCommand(env.journalDb, bookId, { nowMs, actor: 'paper' }, book => {
    captured = fn(book);
    return captured;
  });
  return { book: outcome.book, result: outcome.replayed ? undefined : captured };
}

/**
 * Writes the tags and note given with an order to the journal record of the trade its fill opened. A trade that already
 * has a record is left alone: the user may have edited it.
 */
function recordEntryNotes(env: TradingEnv, book: TradingBook, result: EngineResult<unknown> | undefined, nowMs: number): void {
  for (const e of result?.events ?? []) {
    if (e.type !== 'trade.opened') continue;
    const tradeId = e.payload.tradeId as string;
    const orderId = result?.fills.find(f => f.tradeId === tradeId && f.orderId !== null)?.orderId;
    const order = orderId === undefined ? undefined : book.orders.find(o => o.id === orderId);
    if (order === undefined || (order.tags === undefined && order.note === undefined)) continue;
    if (listTradeMetadata(env.journalDb, book.id).has(tradeId)) continue;
    upsertTradeMetadata(env.journalDb, book.id, tradeId, {
      ...(order.tags === undefined ? {} : { tags: order.tags }),
      ...(order.note === undefined ? {} : { notes: order.note }),
    }, nowMs);
  }
}

function activeBookWithOrder(env: TradingEnv, nowMs: number, id: string): TradingBook {
  const books = activeBooks(env, nowMs);
  const found = books.IDR.orders.find(o => o.id === id) !== undefined
    ? books.IDR
    : books.USD.orders.find(o => o.id === id) !== undefined
      ? books.USD
      : null;
  if (found === null) throw new Error('Pending order not found');
  return found;
}

export function placePaperOrder(env: TradingEnv, req: PlaceOrderRequest, nowMs = Date.now()): PaperSnapshot {
  const book = activeBooks(env, nowMs)[currencyForCode(req.code)];
  const date = dayOf(req.barTime);
  const previousClose = previousCloseBefore(env.marketDb, req.code, date);
  const { trigger, cancelIfCloseBelow, expiresOn, targets, stopToEntry, tags, note, origin } = req;
  const { book: next, result } = runEngine(env, book.id, nowMs, b => placeOrder(b, {
    trigger, cancelIfCloseBelow, expiresOn, targets, stopToEntry, tags, note, origin,
    code: req.code,
    side: req.side,
    orderType: req.orderType,
    qty: req.qty,
    price: req.price,
    currentPrice: req.currentPrice,
    barTime: req.barTime,
    seenAt: req.seenAt,
    sl: req.sl ?? null,
    tp: req.tp ?? null,
    previousClose,
  }, { nowMs }));
  recordEntryNotes(env, next, result, nowMs);
  return getPaperSnapshot(env, nowMs);
}

export function updatePaperBrackets(
  env: TradingEnv,
  req: UpdateBracketsRequest,
  currentPrice?: number,
  nowMs = Date.now(),
): PaperSnapshot {
  const book = activeBooks(env, nowMs)[currencyForCode(req.code)];
  const seenAt = req.seenAt ?? latestBarDate(env.marketDb, req.code);
  runEngine(env, book.id, nowMs, b => updateBrackets(b, {
    code: req.code,
    sl: req.sl,
    tp: req.tp,
    seenAt,
  }, currentPrice, { nowMs }));
  return getPaperSnapshot(env, nowMs);
}

function latestBarDate(marketDb: Db, code: string): number | undefined {
  const v = marketDb.prepare(codeBarsSql(['date'], { order: 'DESC', limit: true }))
    .pluck().get({ code, limit: 1 }) as number | undefined;
  return v ?? undefined;
}

export function closePaperPosition(env: TradingEnv, req: ClosePositionRequest, nowMs = Date.now()): PaperSnapshot {
  const book = activeBooks(env, nowMs)[currencyForCode(req.code)];
  runEngine(env, book.id, nowMs, b => closePosition(b, {
    code: req.code,
    price: req.price,
    barTime: req.barTime,
    qty: req.qty,
  }, { nowMs }));
  return getPaperSnapshot(env, nowMs);
}

export function modifyPaperOrder(
  env: TradingEnv,
  req: ModifyOrderRequest,
  currentPrice?: number,
  nowMs = Date.now(),
): PaperSnapshot {
  const book = activeBookWithOrder(env, nowMs, req.id);
  const order = book.orders.find(o => o.id === req.id);
  const date = idxDateOfEpochMs(nowMs);
  const previousClose = order === undefined ? undefined : previousCloseBefore(env.marketDb, order.code, date);
  runEngine(env, book.id, nowMs, b => modifyOrder(b, {
    id: req.id,
    price: req.price,
    qty: req.qty,
    sl: req.sl,
    tp: req.tp,
    seenAt: req.seenAt,
    previousClose,
    tradeDate: date,
  }, currentPrice, { nowMs }));
  return getPaperSnapshot(env, nowMs);
}

export function cancelPaperOrder(env: TradingEnv, id: string, nowMs = Date.now()): PaperSnapshot {
  const book = activeBookWithOrder(env, nowMs, id);
  runEngine(env, book.id, nowMs, b => cancelOrder(b, id, { nowMs }));
  return getPaperSnapshot(env, nowMs);
}

function feeScheduleForNewBook(
  currency: PaperCurrency,
  req: ResetAccountRequest,
): FeeSchedule {
  if (req.feePreset !== undefined) {
    return scheduleFromPatch(defaultFeeSchedule(currency), req.feePreset, {
      buyBps: req.buyBps ?? req.feeBps,
      sellBps: req.sellBps ?? req.feeBps,
      feeBps: req.feeBps,
    });
  }
  if (req.feeBps !== undefined) return legacyFeeSchedule(req.feeBps);
  return defaultFeeSchedule(currency);
}

/**
 * Archives the active book for `req.currency` (history kept) and starts a fresh one. The legacy API calls this "reset";
 * v2 never deletes financial history.
 */
export function resetPaperAccount(env: TradingEnv, req: ResetAccountRequest, nowMs = Date.now()): PaperSnapshot {
  const active = activeBooks(env, nowMs);
  const prev = active[req.currency];
  const startingBalance = req.startingBalance ?? fromMinor(prev.startingCashMinor, req.currency);
  const feeSchedule = feeScheduleForNewBook(req.currency, req);
  const dayTrade = req.dayTrade !== undefined
    ? req.dayTrade
    : prev.settlementPolicy === 'day-trade';
  const next = createBook(
    {
      id: nextBookId(req.currency),
      name: req.currency === 'IDR' ? 'Paper IDR' : 'Paper USD',
      kind: 'paper',
      currency: req.currency,
      startingCashMinor: toMinor(startingBalance, req.currency),
      startingBalance,
      allowShort: req.currency !== 'IDR',
      settlementPolicy: req.currency === 'IDR' ? (dayTrade ? 'day-trade' : 'cash-t2') : 'instant',
      feeSchedule,
      createdAt: nowMs,
    },
    { nowMs },
  );
  env.journalDb.transaction(() => {
    const archived = archiveBook(prev, nowMs);
    saveBook(env.journalDb, archived, {
      expectedVersion: prev.version,
      actor: 'paper',
      nowMs,
      events: [{
        type: 'book.archived',
        occurredAt: idxDateOfEpochMs(nowMs),
        recordedAtMs: nowMs,
        payload: { bookId: prev.id, reason: 'reset', replacedBy: next.id },
      }],
    });
    insertBook(env.journalDb, next, 'paper');
  }).immediate();
  return getPaperSnapshot(env, nowMs);
}

export function updatePaperBookSettings(
  env: TradingEnv,
  patch: PaperBookSettingsPatch,
  nowMs = Date.now(),
): PaperSnapshot {
  if (!isCurrency(patch.currency)) throw new Error('Currency must be IDR or USD');
  const active = activeBooks(env, nowMs);
  const book = active[patch.currency];
  let changed = false;
  let next: TradingBook = book;
  if (patch.feePreset !== undefined || patch.buyBps !== undefined || patch.sellBps !== undefined) {
    if (patch.buyBps !== undefined && (!Number.isFinite(patch.buyBps) || patch.buyBps < 0 || patch.buyBps > MAX_FEE_BPS)) {
      throw new Error(`Buy fee must be between 0 and ${MAX_FEE_BPS / 100}%`);
    }
    if (patch.sellBps !== undefined && (!Number.isFinite(patch.sellBps) || patch.sellBps < 0 || patch.sellBps > MAX_FEE_BPS)) {
      throw new Error(`Sell fee must be between 0 and ${MAX_FEE_BPS / 100}%`);
    }
    const feeSchedule = scheduleFromPatch(book.feeSchedule, patch.feePreset, {
      buyBps: patch.buyBps,
      sellBps: patch.sellBps,
    });
    if (JSON.stringify(feeSchedule) !== JSON.stringify(book.feeSchedule)) {
      next = { ...next, feeSchedule };
      changed = true;
    }
  }
  if (patch.dayTrade !== undefined && patch.currency === 'IDR') {
    const policy: SettlementPolicy = patch.dayTrade ? 'day-trade' : 'cash-t2';
    if (next.settlementPolicy !== policy) {
      next = { ...next, settlementPolicy: policy };
      changed = true;
    }
  }
  if (patch.board !== undefined && next.board !== patch.board) {
    next = { ...next, board: patch.board as IdxBoard };
    changed = true;
  }
  if (patch.name !== undefined && patch.name.trim() !== '' && next.name !== patch.name.trim()) {
    next = { ...next, name: patch.name.trim() };
    changed = true;
  }
  if (changed) {
    runEngine(env, book.id, nowMs, b => {
      const updated: TradingBook = {
        ...b,
        feeSchedule: next.feeSchedule,
        settlementPolicy: next.settlementPolicy,
        board: next.board,
        name: next.name,
        version: b.version + 1,
        updatedAt: nowMs,
      };
      const event: TradingEvent = {
        type: 'book.updated',
        occurredAt: idxDateOfEpochMs(nowMs),
        recordedAtMs: nowMs,
        payload: {
          bookId: b.id,
          name: updated.name,
          feeSchedule: updated.feeSchedule,
          settlementPolicy: updated.settlementPolicy,
          board: updated.board,
        },
      };
      return { book: updated, events: [event], fills: [], trades: [], value: undefined };
    });
  }
  return getPaperSnapshot(env, nowMs);
}

export function createPaperBook(env: TradingEnv, input: CreatePaperBookInput, nowMs = Date.now()): PaperSnapshot {
  if (!isCurrency(input.currency)) throw new Error('Currency must be IDR or USD');
  ensurePaperBooks(env, nowMs);
  const currency = input.currency;
  const feeSchedule = input.feePreset !== undefined
    ? scheduleFromPatch(defaultFeeSchedule(currency), input.feePreset, { buyBps: input.buyBps, sellBps: input.sellBps })
    : defaultFeeSchedule(currency);
  const startingBalance = input.startingBalance ?? DEFAULT_PAPER_BALANCE[currency];
  if (!Number.isFinite(startingBalance) || startingBalance <= 0) throw new Error('Starting balance must be positive');
  const dayTrade = input.dayTrade === true;
  const book = createBook(
    {
      id: nextBookId(currency),
      name: input.name?.trim() || (currency === 'IDR' ? 'Paper IDR' : 'Paper USD'),
      kind: 'paper',
      currency,
      startingCashMinor: toMinor(startingBalance, currency),
      startingBalance,
      allowShort: currency !== 'IDR',
      settlementPolicy: currency === 'IDR' ? (dayTrade ? 'day-trade' : 'cash-t2') : 'instant',
      feeSchedule,
      board: input.board ?? 'main',
      createdAt: nowMs,
    },
    { nowMs },
  );
  insertBook(env.journalDb, book, 'paper');
  return getPaperSnapshot(env, nowMs);
}

export function activatePaperBook(env: TradingEnv, id: string, nowMs = Date.now()): PaperSnapshot {
  ensurePaperBooks(env, nowMs);
  const book = getBook(env.journalDb, id);
  if (book === null || book.kind !== 'paper') throw new Error('Paper book not found');
  if (book.status !== 'active') throw new Error('Archived books cannot be made active');
  runEngine(env, book.id, nowMs, b => ({
    book: { ...b, updatedAt: nowMs, version: b.version + 1 },
    events: [{
      type: 'book.updated',
      occurredAt: idxDateOfEpochMs(nowMs),
      recordedAtMs: nowMs,
      payload: { bookId: b.id, active: true },
    }],
    fills: [],
    trades: [],
    value: undefined,
  }));
  return getPaperSnapshot(env, nowMs);
}

export function archivePaperBook(env: TradingEnv, id: string, nowMs = Date.now()): PaperSnapshot {
  const active = activeBooks(env, nowMs);
  const book = getBook(env.journalDb, id);
  if (book === null || book.kind !== 'paper') throw new Error('Paper book not found');
  if (book.status === 'archived') return getPaperSnapshot(env, nowMs);
  const currency = book.currency;
  const replacement = book.id === active[currency].id
    ? createBook({
      id: nextBookId(currency),
      name: currency === 'IDR' ? 'Paper IDR' : 'Paper USD',
      kind: 'paper',
      currency,
      startingCashMinor: toMinor(DEFAULT_PAPER_BALANCE[currency], currency),
      startingBalance: DEFAULT_PAPER_BALANCE[currency],
      allowShort: currency !== 'IDR',
      settlementPolicy: defaultSettlementPolicy(currency),
      feeSchedule: defaultFeeSchedule(currency),
      createdAt: nowMs,
    }, { nowMs })
    : null;
  env.journalDb.transaction(() => {
    const archived = archiveBook(book, nowMs);
    saveBook(env.journalDb, archived, {
      expectedVersion: book.version,
      actor: 'paper',
      nowMs,
      events: [{
        type: 'book.archived',
        occurredAt: idxDateOfEpochMs(nowMs),
        recordedAtMs: nowMs,
        payload: { bookId: book.id, replacedBy: replacement?.id ?? null },
      }],
    });
    if (replacement !== null) insertBook(env.journalDb, replacement, 'paper');
  }).immediate();
  return getPaperSnapshot(env, nowMs);
}

export function evaluatePaperTicker(
  env: TradingEnv,
  req: EvaluateBarsRequest,
  nowMs = Date.now(),
): PaperEvalResponse {
  const book = activeBooks(env, nowMs)[currencyForCode(req.code)];
  const { book: next, result } = runEngine(env, book.id, nowMs, b => evaluateBars(b, req.code, req.bars, {
    nowMs,
    settledBefore: req.settledBefore,
    seenAt: req.seenAt,
  }));
  recordEntryNotes(env, next, result, nowMs);
  const snapshot = getPaperSnapshot(env, nowMs);
  return {
    ...snapshot,
    events: result === undefined ? [] : legacyFillEventsFromResult(next, result.fills),
  };
}

export function evaluateOpenPaperTickers(env: TradingEnv, nowMs = Date.now()): PaperFillEvent[] {
  const books = activeBooks(env, nowMs);
  const allEvents: PaperFillEvent[] = [];
  for (const currency of PAPER_CURRENCIES) {
    let book = books[currency];
    const codes = [...new Set([
      ...book.positions.map(p => p.code),
      ...book.orders.filter(o => o.status === 'open').map(o => o.code),
    ])];
    for (const code of codes) {
      const bars = getBars(env.marketDb, code, { adjusted: false });
      if (bars.length === 0) continue;
      const { book: next, result } = runEngine(env, book.id, nowMs, b => evaluateBars(b, code, bars, { nowMs }));
      book = next;
      recordEntryNotes(env, next, result, nowMs);
      if (result !== undefined && result.fills.length > 0) {
        allEvents.push(...legacyFillEventsFromResult(next, result.fills));
      }
    }
  }
  return allEvents;
}

export function listPaperBooks(env: TradingEnv, currency?: PaperCurrency): TradingBook[] {
  ensurePaperBooks(env);
  return listBooks(env.journalDb, currency === undefined ? { kind: 'paper' } : { kind: 'paper', currency });
}

export function tradingErrorIs(e: unknown, code: string): boolean {
  return e instanceof TradingError && e.code === code;
}

export { idxSettlementDate, sellableQty };

export type TradingService = {
  db: TradingEnv;
  snapshot(nowMs?: number): PaperSnapshot;
  placeOrder(req: PlaceOrderRequest, nowMs?: number): PaperSnapshot;
  updateBrackets(req: UpdateBracketsRequest, currentPrice?: number, nowMs?: number): PaperSnapshot;
  closePosition(req: ClosePositionRequest, nowMs?: number): PaperSnapshot;
  modifyOrder(req: ModifyOrderRequest, currentPrice?: number, nowMs?: number): PaperSnapshot;
  cancelOrder(id: string, nowMs?: number): PaperSnapshot;
  resetAccount(req: ResetAccountRequest, nowMs?: number): PaperSnapshot;
  evaluateTicker(req: EvaluateBarsRequest, nowMs?: number): PaperEvalResponse;
  evaluateOpen(nowMs?: number): PaperFillEvent[];
  updateBookSettings(patch: PaperBookSettingsPatch, nowMs?: number): PaperSnapshot;
  createBook(input: CreatePaperBookInput, nowMs?: number): PaperSnapshot;
  activateBook(id: string, nowMs?: number): PaperSnapshot;
  archiveBook(id: string, nowMs?: number): PaperSnapshot;
};

/** Bound trading service used by the composition root and tests. */
export function createTradingService(env: TradingEnv): TradingService {
  ensurePaperBooks(env);
  return {
    db: env,
    snapshot: now => getPaperSnapshot(env, now),
    placeOrder: (req, now) => placePaperOrder(env, req, now),
    updateBrackets: (req, price, now) => updatePaperBrackets(env, req, price, now),
    closePosition: (req, now) => closePaperPosition(env, req, now),
    modifyOrder: (req, price, now) => modifyPaperOrder(env, req, price, now),
    cancelOrder: (id, now) => cancelPaperOrder(env, id, now),
    resetAccount: (req, now) => resetPaperAccount(env, req, now),
    evaluateTicker: (req, now) => evaluatePaperTicker(env, req, now),
    evaluateOpen: now => evaluateOpenPaperTickers(env, now),
    updateBookSettings: (patch, now) => updatePaperBookSettings(env, patch, now),
    createBook: (input, now) => createPaperBook(env, input, now),
    activateBook: (id, now) => activatePaperBook(env, id, now),
    archiveBook: (id, now) => archivePaperBook(env, id, now),
  };
}
