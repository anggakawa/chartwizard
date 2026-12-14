// The MCP chart image page: draws one chart at 1280×720 with the app's own chart code (theme, candles, volume, indicator
// series, OverlayPrimitive, LevelsPrimitive), as ChartView lays it out, then tells main it is drawn so main can capture it.
// No React, no window.idx: main sends a DrawPayload over `window.renderBridge` (src/preload/render.ts).
import {
  CandlestickSeries, HistogramSeries, LineSeries, LineStyle, createChart, createSeriesMarkers, type IChartApi, type ISeriesApi,
} from 'lightweight-charts';
import { rethemeOutput, type DrawIndicator, type DrawPayload, type DrawResult } from './payload';
import { toIndicatorPoints, type IndicatorOutput, type LineDash, type ValueFormat } from '../chart/indicators';
import { LevelsPrimitive } from '../chart/LevelsPrimitive';
import { OutlinePrimitive } from '../chart/OutlinePrimitive';
import { OverlayPrimitive } from '../chart/OverlayPrimitive';
import { buildOverlays } from '../chart/overlays';
import { toCandles, toVolume } from '../chart/series-data';
import {
  COLORS, candleColors, chartOptions, currentOutline, currentTheme, loadSavedTheme, setTheme, themeById,
} from '../chart/theme';
import { fmtAxisPrice, fmtRp, fmtVolume, priceMinMove, ymdToIso } from '../format';

declare global {
  interface Window {
    /** Exposed by `src/preload/render.ts`. */
    renderBridge: { onDraw(cb: (p: DrawPayload) => void): void; done(r: DrawResult): void };
  }
}

const WIDTH = 1280, CHART_HEIGHT = 692;               // 720 less the 28 px header
/** Frames to wait for the overlay to report every price-pane zone and segment drawn before giving up. */
const MAX_FRAMES = 300;
/** The fixed panes: price and volume. Each `pane` indicator gets one after them. */
const FIXED_PANES = 2;
const FORMATTERS: Record<ValueFormat, (v: number) => string> = { price: fmtAxisPrice, number: v => v.toFixed(2), volume: fmtVolume, rp: fmtRp };
const DASH_STYLE: Record<LineDash, LineStyle> = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };

let chart: IChartApi | null = null;

const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));

/** An indicator's series, in `pane`, as ChartView's `addIndicatorSeries` draws them; its Fibonacci levels are not series. */
function addIndicator(c: IChartApi, ind: DrawIndicator, out: IndicatorOutput, bars: DrawPayload['bars'], pane: number): ISeriesApi<'Line' | 'Histogram'>[] {
  const minMove = ind.placement === 'price' ? priceMinMove(bars.at(-1)?.c ?? NaN) : 0.01;
  const priceFormat = { type: 'custom' as const, formatter: FORMATTERS[ind.format], minMove };
  const common = { priceFormat, priceLineVisible: false, lastValueVisible: ind.placement !== 'volume' };
  const series = out.lines.filter(l => l.kind !== 'level').map(l => {
    const s: ISeriesApi<'Line' | 'Histogram'> = l.kind === 'histogram'
      ? c.addSeries(HistogramSeries, { ...common, color: l.color }, pane)
      : c.addSeries(LineSeries, {
        ...common, color: l.color, lineWidth: l.width ?? 1, lineStyle: DASH_STYLE[l.dash ?? 'solid'], crosshairMarkerVisible: false,
      }, pane);
    s.setData(toIndicatorPoints(bars, l));
    return s;
  });
  for (const price of out.levels ?? []) series[0]?.createPriceLine({ price, color: COLORS.muted, lineStyle: LineStyle.Dashed, axisLabelVisible: false });
  return series;
}

/** A pane's legend at `top`: each label with a swatch of its first line's colour. */
function addLabels(top: number, rows: { text: string; color: string | undefined }[]): void {
  if (rows.length === 0) return;
  const box = document.createElement('div');
  box.className = 'labels';
  box.style.top = `${top + 4}px`;
  for (const r of rows) {
    const el = document.createElement('div');
    el.className = 'label';
    if (r.color) {
      const swatch = document.createElement('i');
      swatch.style.background = r.color;
      el.append(swatch);
    }
    el.append(r.text);
    box.append(el);
  }
  document.getElementById('wrap')!.append(box);
}

