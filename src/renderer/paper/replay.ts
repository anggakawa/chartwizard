// Pure helpers for interactive Bar Replay: zero-lookahead payload slicing, equity curve and end-of-session summary.
import { barLabel, dayOf, isMinuteKey } from '../../shared/bar-time';
import { accountSummary, tagBreakdown, type AccountSummary, type ReplayEquityPoint, type TagStat } from '../../shared/paper-stats';
import { calcSideFee } from '../../shared/paper-engine';
import { paperCurrencyOf } from '../../shared/paper-sizing';
import { bareCode } from '../../shared/markets';
import type { ChartPayload } from '../../shared/ipc';
import type { PaperState, PaperTrade } from '../../shared/paper';
import type { PatternHit } from '../../shared/types';
import type { Bar } from '../../shared/types';

export type { ReplayEquityPoint, TagStat } from '../../shared/paper-stats';

export type ReplaySpeed = 0.5 | 1 | 2 | 4;
export const REPLAY_SPEEDS: readonly ReplaySpeed[] = [0.5, 1, 2, 4];

export type ReplaySessionSummary = {
  sessionId?: string | null;
  code: string;
  startTime: number;
  endTime: number;
  barsPlayed: number;
  buyAndHoldPct: number;
  stats: AccountSummary;
  trades: PaperTrade[];
  equityCurve: ReplayEquityPoint[];
  totalFees: number;
  tagStats: TagStat[];
};

/**
 * Slices a `ChartPayload` to `0..cutIdx` inclusive so indicators, overlays, order flow, order book and foreign flow
 * have zero lookahead past the replay cursor. Blind-off pattern hits must come from `replayHits` (a zero-lookahead
 * scan of the sliced bars); the full-history `payload.hits` is never used.
 */
export function slicePayloadForReplay(
  payload: ChartPayload,
  cutIdx: number,
  hidePatterns: boolean,
  replayHits?: readonly PatternHit[],
): ChartPayload {
  const n = payload.bars.length;
  if (n === 0) return payload;
  const clamped = Math.max(0, Math.min(n - 1, cutIdx));
  const bars = payload.bars.slice(0, clamped + 1);
  const lastT = bars[bars.length - 1].t;
  const lastDay = dayOf(lastT);
  const hits = hidePatterns ? [] : replayHits ? [...replayHits] : [];
  const flow = payload.flow.state === 'ok'
    ? { ...payload.flow, points: payload.flow.points.filter(pt => pt.t <= lastT) }
    : payload.flow;
  const orderflow = payload.orderflow.state === 'ok'
    ? {
      ...payload.orderflow,
      bars: payload.orderflow.bars.filter(b => b.t <= lastT),
      daily: payload.orderflow.daily.filter(d => d.t <= lastT),
      trades: payload.orderflow.trades.filter(tr => tr.t <= lastT),
      levels: payload.orderflow.levels.filter(lv => lv.date <= lastDay),
    }
    : payload.orderflow;
  let book = payload.book;
  if (book && book.state === 'ok') {
    const { live: _live, ...rest } = book;
    const minutes = book.minutes.filter(m => (isMinuteKey(lastT) ? m.t <= lastT : dayOf(m.t) <= lastDay));
    book = { ...rest, minutes };
  }
  return {
    ...payload,
    bars,
    hits,
    live: clamped === n - 1 ? payload.live : null,
    flow,
    orderflow,
    ...(book !== undefined ? { book } : {}),
  };
}

/** Clamps a user-picked replay cut index so at least one bar exists before and (when possible) after the cut. */
export function clampCutIndex(logical: number, barCount: number): number {
  if (barCount <= 1) return 0;
  return Math.max(0, Math.min(barCount - 2, Math.round(logical)));
}

