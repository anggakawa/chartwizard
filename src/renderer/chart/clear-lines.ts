// Clear lines: moving averages coloured and thickened by their period, tagged with it, and drawn once per period, so a
// chart full of averages reads by shape and label instead of by matching colours. Pure: the chart view applies the result.
import type { Computed } from './ChartLegend';
import type { IndicatorLine, IndicatorOutput, LineWidth, MaType } from './indicators';

/** A theme's four colours for moving averages, fast to slow. */
export type MaRamp = readonly [string, string, string, string];

const LN_FAST = Math.log(3), LN_SLOW = Math.log(200);
/** Default moving-average opacity (~40%), keeping price candles the visual hero until hovered or pinned. */
export const DEFAULT_MA_ALPHA = 0x66;
/** Opacity (~18%) of non-spotlit moving averages while one line is hovered or pinned. */
export const FADED_MA_ALPHA = 0x2e;

const rgb = (hex: string) => [1, 3, 5].map(k => parseInt(hex.slice(k, k + 2), 16));
const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, '0');

/** The colour of a `period` average: its place between 3 and 200 on a log scale, along the ramp's stops. */
export function rampColor(period: number, ramp: MaRamp): string {
  const t = Math.min(1, Math.max(0, (Math.log(period) - LN_FAST) / (LN_SLOW - LN_FAST)));
  const at = t * (ramp.length - 1);
  const i = Math.min(ramp.length - 2, Math.floor(at)), f = at - i;
  const [a, b] = [rgb(ramp[i]), rgb(ramp[i + 1])];
  return `#${a.map((x, k) => hex2(x + (b[k] - x) * f)).join('')}`;
}

/** A `period` average's thickness: the slower, the thicker. */
export function maWidth(period: number): LineWidth {
  return period < 10 ? 1 : period < 50 ? 2 : period < 150 ? 3 : 4;
}

/** `#rrggbb` with an alpha of `alpha` out of 255. */
export function withAlpha(hex: string, alpha: number): string {
  return `${hex.slice(0, 7).toLowerCase()}${hex2(alpha)}`;
}

/** What the spotlight calls line `lineIndex` of indicator `uid`. */
export const maKey = (uid: string, lineIndex: number) => `${uid}:${lineIndex}`;

type ClearCache = { key: string; out: IndicatorOutput };
const CLEAR_OUT_CACHE = new WeakMap<IndicatorOutput, ClearCache>();

/**
 * The rows with their moving averages styled by period and tagged, and a period already drawn by an earlier visible row
 * (or earlier in the same row) left out. Hidden rows are styled but claim no period, so they never hide a visible copy.
 * Reuses the styled `IndicatorOutput` object when the input `out`, ramp, mixed flag and kept-line mask are unchanged,
 * so editing an unrelated indicator does not force `ChartView` to call `setData()` on every MA series.
 */
export function applyClearLines(rows: readonly Computed[], ramp: MaRamp): Computed[] {
  const visibleMa = (r: Computed) => (r.hidden || !r.out ? [] : r.out.lines.flatMap(l => (l.ma ? [l.ma] : [])));
  const mixed = new Set(rows.flatMap(r => visibleMa(r).map(m => m.type))).size > 1;
  const rampKey = `${ramp[0]}|${ramp[1]}|${ramp[2]}|${ramp[3]}|${mixed ? 1 : 0}`;
  const claimed = new Set<string>();
  return rows.map(r => {
    if (!r.out || !r.out.lines.some(l => l.ma)) return r;
    const kept: boolean[] = new Array(r.out.lines.length);
    for (let i = 0; i < r.out.lines.length; i++) {
      const l = r.out.lines[i];
      if (!l.ma) { kept[i] = true; continue; }
      const id = `${l.ma.type}:${l.ma.period}`;
      if (!r.hidden) {
        if (claimed.has(id)) { kept[i] = false; continue; }
        claimed.add(id);
      }
      kept[i] = true;
    }
    const cacheKey = `${rampKey}|${kept.map(k => (k ? '1' : '0')).join('')}`;
    const hit = CLEAR_OUT_CACHE.get(r.out);
    if (hit && hit.key === cacheKey) return { ...r, out: hit.out };
    const lines: IndicatorLine[] = [];
    for (let i = 0; i < r.out.lines.length; i++) {
      if (!kept[i]) continue;
      const l = r.out.lines[i];
      if (!l.ma) { lines.push(l); continue; }
      const styled: IndicatorLine = { ...l, color: rampColor(l.ma.period, ramp), width: maWidth(l.ma.period), tag: tagText(l.ma, mixed) };
      delete styled.colors;
      lines.push(styled);
    }
    const styledOut: IndicatorOutput = { ...r.out, lines };
    CLEAR_OUT_CACHE.set(r.out, { key: cacheKey, out: styledOut });
    return { ...r, out: styledOut };
  });
}

const tagText = (ma: { type: MaType; period: number }, mixed: boolean) => (mixed ? `${ma.type} ${ma.period}` : String(ma.period));

/**
 * A moving average's colour and width with line `spot` spotlit: 40% opacity and sleek width (≤2px) at rest so candles stay
 * the hero, elevated to 100% opacity and one step thicker (≤3px) when hovered or pinned while sibling lines fade further.
 */
export function spotlightStyle(color: string, width: LineWidth, key: string, spot: string | null): { color: string; lineWidth: LineWidth } {
  const restW = Math.min(width, 2) as LineWidth;
  if (spot === null) return { color: withAlpha(color, DEFAULT_MA_ALPHA), lineWidth: restW };
  if (key === spot) return { color, lineWidth: Math.min(restW + 1, 3) as LineWidth };
  return { color: withAlpha(color, FADED_MA_ALPHA), lineWidth: restW };
}

/** A line-end tag: the line it names (`maKey`), its text and colour, and the line's values, to find where it ends. */
export type MaTag = { key: string; text: string; period: number; color: string; values: readonly number[] };

/** The tags of every tagged line of the visible rows. */
export function maTags(rows: readonly Computed[]): MaTag[] {
  return rows.flatMap(r => (r.hidden || !r.out ? [] : r.out.lines.flatMap((l, i) => (
    l.tag === undefined ? [] : [{ key: maKey(r.inst.uid, i), text: l.tag, period: l.ma?.period ?? 0, color: l.color, values: l.values }]
  ))));
}

/** The index of the last finite value, or -1 when there is none (an average longer than the history). */
export function lastFinite(values: readonly number[]): number {
  for (let i = values.length - 1; i >= 0; i--) if (Number.isFinite(values[i])) return i;
  return -1;
}

