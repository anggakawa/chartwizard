// Pure helpers for interactive Bar Replay: zero-lookahead payload slicing and end-of-session summary.
import { accountSummary, type AccountSummary } from '../../shared/paper-stats';
import { paperCurrencyOf } from '../../shared/paper-sizing';
import type { ChartPayload } from '../../shared/ipc';
import type { PaperState, PaperTrade } from '../../shared/paper';
import type { Bar } from '../../shared/types';

export type ReplaySpeed = 0.5 | 1 | 2 | 4;
export const REPLAY_SPEEDS: readonly ReplaySpeed[] = [0.5, 1, 2, 4];

export type ReplaySessionSummary = {
  code: string;
  startTime: number;
  endTime: number;
  barsPlayed: number;
  buyAndHoldPct: number;
  stats: AccountSummary;
  trades: PaperTrade[];
};

/**
 * Slices a `ChartPayload` to `0..cutIdx` inclusive so indicators, overlays, and foreign flow
 * have zero lookahead past the replay cursor.
 */
export function slicePayloadForReplay(payload: ChartPayload, cutIdx: number, hidePatterns: boolean): ChartPayload {
  const n = payload.bars.length;
  if (n === 0) return payload;
  const clamped = Math.max(0, Math.min(n - 1, cutIdx));
  const bars = payload.bars.slice(0, clamped + 1);
  const lastT = bars[bars.length - 1].t;
  const hits = hidePatterns ? [] : payload.hits.filter(h => h.endIdx <= clamped);
  const flow = payload.flow.state === 'ok'
    ? { ...payload.flow, points: payload.flow.points.filter(pt => pt.t <= lastT) }
    : payload.flow;
  return {
    ...payload,
    bars,
    hits,
    live: clamped === n - 1 ? payload.live : null,
    flow,
  };
}

/** Clamps a user-picked replay cut index so at least one bar exists before and (when possible) after the cut. */
export function clampCutIndex(logical: number, barCount: number): number {
  if (barCount <= 1) return 0;
  return Math.max(0, Math.min(barCount - 2, Math.round(logical)));
}

/** Builds a replay session summary comparing the trader's simulated return against buy-and-hold over the same bars. */
export function buildReplaySummary(
  state: PaperState,
  code: string,
  startBar: Bar,
  endBar: Bar,
  barsPlayed: number,
): ReplaySessionSummary {
  const currency = paperCurrencyOf(code);
  const markPrices = new Map<string, number>([[code.toUpperCase(), endBar.c]]);
  const stats = accountSummary(state, currency, markPrices);
  const buyAndHoldPct = startBar.c > 0 ? ((endBar.c - startBar.c) / startBar.c) * 100 : 0;
  return {
    code: code.toUpperCase(),
    startTime: startBar.t,
    endTime: endBar.t,
    barsPlayed,
    buyAndHoldPct,
    stats,
    trades: state.trades.filter(t => t.currency === currency),
  };
}