/** Index of the last bar whose day is at or before `ymd`; clamps to 0 before the first bar and the last index after it. */
export function findBarIndexAtOrBefore(bars: readonly Pick<Bar, 't'>[], ymd: number): number {
  if (bars.length === 0) return 0;
  let lo = 0;
  let hi = bars.length - 1;
  let ans = 0;
  let found = false;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (dayOf(bars[mid].t) <= ymd) {
      ans = mid;
      found = true;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found ? ans : 0;
}

/** Resolves a saved bar time key to an exact index, or the last preceding bar otherwise. */
export function resolveReplayBarIndex(bars: readonly Pick<Bar, 't'>[], t: number): number {
  if (bars.length === 0) return 0;
  const exact = bars.findIndex(b => b.t === t);
  if (exact >= 0) return exact;
  if (!isMinuteKey(t)) return findBarIndexAtOrBefore(bars, dayOf(t));
  let lo = 0;
  let hi = bars.length - 1;
  let ans = 0;
  let found = false;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].t <= t) {
      ans = mid;
      found = true;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found ? ans : 0;
}

/** Default editable name for a new replay session: `{BARE_CODE} {TF} · {YYYY-MM-DD}`. */
export function defaultReplaySessionName(code: string, tf: string, startTime: number): string {
  return `${bareCode(code.toUpperCase())} ${tf} · ${barLabel(dayOf(startTime))}`;
}

/** Builds one equity-curve point for the replay wallet, marking open positions at `currentBar.c`. */
export function makeEquityPoint(
  state: PaperState,
  code: string,
  startBar: Pick<Bar, 'c'>,
  currentBar: Pick<Bar, 't' | 'c'>,
  prevPeak: number,
): { point: ReplayEquityPoint; peak: number } {
  const upper = code.toUpperCase();
  const currency = paperCurrencyOf(upper);
  const marks = new Map<string, number>([[upper, currentBar.c]]);
  const stats = accountSummary(state, currency, marks);
  const start = state.accounts[currency].startingBalance;
  const equity = stats.equity;
  const retPct = start > 0 ? ((equity - start) / start) * 100 : 0;
  const basePeak = Number.isFinite(prevPeak) && prevPeak > 0 ? prevPeak : equity;
  const peak = Math.max(basePeak, equity);
  const ddPct = peak > 0 ? ((equity - peak) / peak) * 100 : 0;
  const bhPct = startBar.c > 0 ? ((currentBar.c - startBar.c) / startBar.c) * 100 : 0;
  return {
    point: { t: currentBar.t, equity, retPct, ddPct, bhPct },
    peak,
  };
}

/** Builds a replay session summary comparing the trader's simulated return against buy-and-hold over the same bars. */
export function buildReplaySummary(
  state: PaperState,
  code: string,
  startBar: Bar,
  endBar: Bar,
  barsPlayed: number,
  equityCurve: readonly ReplayEquityPoint[] = [],
  sessionId: string | null = null,
): ReplaySessionSummary {
  const upper = code.toUpperCase();
  const currency = paperCurrencyOf(upper);
  const markPrices = new Map<string, number>([[upper, endBar.c]]);
  const rawStats = accountSummary(state, currency, markPrices);
  const buyAndHoldPct = startBar.c > 0 ? ((endBar.c - startBar.c) / startBar.c) * 100 : 0;
  const trades = state.trades.filter(t => t.currency === currency);
  const account = state.accounts[currency];
  const closedFees = trades.reduce((sum, t) => sum + t.fees, 0);
  const openFees = state.positions
    .filter(p => p.currency === currency)
    .reduce((sum, p) => sum + calcSideFee(p.qty * p.avgEntry, account, p.side === 'long' ? 'buy' : 'sell'), 0);
  const curve = [...equityCurve];
  const curveMaxDd = curve.reduce((m, pt) => (pt.ddPct < 0 ? Math.max(m, -pt.ddPct) : m), 0);
  const stats: AccountSummary = { ...rawStats, maxDrawdownPct: Math.max(rawStats.maxDrawdownPct, curveMaxDd) };
  return {
    sessionId,
    code: upper,
    startTime: startBar.t,
    endTime: endBar.t,
    barsPlayed,
    buyAndHoldPct,
    stats,
    trades,
    equityCurve: curve,
    totalFees: closedFees + openFees,
    tagStats: tagBreakdown(trades),
  };
}
