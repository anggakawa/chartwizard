// Unusual volume, the first data-free step of bandarmology: days a big player likely traded, read from daily OHLCV alone.
// A day counts when its volume is at least `mult` times the average of the `length` days before it, and its candle says
// the volume was taken in rather than dumped: a small body (absorption, supply soaked up without the price giving way) or
// a close in the top third of the range (buyers held the price up). Pure: no DOM, no lightweight-charts.
import type { Bar } from '../../engine/index';
import { fmtRatio } from '../format';

export type VolumeSignalKind = 'absorption' | 'strongClose';
export type VolumeSignal = { idx: number; kind: VolumeSignalKind; /** Volume over its average, e.g. 3.1 */ ratio: number };
export type VolumeSignalOptions = { length: number; mult: number; /** The largest body, as a share of the range, that counts as small. */ maxBody: number };

export const VOLUME_SIGNAL_DEFAULTS: VolumeSignalOptions = { length: 20, mult: 2.5, maxBody: 0.3 };

/** A close at or above this share of the range, from the low, is in its top third. */
const TOP_THIRD = 2 / 3;

/**
 * Each bar's volume over the average volume of the `length` bars before it, the bar itself left out so a spike does not
 * raise its own bar: NaN for the first `length` bars and where those bars had no volume.
 */
export function volumeRatios(bars: readonly Bar[], length: number): number[] {
  const n = bars.length;
  const out = new Array<number>(n).fill(NaN);
  if (length <= 0 || n <= length) return out;
  let sum = 0;
  for (let i = 0; i < length; i++) sum += bars[i].v;
  for (let i = length; i < n; i++) {
    out[i] = sum > 0 ? bars[i].v / (sum / length) : NaN;
    sum += bars[i].v - bars[i - length].v;
  }
  return out;
}

/**
 * The unusual-volume days, oldest first. A small body is checked first, so a doji in the top third reads as absorption.
 * A bar with no range (a locked limit move) has no candle to read and never counts.
 */
export function unusualVolume(bars: readonly Bar[], opts: VolumeSignalOptions = VOLUME_SIGNAL_DEFAULTS): VolumeSignal[] {
  const ratios = volumeRatios(bars, opts.length);
  const out: VolumeSignal[] = [];
  bars.forEach((b, i) => {
    const ratio = ratios[i], range = b.h - b.l;
    if (!(ratio >= opts.mult) || range <= 0) return;
    const kind: VolumeSignalKind | null = Math.abs(b.c - b.o) <= opts.maxBody * range ? 'absorption'
      : (b.c - b.l) / range >= TOP_THIRD ? 'strongClose' : null;
    if (kind) out.push({ idx: i, kind, ratio });
  });
  return out;
}

export const SIGNAL_COLORS: Record<VolumeSignalKind, string> = { absorption: '#ff9800', strongClose: '#2962ff' };
const SIGNAL_NAMES: Record<VolumeSignalKind, string> = { absorption: 'Absorption', strongClose: 'Strong close' };

/** A signal as the legend shows it for the bar under the crosshair: `Absorption 3.14×`. */
export function signalText(s: VolumeSignal): string {
  return `${SIGNAL_NAMES[s.kind]} ${fmtRatio(s.ratio)}`;
}

/** The volume-pane markers: a small dot above each signal's volume bar, orange for absorption, blue for a strong close. */
export function signalMarkers(signals: readonly VolumeSignal[]): { idx: number; color: string; shape: 'circle'; position: 'aboveBar'; size: number }[] {
  return signals.map(s => ({ idx: s.idx, color: SIGNAL_COLORS[s.kind], shape: 'circle', position: 'aboveBar', size: 0.6 }));
}
