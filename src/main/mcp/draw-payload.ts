// Builds what the hidden render page is sent to draw a chart image: the window's bars, the header line, the indicators
// computed in main, the hits and the theme. Pure: no `electron` import, so it runs under vitest.
import { applyStyles, instanceLabel } from '../../renderer/chart/indicators';
import { currentTheme } from '../../renderer/chart/theme';
import { fmtPrice, ymdToIso } from '../../renderer/format';
import type { DrawPayload } from '../../renderer/render/payload';
import { windowIndicators, type ChartWindow } from './chart-data';
import type { RenderJob } from './service';

const signed = (x: number): string => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}%`;

/**
 * The image's header line: `BBCA · Bank Central Asia · D · 2026-08-01 – 2026-10-28 · O 9,800 H 9,900 L 9,750 C 9,875
 * +1.28%`, the change against the close before the last bar (left out when there is none), and ` · LIVE` while the last
 * bar is live.
 */
export function chartHeader(w: ChartWindow): string {
  const { payload } = w;
  const first = w.bars[0], last = w.bars.at(-1);
  const parts = [payload.code, payload.name, payload.tf];
  if (first && last) {
    const prev = payload.bars[w.from + w.bars.length - 2];
    const change = prev && prev.c !== 0 ? ` ${signed(((last.c - prev.c) / prev.c) * 100)}` : '';
    parts.push(`${ymdToIso(first.t)} – ${ymdToIso(last.t)}`);
    parts.push(`O ${fmtPrice(last.o)} H ${fmtPrice(last.h)} L ${fmtPrice(last.l)} C ${fmtPrice(last.c)}${change}`);
  }
  if (payload.live) parts.push('LIVE');
  return parts.join(' · ');
}

/**
 * The render job as the page takes it: indicator outputs computed on the whole history and cut to the window (Ruling R4),
 * without the lines that ship hidden (the rarer Fibonacci levels), as the app draws a newly added indicator. The lines
 * carry the colours of main's theme, named in `indicatorTheme`.
 */
export function toDrawPayload(job: RenderJob): DrawPayload {
  const w = job.window;
  const rsiPeriod = w.payload.rsiPeriod;
  const host = job.indicators.findIndex(i => i.def.id === 'rsi' && i.params.length === rsiPeriod && i.params.source === 'close');
  return {
    bars: w.bars,
    live: w.payload.live !== null,
    header: chartHeader(w),
    indicators: windowIndicators(w, job.indicators).map(({ ind, output }, i) => ({
      label: instanceLabel(ind.def, ind.params), placement: ind.def.placement, format: ind.def.format, output: applyStyles(output, {}),
      divergenceHost: i === host,
    })),
    hits: job.hits.map(x => x.hit),
    theme: job.theme,
    indicatorTheme: currentTheme(),
  };
}
