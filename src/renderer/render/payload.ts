// What the chart image page is sent and what it answers (main builds the payload in src/main/mcp/draw-payload.ts), and the
// indicator recolouring the page applies. Pure: no DOM, no lightweight-charts.
import type { Bar, PatternHit } from '../../shared/types';
import type { IndicatorOutput, Placement, ValueFormat } from '../chart/indicators';
import type { ChartColors, ThemeId } from '../chart/theme';

/** One indicator to draw: its legend label, where it goes, how its axis reads, and its lines cut to the window. */
export type DrawIndicator = {
  label: string; placement: Placement; format: ValueFormat; output: IndicatorOutput;
  /** The RSI the divergences' RSI side is drawn on (the first RSI on closes over the engine's period), as the app does. */
  divergenceHost: boolean;
};

/**
 * The page's input. `indicatorTheme` is the theme whose colours main computed the indicator lines in (Supertrend's
 * bull/bear, RSI's purple); the page swaps them for the drawn theme's with `rethemeOutput`.
 */
export type DrawPayload = {
  bars: Bar[]; live: boolean; header: string; indicators: DrawIndicator[]; hits: PatternHit[]; theme: ThemeId | null;
  indicatorTheme: ThemeId;
};

/** What the page reports back once it has drawn, or why it could not. */
export type DrawResult = { ok: true } | { ok: false; message: string };

/**
 * `out` with every line colour that is one of theme `from`'s chart colours swapped for the same colour of `to`; the
 * indicators' own palette colours stay as they are.
 */
export function rethemeOutput(out: IndicatorOutput, from: ChartColors, to: ChartColors): IndicatorOutput {
  const swap = new Map<string, string>();
  for (const k of Object.keys(from) as (keyof ChartColors)[]) {
    const a = from[k], b = to[k];
    // The moving-average ramp is Clear lines', which the rendered images do not use.
    if (typeof a === 'string' && typeof b === 'string' && a !== b && !swap.has(a)) swap.set(a, b);
  }
  if (swap.size === 0) return out;
  const c = (x: string): string => swap.get(x) ?? x;
  return { ...out, lines: out.lines.map(l => ({ ...l, color: c(l.color), ...(l.colors && { colors: l.colors.map(c) }) })) };
}