async function draw(p: DrawPayload): Promise<void> {
  chart?.remove();
  chart = null;
  for (const el of document.querySelectorAll('.labels')) el.remove();
  if (p.theme === null) loadSavedTheme();
  else setTheme(p.theme, false);
  document.getElementById('header')!.textContent = p.header;

  const options = chartOptions();
  const c = createChart(document.getElementById('chart')!, {
    ...options, width: WIDTH, height: CHART_HEIGHT, handleScroll: false, handleScale: false,
  });
  chart = c;
  const candles = c.addSeries(CandlestickSeries, {
    ...candleColors(), priceFormat: { type: 'custom', formatter: fmtAxisPrice, minMove: priceMinMove(p.bars.at(-1)?.c ?? NaN) },
  }, 0);
  const volume = c.addSeries(HistogramSeries, {
    priceFormat: { type: 'custom', formatter: fmtVolume, minMove: 1 }, priceLineVisible: false, lastValueVisible: false,
  }, 1);
  // ChartView's proportions: 460 / 90 px for price and volume, 120 px per indicator pane, at 670 px.
  c.panes()[0].setStretchFactor(4.6);
  c.panes()[1].setStretchFactor(0.9);
  const outline = new OutlinePrimitive();
  candles.attachPrimitive(outline);
  let drawn = -1;
  const overlay = new OverlayPrimitive('price', n => { drawn = n; });
  candles.attachPrimitive(overlay);
  const levels = new LevelsPrimitive();
  candles.attachPrimitive(levels);

  candles.setData(toCandles(p.bars, p.live));
  volume.setData(toVolume(p.bars, p.live));
  outline.setBars(p.bars, p.live);
  outline.setEnabled(currentOutline() === 'bold');

  // Main computed the lines in `indicatorTheme`'s colours; the theme drawn may be another.
  const from = themeById(p.indicatorTheme).chart, to = themeById(currentTheme()).chart;
  const outs = p.indicators.map(ind => rethemeOutput(ind.output, from, to));
  levels.setModel(outs.filter(o => o.path || o.band || o.lines.some(l => l.kind === 'level')));
  const model = buildOverlays(p.hits, null);
  let rsiHost: ISeriesApi<'Line' | 'Histogram'> | undefined;
  const paneOf: number[] = [];
  for (const [i, ind] of p.indicators.entries()) {
    const pane = ind.placement === 'price' ? 0 : ind.placement === 'volume' ? 1 : Math.max(FIXED_PANES, c.panes().length);
    const series = addIndicator(c, ind, outs[i], p.bars, pane);
    if (ind.placement === 'pane' && series.length > 0) c.panes()[pane]?.setStretchFactor(1.2);
    paneOf.push(series.length > 0 || ind.placement !== 'pane' ? pane : -1);
    if (ind.divergenceHost && series[0]) rsiHost = series[0];
  }
  // The divergences' RSI side, on the RSI they were found on, as ChartView attaches it.
  if (rsiHost) {
    const rsiOverlay = new OverlayPrimitive('rsi');
    rsiHost.attachPrimitive(rsiOverlay);
    rsiOverlay.setModel(model);
  }
  overlay.setModel(model);
  createSeriesMarkers(candles, model.markers.filter(m => p.bars[m.idx] !== undefined).map(m => ({
    time: ymdToIso(p.bars[m.idx].t), position: m.position, shape: m.shape, text: m.text, color: m.color, ...(m.size !== undefined && { size: m.size }),
  })));
  c.timeScale().fitContent();

  const expected = model.zones.length + model.segments.filter(s => s.pane === 'price').length;
  for (let f = 0; drawn !== expected; f++) {
    if (f === MAX_FRAMES) throw new Error(`the overlay drew ${drawn} of ${expected} zones and segments`);
    await frame();
  }

  // Each pane's legend at its top; the panes are laid out by now. A 1 px separator sits between panes.
  const tops: number[] = [];
  c.panes().reduce((top, pane) => { tops.push(top); return top + pane.getHeight() + 1; }, 0);
  const rows = (pane: number) => p.indicators.flatMap((ind, i) => (paneOf[i] === pane ? [{ text: ind.label, color: outs[i].lines[0]?.color }] : []));
  for (let pane = 0; pane < tops.length; pane++) addLabels(tops[pane], rows(pane));
  // Two more frames so the labels and the last series paint before main captures.
  await frame();
  await frame();
}

window.renderBridge.onDraw(p => {
  draw(p).then(
    () => window.renderBridge.done({ ok: true }),
    (e: unknown) => window.renderBridge.done({ ok: false, message: e instanceof Error ? e.message : String(e) }),
  );
});
