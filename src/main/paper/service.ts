// Main-process paper-trading service: combines SQLite persistence with the pure engine in src/paper/.
import {
  cancelPendingOrder,
  closePosition,
  modifyPendingOrder,
  placeOrder,
  resetAccount,
  updateBrackets,
} from '../../shared/paper-engine';
import { evaluateBars, type OhlcBar } from '../../shared/paper-eval';
import type {
  ClosePositionRequest,
  ModifyOrderRequest,
  PaperFillEvent,
  PaperState,
  PlaceOrderRequest,
  ResetAccountRequest,
  UpdateBracketsRequest,
} from '../../shared/paper';
import { getBars } from '../db/bars';
import type { Db } from '../db/open';
import { activePaperCodes, latestPaperMarkPrices, readPaperState, writePaperState } from '../db/paper';

export type PaperSnapshot = {
  state: PaperState;
  /** Latest stored adjusted closes for every open position's ticker, so the Trade Drawer shows live equity immediately. */
  markPrices: Record<string, number>;
};

export type PaperEvalResponse = PaperSnapshot & {
  events: PaperFillEvent[];
};

function snapshot(db: Db, state: PaperState): PaperSnapshot {
  const codes = [...new Set([...state.positions.map(p => p.code), ...state.orders.map(o => o.code)])];
  return { state, markPrices: latestPaperMarkPrices(db, codes) };
}

export function getPaperSnapshot(db: Db, nowMs = Date.now()): PaperSnapshot {
  const state = readPaperState(db, nowMs);
  return snapshot(db, state);
}

export function placePaperOrder(db: Db, req: PlaceOrderRequest, nowMs = Date.now()): PaperSnapshot {
  const cur = readPaperState(db, nowMs);
  const next = placeOrder(cur, req, { nowMs });
  writePaperState(db, next);
  return snapshot(db, next);
}

export function updatePaperBrackets(db: Db, req: UpdateBracketsRequest, currentPrice?: number, nowMs = Date.now()): PaperSnapshot {
  const cur = readPaperState(db, nowMs);
  const next = updateBrackets(cur, req, currentPrice);
  writePaperState(db, next);
  return snapshot(db, next);
}

export function closePaperPosition(db: Db, req: ClosePositionRequest, nowMs = Date.now()): PaperSnapshot {
  const cur = readPaperState(db, nowMs);
  const next = closePosition(cur, req, { nowMs });
  writePaperState(db, next);
  return snapshot(db, next);
}

export function modifyPaperOrder(db: Db, req: ModifyOrderRequest, currentPrice?: number, nowMs = Date.now()): PaperSnapshot {
  const cur = readPaperState(db, nowMs);
  const next = modifyPendingOrder(cur, req, currentPrice);
  writePaperState(db, next);
  return snapshot(db, next);
}

export function cancelPaperOrder(db: Db, id: string, nowMs = Date.now()): PaperSnapshot {
  const cur = readPaperState(db, nowMs);
  const next = cancelPendingOrder(cur, id);
  writePaperState(db, next);
  return snapshot(db, next);
}

export function resetPaperAccount(db: Db, req: ResetAccountRequest, nowMs = Date.now()): PaperSnapshot {
  const cur = readPaperState(db, nowMs);
  const next = resetAccount(cur, req, nowMs);
  writePaperState(db, next);
  return snapshot(db, next);
}

/** Evaluates newly loaded bars for one ticker against its live paper position/orders. */
export function evaluatePaperTicker(db: Db, code: string, bars: readonly OhlcBar[], nowMs = Date.now()): PaperEvalResponse {
  const cur = readPaperState(db, nowMs);
  const { state: next, events } = evaluateBars(cur, code, bars, { nowMs });
  if (next !== cur) writePaperState(db, next);
  return { ...snapshot(db, next), events };
}

/**
 * Post-sync sweep across every ticker that currently holds an open live paper position or pending order.
 * Reads each ticker's stored adjusted bars (including today's live bar) and persists any triggered fills.
 */
export function evaluateOpenPaperTickers(db: Db, nowMs = Date.now()): PaperFillEvent[] {
  const codes = activePaperCodes(db);
  if (codes.length === 0) return [];
  let cur = readPaperState(db, nowMs);
  const allEvents: PaperFillEvent[] = [];
  let changed = false;
  for (const code of codes) {
    const bars = getBars(db, code, { adjusted: true });
    if (bars.length === 0) continue;
    const { state: next, events } = evaluateBars(cur, code, bars, { nowMs });
    if (next !== cur) {
      cur = next;
      changed = true;
    }
    if (events.length > 0) allEvents.push(...events);
  }
  if (changed) writePaperState(db, cur);
  return allEvents;
}
