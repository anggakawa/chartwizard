// The backtest record shown next to a live pattern hit, as lookup and text: the Scanner's Record column and the chart sidebar's line.
// Pure: no DOM, no window.idx.
import type { PatternHit } from '../../engine/index';
import { FEW_SIGNALS, isSignalStatus, recordKey, type BacktestSummary, type RecordEntry } from '../../shared/backtest';
import { marketOf } from '../../shared/markets';
import { humanName } from '../format';
import { fmtPct, fmtRate } from './view';

type HitGroup = Pick<PatternHit, 'name' | 'status' | 'bias'>;

/** The record of a hit, or null when it has none: only a daily IDX stock's hit (not the index) that is confirmed or breakout, with a summary entry. */
export function recordFor(summary: BacktestSummary | null, hit: HitGroup, code: string, tf: string): RecordEntry | null {
  if (summary === null || tf !== 'D' || marketOf(code) !== 'IDX' || code.endsWith('.INDX') || !isSignalStatus(hit.status)) return null;
  return summary[recordKey(hit.name, hit.status, hit.bias)] ?? null;
}

/** The short form of a record: the 20-day win rate and the number of signals (`56% · 412`), `few` below `FEW_SIGNALS` signals, `—` for none. */
export function recordText(e: RecordEntry | null): string {
  if (e === null) return '—';
  return e.signals < FEW_SIGNALS ? 'few' : `${fmtRate(e.winRate)} · ${e.signals}`;
}

/**
 * The chart sidebar's form of a record, labelled since no column header names the numbers there: `56% up in 20d · 412 signals`,
 * with counts of 10,000 or more in thousands (`123k`), and `Few past signals` below `FEW_SIGNALS`.
 */
export function recordLine(hit: HitGroup, e: RecordEntry): string {
  if (e.signals < FEW_SIGNALS) return 'Few past signals';
  const n = e.signals >= 10_000 ? `${Math.round(e.signals / 1000)}k` : e.signals.toLocaleString('en-US');
  return `${fmtRate(e.winRate)} ${hit.bias === 'bearish' ? 'down' : 'up'} in 20d · ${n} signals`;
}

/** The record spelled out, as the hover title of its short form; the target clause is left out when the entry has no target share. */
export function recordTitle(hit: HitGroup, e: RecordEntry): string {
  const dir = hit.bias === 'bearish' ? 'down' : 'up';
  const target = e.targetRate === null ? '' : `, target reached ${fmtRate(e.targetRate)}`;
  return `${humanName(hit.name)}, ${hit.status}, on IDX: ${e.signals.toLocaleString('en-US')} past signals, ${fmtRate(e.winRate)} ${dir} after 20 days, median ${fmtPct(e.median, true)}${target}.`;
}
