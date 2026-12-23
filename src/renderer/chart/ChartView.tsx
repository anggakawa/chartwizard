// The chart itself: candles and volume panes, candle markers, the unusual-volume dots, the pattern overlay, the user's
// indicators (RSI among them) and drawings, and the OHLC legend.
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import {
  AreaSeries, BaselineSeries, CandlestickSeries, HistogramSeries, LineSeries, LineStyle, PriceScaleMode, createChart, createSeriesMarkers,
} from 'lightweight-charts';
import type { IChartApi, IPriceLine, ISeriesApi, ISeriesMarkersPluginApi, SeriesMarker, Time } from 'lightweight-charts';
import type { Bar, PatternHit } from '../../engine/index';
import { unrealizedPnl } from '../../shared/trading/math';
import { chartTime } from '../../shared/bar-time';
import { isIntradayTf } from '../../shared/intraday';
import type { ChartPayload, ChartTf } from '../../shared/ipc';
import type { OrderSide, PaperOrder, PaperPosition, PaperTrade, PendingOrderType, SizeUnit } from '../../shared/paper';
import { api } from '../api';
import { fmtAxisPrice, fmtRp, fmtVolume, priceMinMove } from '../format';
import { ResetIcon } from '../icons';
import { PaperOverlay } from '../paper/PaperOverlay';
import { buildTradeMarkers } from '../paper/trade-markers';
import { resolveReplayBarIndex } from '../paper/replay';
import { ChartLegend, type Computed } from './ChartLegend';
import { applyClearLines, maKey, maTags, spotlightStyle, type MaTag } from './clear-lines';
import { alignCompareValues, toComparePoints, type AlignedCompare, type CompareBarSeries } from './compare';
import { createHoverStore } from './hover-store';
import { axisTagText, MaTagsPrimitive } from './MaTagsPrimitive';
import { PaperTradePrimitive, type PaperLineItem, type PaperZone } from './PaperTradePrimitive';
import { createSpotlightStore } from './spotlight-store';
import {
  addonIndicatorCacheKey, addonIndicatorsVersion, applyStyles, divergenceRsiUid, hasCachedAddonIndicator, indicatorDef,
  indicatorPoint, parseAddonIndicatorId, setCachedAddonIndicator, subscribeAddonIndicators, toIndicatorPoints,
  type IndicatorDef, type IndicatorInstance, type IndicatorLine, type IndicatorOutput,
  type LineDash, type LineWidth, type ValueFormat,
} from './indicators';
import type { Drawing, ToolId } from './drawings';
import {
  crosshairDate, syncedIndex, timeWindowToLogical, visibleTimeWindow, type CrosshairBus, type RangeBus, type TimeWindow,
} from './crosshair-sync';
import { DrawingsPrimitive } from './DrawingsPrimitive';
import { HighlightPrimitive } from './HighlightPrimitive';
import { LevelsPrimitive } from './LevelsPrimitive';
import { indicatorLayerId } from './layers';
import { FlowPrimitive } from './FlowPrimitive';
import { flowBarTooltip, markTooltip } from './orderflow-indicators';
import { OverlayPrimitive } from './OverlayPrimitive';
import { planIndicatorUpdate, seriesSignature, tailFrom } from './indicator-series';
import { indicatorInputs, sameInputs, type IndicatorInputs } from './indicator-inputs';
import { pannedRange, pansPrice } from './price-pan';
import { paneAtY, scaledRange } from './price-wheel';
import { paneMoves } from './reorder';
import { focusRange, hitKey, isFaded, type OverlayModel } from './overlays';
import {
  barToCandle, barToVolume, toCandles, toHeikinAshiCandles, toHollowCandles, toPricePoints, toVolume, type ChartType,
} from './series-data';
import { useDrawingTools } from './useDrawingTools';
import { signalMarkers, unusualVolume, type VolumeSignal } from './volume-signals';
import { chartKey, consumesResetSeq, defaultRange, isResetShortcut, resetsRange, type ShownBars } from './state';
import { COLORS, candleColors, chartColorOptions, chartOptions } from './theme';
import { OutlinePrimitive } from './OutlinePrimitive';
import { useCandleOutline, useClearLines, useThemeId } from './useTheme';

type Props = {
  payload: ChartPayload | null; model: OverlayModel; selected: PatternHit | null; indicators: IndicatorInstance[];
  onToggleIndicator(uid: string): void; onRemoveIndicator(uid: string): void; onEditIndicator(uid: string): void;
  onMoveIndicator(uid: string, to: number): void;
  /** This ticker's drawings, the tool picked in the drawing toolbar (null: the cursor), magnet and hide. */
  drawings: Drawing[]; onDrawingsChange(list: Drawing[]): void; tool: ToolId | null; onToolDone(): void; magnet: boolean; drawingsHidden: boolean;
  /** Whether the unusual-volume dots are drawn over the volume bars. */
  volumeSignals: boolean;
  /** Which pane this is, whether it is the active one (the only one that takes keyboard shortcuts and the drawing tool), and whether it is drawn small. */
  pane: number; active: boolean; compact: boolean;
  /** Shares the crosshair date with the other panes. */
  sync: CrosshairBus;
  /** Whether crosshair sync is enabled for multi-chart layouts (defaults to true). */
  syncCrosshair?: boolean;
  /** Shares the visible date window across panes when `syncRange` is enabled. */
  rangeSync?: RangeBus;
  syncRange?: boolean;
  /** Top-to-bottom Photoshop-style background layer order (`paper:zones`, `ind:<uid>`). */
  layerOrder?: readonly string[];
  /** Visual price series style: Candles, Hollow, Heikin Ashi, Line, Area, or Baseline. */
  chartType?: ChartType;
  /** The hit whose focus-mode dot is under the mouse (null when none), and a click on one. */
  onHoverHit(key: string | null): void; onSelectHit(key: string): void;
  /** The hit being previewed (its dot or its sidebar row hovered): drawn at full strength while another is selected. */
  hoverKey: string | null;
  /** Optional Paper Trading overlays & quick-order controls for this pane. */
  paperEnabled?: boolean;
  paperPosition?: PaperPosition | null;
  paperOrders?: readonly PaperOrder[];
  paperTrades?: readonly PaperTrade[];
  showTradeMarkers?: boolean;
  paperAmount?: string;
  paperUnit?: SizeUnit;
  /** Blind Drill mode: mask the ticker code, name and dates in the active pane header. */
  hideSymbol?: boolean;
  /** History click-to-focus: trade window to bring into view (incremented sequence re-triggers even for same trade). */
  focusTrade?: PaperTrade | null;
  focusTradeSeq?: number;
  quickOrder?: ReactNode;
  onPaperUpdateBrackets?(sl: number | null, tp: number | null): void;
  onPaperClosePosition?(): void;
  onPaperModifyOrder?(id: string, price: number): void;
  onPaperCancelOrder?(id: string): void;
  onPaperQuickPending?(side: OrderSide, orderType: PendingOrderType, qty: number, price: number): void;
  /** Optional overlaid comparison symbols drawn on the price pane (% scale). */
  comparisons?: readonly CompareBarSeries[];
  onRemoveCompare?(code: string): void;
  /** The `chartKey` this pane is requesting, and a counter bumped on every explicit symbol open so even re-clicking the same code recenters. */
  expectedKey?: string;
  resetSeq?: number;
  /** True while this pane is waiting for the user to click a candle to start Bar Replay. */
  replayPicking?: boolean;
  onPickReplayBar?(logical: number): void;
};
/** One indicator's series on the chart, what they look like (`seriesSignature`), its dashed level lines, and last applied data for dirty-checking. */
type SeriesEntry = {
  series: ISeriesApi<'Line' | 'Histogram'>[]; signature: string; levels: string; priceLines: IPriceLine[];
  lastBars: readonly Bar[] | null; lastOut: IndicatorOutput | null;
  lastParams: IndicatorInstance['params']; lastStyles: IndicatorInstance['styles']; lastThemeId: string;
};
type Handles = {
  chart: IChartApi; candles: ISeriesApi<'Candlestick'>; volume: ISeriesApi<'Histogram'>;
  markers: ISeriesMarkersPluginApi<Time>; volumeMarkers: ISeriesMarkersPluginApi<Time>; priceOverlay: OverlayPrimitive; rsiOverlay: OverlayPrimitive;
  drawings: DrawingsPrimitive; levels: LevelsPrimitive; flow: FlowPrimitive; outline: OutlinePrimitive;
  highlight: HighlightPrimitive; maTags: MaTagsPrimitive; paper: PaperTradePrimitive;
};
/** A Clear-lines moving average's series as styled before the spotlight: what the spotlight fades or thickens. */
type MaSeries = { key: string; color: string; width: LineWidth };

const FORMATTERS: Record<ValueFormat, (v: number) => string> = { price: fmtAxisPrice, number: v => v.toFixed(2), volume: fmtVolume, rp: fmtRp };

/** The hover tooltip of a moving average: a swatch in its colour, its name (`MA 20`, `EMA 200`) and its value at that bar. */
function maTooltip(tag: MaTag, value: number | undefined): HTMLElement {
  const row = document.createElement('div');
  row.className = 'ma-tip';
  const swatch = document.createElement('span');
  swatch.className = 'ma-tip-swatch';
  swatch.style.background = tag.color;
  const name = document.createElement('b');
  name.textContent = axisTagText(tag.text);
  row.append(swatch, name);
  if (value !== undefined && Number.isFinite(value)) {
    row.append(Object.assign(document.createElement('span'), { className: 'ma-tip-value', textContent: fmtAxisPrice(value) }));
  }
  return row;
}
/** The fixed pane: price (with volume overlaid in the bottom 15%). Sub-pane indicators (RSI, Stoch, etc.) start at index 1. */
const FIXED_PANES = 1;
/** Main pane vs sub-pane stretch factors: ~72% price / ~28% combined with 2 sub-panes (RSI + Stoch). */
const MAIN_PANE_STRETCH = 7.2;
const SUB_PANE_STRETCH = 1.4;
const COLLAPSED_PANE_STRETCH = 0.28;
const NO_PANE_TOPS: ReadonlyMap<string, number> = new Map();
/** Whether two measurements of the panes' tops are the same, so an unchanged one does not re-render the legend. */
const sameTops = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
const DASH_STYLE: Record<LineDash, LineStyle> = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };
const NO_BARS: readonly Bar[] = [];
const NO_SIGNALS: readonly VolumeSignal[] = [];

export const ChartView = memo(function ChartView(props: Props) {
  const { payload, model, selected, indicators, onToggleIndicator, onRemoveIndicator, onEditIndicator, onMoveIndicator } = props;
  const elRef = useRef<HTMLDivElement>(null);
  /** The tooltip of the large trade under the mouse. */
  const tipRef = useRef<HTMLDivElement>(null);
  const handles = useRef<Handles | null>(null);
  const paperPrimRef = useRef<PaperTradePrimitive | null>(null);
  /** The chart whose bars are set, and the selected hit last shown: what decides whether the view moves. */
  const shown = useRef<ShownBars | null>(null);
  /** Last applied bar series snapshot for O(1) incremental updates during Bar Replay stepping. */
  const lastData = useRef<{ key: string; bars: number; lastT: number; live: boolean; themeId: string; chartType: ChartType } | null>(null);
  /** Alternative price series (Line / Area / Baseline) mounted when chartType is line-like; candles stays attached for primitives. */
  const altSeries = useRef<{ type: 'line' | 'area' | 'baseline'; series: ISeriesApi<'Line' | 'Area' | 'Baseline'> } | null>(null);
  /** Per-indicator compute cache so editing one indicator never recomputes untouched indicators. */
  const indCache = useRef(new Map<string, {
    inputs: IndicatorInputs; id: string; params: IndicatorInstance['params']; styles: IndicatorInstance['styles'];
    themeId: string; out: IndicatorOutput;
  }>());
  const zoomedKey = useRef<string | null>(null);
  const consumedResetSeq = useRef(props.resetSeq ?? 0);
  /** Pending viewport reset to re-apply after layout, ResizeObserver, and indicator updates settle; cleared on user input. */
  const pendingReset = useRef<{ range: { from: number; to: number }; appliedWidth: number; normalizePrice: boolean } | null>(null);
  const pendingResetRaf = useRef(0);
  /** The bar under the crosshair, or null when the mouse is off the bars: the legend then shows the last bar. */
  const hover = useRef(createHoverStore()).current;
  /** Each indicator's series by uid; an edit updates only its own (see `planIndicatorUpdate`). */
  const indicatorSeries = useRef(new Map<string, SeriesEntry>());
  /** Overlaid comparison line series by ticker code. */
  const compareSeries = useRef(new Map<string, ISeriesApi<'Line'>>());
  /** The series the divergences' RSI side is attached to, or null. */
  const rsiHost = useRef<ISeriesApi<'Line' | 'Histogram'> | null>(null);
  /** Clear lines' spotlit moving average, its series and their tags: set by the indicator effect, read by the spotlight. */
  const spotlight = useRef(createSpotlightStore()).current;
  const maSeries = useRef(new Map<ISeriesApi<'Line' | 'Histogram'>, MaSeries>());
  const tagsRef = useRef<readonly MaTag[]>([]);
  // The crosshair handler and the keydown listener are attached once, so they read the latest values from these refs.
  // The bars and timeframe are the ones set on the chart, written by the effect that sets them.
  const barsRef = useRef<readonly Bar[]>(NO_BARS);
  const tfRef = useRef<ChartTf>('D');
  /** Whether the chart holds minute bars (timestamps) rather than day strings. */
  const shownIntraday = useRef(false);
  const paneRef = useRef(props.pane);
  const activeRef = useRef(props.active);
  const syncRef = useRef(props.sync);
  const syncCrosshairRef = useRef(props.syncCrosshair !== false);
  const rangeSyncRef = useRef(props.rangeSync ?? null);
  const syncRangeRef = useRef(!!props.syncRange);
  const applyingRangeRef = useRef(false);
  const onEditRef = useRef(onEditIndicator);
  const toolRef = useRef(props.tool);
  const hitRefs = useRef({ hover: props.onHoverHit, select: props.onSelectHit, last: null as string | null });
  hitRefs.current.hover = props.onHoverHit;
  hitRefs.current.select = props.onSelectHit;
  onEditRef.current = onEditIndicator;
  toolRef.current = props.tool;
  paneRef.current = props.pane;
  activeRef.current = props.active;
  syncRef.current = props.sync;
  syncCrosshairRef.current = props.syncCrosshair !== false;
  rangeSyncRef.current = props.rangeSync ?? null;
  syncRangeRef.current = !!props.syncRange;

  // How many times this component has rendered, on the chart element: the smoke test checks that placing or dragging a
  // drawing does not re-render it on every mouse move.
  const renders = useRef(0);
  useEffect(() => {
    renders.current += 1;
    if (elRef.current) elRef.current.dataset.renders = String(renders.current);
  });

  const resetPriceScales = (h: Handles) => {
    for (const s of [
      h.candles, h.volume,
      ...(altSeries.current ? [altSeries.current.series] : []),
      ...[...indicatorSeries.current.values()].flatMap(e => e.series),
      ...compareSeries.current.values(),
    ]) {
      s.priceScale().applyOptions({ autoScale: true });
    }
    const panes = h.chart.panes();
    for (let i = 0; i < panes.length; i++) {
      try { h.chart.priceScale('right', i).applyOptions({ autoScale: true }); } catch { /* pane without right scale */ }
    }
    try { h.chart.priceScale('volume', 0).applyOptions({ autoScale: true }); } catch { /* volume scale absent */ }
    if (elRef.current) delete elRef.current.dataset.priceRange;
  };
  const cancelPendingReset = () => {
    pendingReset.current = null;
    if (pendingResetRaf.current !== 0) {
      cancelAnimationFrame(pendingResetRaf.current);
      pendingResetRaf.current = 0;
    }
  };
  const applyViewport = (range: { from: number; to: number }, normalizePrice: boolean) => {
    const h = handles.current, el = elRef.current;
    if (!h || !el) return;
    if (normalizePrice) resetPriceScales(h);
    h.chart.timeScale().setVisibleLogicalRange(range);
    const appliedWidth = el.clientWidth > 0 && el.clientHeight > 0 ? h.chart.timeScale().width() : 0;
    pendingReset.current = { range, appliedWidth, normalizePrice };
    if (pendingResetRaf.current !== 0) cancelAnimationFrame(pendingResetRaf.current);
    // Re-apply once layout, ResizeObserver (e.g. unhiding the Chart tab), and indicator effects finish settling.
    pendingResetRaf.current = requestAnimationFrame(() => {
      pendingResetRaf.current = 0;
      const cur = pendingReset.current;
      const hh = handles.current, elem = elRef.current;
      if (!cur || !hh || !elem) return;
      if (elem.clientWidth <= 0 || elem.clientHeight <= 0) return;   // still hidden: ResizeObserver will flush when shown
      if (cur.normalizePrice) resetPriceScales(hh);
      hh.chart.timeScale().setVisibleLogicalRange(cur.range);
      const settledW = hh.chart.timeScale().width();
      if (settledW > 0) pendingReset.current = null;
      else cur.appliedWidth = settledW;
    });
  };

  /** The Clear-lines moving average a chart event's `hoveredSeries` is, if any. */
  const maSeriesUnder = (s: unknown): MaSeries | undefined => maSeries.current.get(s as ISeriesApi<'Line' | 'Histogram'>);
  /** Restyles the moving averages and their tags for the spotlit line, showing the spotlit line's price badge on the right axis. */
  const applySpotlight = () => {
    const spot = spotlight.spot();
    const pinned = spotlight.get().pinned;
    for (const [s, m] of maSeries.current) {
      s.applyOptions({
        ...spotlightStyle(m.color, m.width, m.key, spot),
        lastValueVisible: m.key === spot,
        priceLineVisible: m.key === pinned,
      });
    }
    handles.current?.maTags.setModel(tagsRef.current, spot);
  };
  useEffect(() => spotlight.subscribe(applySpotlight), []);
  // Esc lets go of a pinned line, in every pane.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') spotlight.clearPin(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Mount once per effect run; StrictMode runs it twice, so the cleanup removes the whole chart.
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const chart = createChart(el, { ...chartOptions(), autoSize: true });
    const candles = chart.addSeries(CandlestickSeries, {
      ...candleColors(),
      priceFormat: candlePriceFormat(NO_BARS),
    }, 0);
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: 'volume',
      priceFormat: { type: 'custom', formatter: fmtVolume, minMove: 1 },
      priceLineVisible: false,
      lastValueVisible: false,
    }, 0);
    // Volume occupies at most the bottom 15% of the main price pane and never overlaps candlesticks (candles stop at 83%).
    chart.priceScale('volume', 0).applyOptions({
      visible: false,
      scaleMargins: { top: 0.85, bottom: 0 },
    });
    // Allocate ~70–75% height to the main price pane and ~25–30% combined to RSI/Stoch sub-panes.
    chart.panes()[0].setStretchFactor(MAIN_PANE_STRETCH);
    // The picked pattern's fading column, under everything else.
    const highlight = new HighlightPrimitive(
      active => { el.dataset.highlight = active ? 'on' : 'off'; },
      centre => { const v = String(Math.round(centre)); if (el.dataset.highlightX !== v) el.dataset.highlightX = v; },
    );
    candles.attachPrimitive(highlight);
    // How many bars the view spans, for the smoke test: written only when it changes. Also publishes time-range sync when enabled.
    chart.timeScale().subscribeVisibleLogicalRangeChange(r => {
      const v = r ? String(Math.round(r.to - r.from)) : '';
      if (el.dataset.visibleBars !== v) el.dataset.visibleBars = v;
      if (r && syncRangeRef.current && !applyingRangeRef.current && rangeSyncRef.current) {
        const win = visibleTimeWindow(barsRef.current, r);
        if (win) rangeSyncRef.current.publish(paneRef.current, win);
      }
    });
    // The bold outline's second ring, attached first so the patterns and drawings paint over it.
    const outline = new OutlinePrimitive();
    candles.attachPrimitive(outline);
    const markers = createSeriesMarkers(candles, []);
    const volumeMarkers = createSeriesMarkers(volume, []);
    const priceOverlay = new OverlayPrimitive('price', drawn => {
      const v = String(drawn);
      if (el.dataset.overlaysDrawn !== v) el.dataset.overlaysDrawn = v;   // draw runs every frame; write only on change
    });
    candles.attachPrimitive(priceOverlay);
    // The divergences' RSI side: attached to the RSI indicator they match, if there is one (see `divergenceRsiUid`).
    const rsiOverlay = new OverlayPrimitive('rsi');
    // The Fibonacci indicators' levels, under the user's drawings.
    const levels = new LevelsPrimitive();
    candles.attachPrimitive(levels);
    // Order flow: the per-price bars, the zones and the large trades, under the user's drawings too.
    const flow = new FlowPrimitive();
    candles.attachPrimitive(flow);
    // Clear lines' period tags, over the patterns and under the user's drawings.
    const maTagsPrimitive = new MaTagsPrimitive();
    candles.attachPrimitive(maTagsPrimitive);
    // Attached after the pattern overlay, so the user's drawings paint over the detected patterns.
    const drawings = new DrawingsPrimitive();
    candles.attachPrimitive(drawings);
    // Paper-trading horizontal lines, risk/reward zones, and Bar Replay cut-line cursor.
    const paper = new PaperTradePrimitive();
    candles.attachPrimitive(paper);
    paperPrimRef.current = paper;
    let hoverRaf = 0;
    let pendingHover: number | null = null;
    let lastMark: ReturnType<typeof flow.markAt> = null;
    let lastBarKey: string | null = null;
    let lastMaKey: string | null = null;
    chart.subscribeCrosshairMove(p => {
      const idx = p.time !== undefined && p.logical !== undefined ? Math.round(p.logical) : null;
      pendingHover = idx;
      if (hoverRaf === 0) {
        hoverRaf = requestAnimationFrame(() => {
          hoverRaf = 0;
          hover.set(pendingHover);
        });
      }
      // Only a real mouse or touch move is shared; a crosshair set from another pane has no source event, so it is not echoed back.
      if (p.sourceEvent && syncCrosshairRef.current) syncRef.current.publish(paneRef.current, crosshairDate(barsRef.current, idx));
      // A large trade or order-flow level bar under the mouse says what it was.
      const inPricePane = p.point !== undefined && p.paneIndex === 0;
      const mark = inPricePane && p.point ? flow.markAt(p.point.x, p.point.y) : null;
      const flowBar = inPricePane && p.point && mark === null ? flow.barAt(p.point.x, p.point.y) : null;
      flow.setHoverBar(flowBar);
      // A moving average under the mouse says which one it is (`MA 20`) and its value at that bar, next to the cursor.
      const ma = inPricePane && mark === null && flowBar === null ? maSeriesUnder(p.hoveredSeries) : undefined;
      const maTag = ma ? tagsRef.current.find(t => t.key === ma.key) : undefined;
      const maData = maTag && p.hoveredSeries ? p.seriesData.get(p.hoveredSeries) : undefined;
      const maValue = maData && 'value' in maData && typeof maData.value === 'number' ? maData.value : undefined;
      const tip = tipRef.current;
      if (tip) {
        const show = p.point !== undefined && (mark !== null || flowBar !== null || maTag !== undefined);
        tip.hidden = !show;
        if (show && p.point) {
          if (mark !== null) {
            if (mark !== lastMark) {
              lastMark = mark;
              lastBarKey = null;
              lastMaKey = null;
              tip.replaceChildren(...markTooltip(mark).map(text => Object.assign(document.createElement('div'), { textContent: text })));
            }
          } else if (flowBar !== null) {
            const key = `${flowBar.low}:${flowBar.high}:${flowBar.buy}:${flowBar.sell}:${flowBar.ticks}`;
            if (key !== lastBarKey) {
              lastBarKey = key;
              lastMark = null;
              lastMaKey = null;
              tip.replaceChildren(...flowBarTooltip(flowBar).map(text => Object.assign(document.createElement('div'), { textContent: text })));
            }
          } else if (maTag !== undefined) {
            const key = `${maTag.key}:${maTag.color}:${maTag.text}:${maValue ?? ''}`;
            if (key !== lastMaKey) {
              lastMaKey = key;
              lastMark = null;
              lastBarKey = null;
              tip.replaceChildren(maTooltip(maTag, maValue));
            }
          }
          const paneW = chart.timeScale().width() || el.clientWidth;
          const paneH = chart.panes()[0]?.getHeight() || el.clientHeight;
          const tipW = tip.offsetWidth, tipH = tip.offsetHeight;
          const left = p.point.x + 14 + tipW <= paneW - 8 ? p.point.x + 14 : Math.max(8, p.point.x - tipW - 14);
          const top = p.point.y + 14 + tipH <= paneH - 8 ? p.point.y + 14 : Math.max(8, p.point.y - tipH - 14);
          tip.style.left = `${left}px`;
          tip.style.top = `${top}px`;
        } else {
          lastMark = null;
          lastBarKey = null;
          lastMaKey = null;
        }
      }
      const hit = hitUnder(p.hoveredObjectId);
      if (hit !== hitRefs.current.last) {
        hitRefs.current.last = hit;
        hitRefs.current.hover(hit);
      }
      // The moving average under the mouse is spotlit; a crosshair set from another pane leaves this pane's as it is.
      if (p.sourceEvent || p.point === undefined) spotlight.setHover(maSeriesUnder(p.hoveredSeries)?.key ?? null);
    });
    chart.subscribeClick(p => {
      if (toolRef.current !== null) return;
      const hit = hitUnder(p.hoveredObjectId);
      if (hit !== null) hitRefs.current.select(hit);
      else {
        const ma = maSeriesUnder(p.hoveredSeries);
        if (ma) spotlight.togglePin(ma.key);
      }
    });
    // A double-click on an indicator's line opens its settings; so does one anywhere in a pane only that indicator draws in.
    chart.subscribeDblClick(p => {
      if (toolRef.current !== null) return;
      const entries = [...indicatorSeries.current];
      const hit = p.hoveredSeries && entries.find(([, e]) => e.series.includes(p.hoveredSeries as ISeriesApi<'Line' | 'Histogram'>));
      const inPane = p.paneIndex !== undefined && p.paneIndex >= FIXED_PANES
        ? entries.filter(([, e]) => e.series[0]?.getPane().paneIndex() === p.paneIndex) : [];
      const uid = hit ? hit[0] : inPane.length === 1 ? inPane[0][0] : null;
      if (uid !== null) onEditRef.current(uid);
    });
    const onLeave = () => { if (syncCrosshairRef.current) syncRef.current.publish(paneRef.current, null); };
    el.addEventListener('mouseleave', onLeave);
    // Any manual pan, drag or zoom cancels a deferred viewport reset so we never fight the user.
    const onUserInteract = () => { cancelPendingReset(); };
    el.addEventListener('pointerdown', onUserInteract, { capture: true });
    el.addEventListener('wheel', onUserInteract, { capture: true, passive: true });
    // The wheel over the price axis scales that pane's prices, as on TradingView; anywhere else lightweight-charts zooms time.
    // Captured before lightweight-charts sees it, so it can stop it zooming time as well.
    const onWheel = (e: WheelEvent) => {
      const box = el.getBoundingClientRect();
      const x = e.clientX - box.left, y = e.clientY - box.top;
      if (e.deltaY === 0 || x < el.clientWidth - candles.priceScale().width()) return;
      const heights = chart.panes().map(p => p.getHeight());
      const i = paneAtY(heights, y);
      const series = i === null ? undefined : chart.panes()[i].getSeries()[0];
      const range = series?.priceScale().getVisibleRange();
      if (i === null || !series || !range) return;
      const anchor = series.coordinateToPrice(y - heights.slice(0, i).reduce((top, hh) => top + hh + 1, 0));
      if (anchor === null) return;
      e.preventDefault();
      e.stopPropagation();
      const next = scaledRange(range, anchor, e.deltaY);
      series.priceScale().setVisibleRange(next);
      el.dataset.priceRange = `${next.from.toFixed(4)}:${next.to.toFixed(4)}`;
    };
    el.addEventListener('wheel', onWheel, { capture: true, passive: false });
    // While the prices are fitted to the view, lightweight-charts scrolls a drag sideways only. A drag that goes up or down
    // releases the fit and pans the main pane's prices until the button is up; from then on lightweight-charts pans them.
    // Bubbling, so a press a drawing or a placing tool took does not get here. Only a pane's canvas counts: the pane
    // separators are plain elements.
    let press: { x: number; y: number } | null = null;
    let pan: { y: number; range: { from: number; to: number }; perPx: number } | null = null;
    const onPanDown = (e: MouseEvent) => {
      press = pan = null;
      if (e.button !== 0 || !(e.target instanceof HTMLCanvasElement) || !candles.priceScale().options().autoScale) return;
      const box = el.getBoundingClientRect();
      const x = e.clientX - box.left, y = e.clientY - box.top;
      if (x > chart.timeScale().width() || y > chart.panes()[0].getHeight()) return;
      press = { x: e.clientX, y: e.clientY };
    };
    const onPanMove = (e: MouseEvent) => {
      if (press === null) return;
      if ((e.buttons & 1) === 0) { press = pan = null; return; }
      const scale = candles.priceScale();
      if (pan === null) {
        if (!pansPrice(e.clientX - press.x, e.clientY - press.y)) return;
        const range = scale.getVisibleRange();
        if (!range) return;
        const { top, bottom } = scale.options().scaleMargins;
        const height = chart.panes()[0].getHeight() * (1 - top - bottom);
        if (!(height > 0)) return;
        pan = { y: e.clientY, range, perPx: (range.to - range.from) / height };
      } else if (scale.options().autoScale) {      // the view was reset mid-drag: the range held is another chart's
        press = pan = null;
        return;
      }
      const next = pannedRange(pan.range, e.clientY - pan.y, pan.perPx);
      scale.setVisibleRange(next);
      el.dataset.priceRange = `${next.from.toFixed(4)}:${next.to.toFixed(4)}`;
    };
    const onPanUp = () => { press = pan = null; };
    el.addEventListener('mousedown', onPanDown);
    window.addEventListener('mousemove', onPanMove);
    window.addEventListener('mouseup', onPanUp);
    handles.current = {
      chart, candles, volume, markers, volumeMarkers, priceOverlay, rsiOverlay, drawings, levels, flow, outline, highlight, maTags: maTagsPrimitive, paper,
    };
    return () => {
      if (hoverRaf !== 0) cancelAnimationFrame(hoverRaf);
      cancelPendingReset();
      el.removeEventListener('mouseleave', onLeave);
      el.removeEventListener('pointerdown', onUserInteract, { capture: true });
      el.removeEventListener('wheel', onUserInteract, { capture: true });
      el.removeEventListener('wheel', onWheel, { capture: true });
      el.removeEventListener('mousedown', onPanDown);
      window.removeEventListener('mousemove', onPanMove);
      window.removeEventListener('mouseup', onPanUp);
      handles.current = null;
      paperPrimRef.current = null;
      shown.current = null;    // a new chart shows nothing yet, so its first data sets the range again
      lastData.current = null;
      altSeries.current = null;
      indCache.current.clear();
      shownIntraday.current = false;
      zoomedKey.current = null;
      indicatorSeries.current.clear();
      compareSeries.current.clear();
      maSeries.current.clear();
      rsiHost.current = null;
      chart.remove();
    };
  }, []);

  // Where each indicator pane starts, for its legend row: measured after the panes change (an indicator added, removed or
  // moved) and whenever a pane is resized (the window, or a pane separator dragged), at most once a frame.
  const [paneTops, setPaneTops] = useState<ReadonlyMap<string, number>>(NO_PANE_TOPS);
  const [collapsedPanes, setCollapsedPanes] = useState<ReadonlySet<string>>(() => new Set());
  const collapsedRef = useRef(collapsedPanes);
  collapsedRef.current = collapsedPanes;
  const toggleCollapsePane = useCallback((uid: string) => {
    setCollapsedPanes(prev => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  }, []);
  const measurePanes = useRef<() => void>(() => {});
  useEffect(() => {
    const el = elRef.current, h = handles.current;
    if (!el || !h) return;
    let raf = 0;
    const observed = new Set<Element>();
    const ro = new ResizeObserver(() => schedule());
    const measure = () => {
      raf = 0;
      // Watch exactly the chart and its panes' elements: observing an element anew reports it once, so only new ones are added.
      const now = new Set<Element>([el, ...h.chart.panes().flatMap(p => p.getHTMLElement() ?? [])]);
      for (const e of observed) if (!now.has(e)) { ro.unobserve(e); observed.delete(e); }
      for (const e of now) if (!observed.has(e)) { ro.observe(e); observed.add(e); }
      const top = el.getBoundingClientRect().top;
      const next = new Map<string, number>();
      for (const [uid, e] of indicatorSeries.current) {
        const pane = e.series[0]?.getPane();
        const pel = pane && pane.paneIndex() >= FIXED_PANES ? pane.getHTMLElement() : null;
        if (pel) {
          pel.classList.add('chart-subpane');
          pel.classList.toggle('is-collapsed', collapsedRef.current.has(uid));
          next.set(uid, Math.round(pel.getBoundingClientRect().top - top));
        }
      }
      setPaneTops(prev => (sameTops(prev, next) ? prev : next));
      const cur = pendingReset.current;
      if (cur && el.clientWidth > 0 && el.clientHeight > 0) {
        const w = h.chart.timeScale().width();
        if (w > 0 && w !== cur.appliedWidth) {
          if (cur.normalizePrice) resetPriceScales(h);
          h.chart.timeScale().setVisibleLogicalRange(cur.range);
          pendingReset.current = null;
        }
      }
    };
    const schedule = () => { if (raf === 0) raf = requestAnimationFrame(measure); };
    measurePanes.current = schedule;
    schedule();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      measurePanes.current = () => {};
    };
  }, []);

  // A new theme recolours the chart, the candles and the indicators' level lines; the effects below that copy colours out
  // of COLORS list it too, and the primitives read COLORS as they paint.
  // The candle outline changes only the candles' border and wick colours, and turns the bold ring on or off.
  const themeId = useThemeId();
  const candleOutline = useCandleOutline();
  const chartType: ChartType = props.chartType ?? 'candles';
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    h.chart.applyOptions(chartColorOptions());
    h.candles.applyOptions(candleColors());
    h.outline.setEnabled(candleOutline === 'bold' && (chartType === 'candles' || chartType === 'heikin'));
    for (const e of indicatorSeries.current.values()) for (const pl of e.priceLines) pl.applyOptions({ color: COLORS.muted });
  }, [themeId, candleOutline, chartType]);

  const bars = payload?.bars ?? null;
  useDrawingTools({
    parts: handles, el: elRef, bars: bars ?? NO_BARS, chartKey: payload ? chartKey(payload) : '', drawings: props.drawings,
    onChange: props.onDrawingsChange, tool: props.tool, onToolDone: props.onToolDone, magnet: props.magnet, hidden: props.drawingsHidden,
    active: props.active,
  });
  // Every bar is drawn as stored, including penny-stock one-tick moves the data layer flags as suspect.
  // A reload of the same chart (a new day's bar, new engine thresholds) keeps the range the user scrolled or zoomed to.
  useEffect(() => {
    const h = handles.current, el = elRef.current;
    if (!h || !el) return;
    const list = payload?.bars ?? [];
    const lastIsLive = !!payload?.live;
    // Minute bars show the time on the axis. Their times are WIB wall-clock times as UTC seconds, and lightweight-charts
    // formats in UTC, so the axis reads WIB.
    const intraday = payload !== null && isIntradayTf(payload.tf);
    h.chart.applyOptions({
      timeScale: { timeVisible: intraday, secondsVisible: false, visible: !props.hideSymbol },
      localization: props.hideSymbol ? { timeFormatter: () => '••••-••-••' } : { timeFormatter: undefined },
    });
    // Day strings and minute timestamps cannot share the time scale: a crosshair put here by another pane on the previous
    // chart's bars goes with them. Daily and weekly share one kind, so switching between them keeps it as before.
    if (intraday !== shownIntraday.current) {
      h.chart.clearCrosshairPosition();
      hover.set(null);
      shownIntraday.current = intraday;
    }
    const n = list.length;
    const next = payload ? { key: chartKey(payload), bars: n } : null;
    const prevData = lastData.current;
    const isLineLike = chartType === 'line' || chartType === 'area' || chartType === 'baseline';
    const priceFormat = candlePriceFormat(list);
    // O(1) incremental update when Bar Replay steps forward by 1 bar OR when the live bar updates in place on the same chart.
    const sameSeriesMeta = prevData !== null && next !== null && prevData.key === next.key
      && prevData.themeId === themeId && prevData.chartType === chartType && chartType !== 'heikin';
    const canAppendOne = sameSeriesMeta && !prevData.live && n === prevData.bars + 1 && n >= 2 && list[n - 2].t === prevData.lastT;
    const canUpdateInPlace = sameSeriesMeta && lastIsLive && n === prevData.bars && n >= 1 && list[n - 1].t === prevData.lastT;
    const canIncremental = canAppendOne || canUpdateInPlace;

    // Keep h.candles populated (hidden when line-like) so all 8 primitives, markers, and coordinate conversions keep working identically.
    h.candles.applyOptions({ visible: !isLineLike, priceFormat });
    if (canIncremental) {
      const lastBar = list[n - 1];
      const t = chartTime(lastBar.t) as Time;
      h.candles.update(chartType === 'hollow'
        ? (lastBar.c >= lastBar.o || lastIsLive
          ? { time: t, open: lastBar.o, high: lastBar.h, low: lastBar.l, close: lastBar.c, color: 'transparent', borderColor: lastBar.c >= lastBar.o ? COLORS.bull : COLORS.bear, wickColor: lastBar.c >= lastBar.o ? COLORS.bull : COLORS.bear }
          : barToCandle(lastBar, t, false))
        : barToCandle(lastBar, t, lastIsLive));
      h.volume.update(barToVolume(lastBar, t, lastIsLive));
    } else {
      const candleData = chartType === 'hollow' ? toHollowCandles(list, lastIsLive)
        : chartType === 'heikin' ? toHeikinAshiCandles(list, lastIsLive)
        : toCandles(list, lastIsLive);
      h.candles.setData(candleData);
      h.volume.setData(toVolume(list, lastIsLive));
    }

    // Manage the alternative price series for Line / Area / Baseline chart types.
    if (!isLineLike) {
      if (altSeries.current) {
        h.chart.removeSeries(altSeries.current.series);
        altSeries.current = null;
      }
    } else {
      if (altSeries.current?.type !== chartType) {
        if (altSeries.current) h.chart.removeSeries(altSeries.current.series);
        let series: ISeriesApi<'Line' | 'Area' | 'Baseline'>;
        if (chartType === 'line') {
          series = h.chart.addSeries(LineSeries, { color: COLORS.neutral, lineWidth: 2, priceFormat }, 0);
        } else if (chartType === 'area') {
          series = h.chart.addSeries(AreaSeries, {
            lineColor: COLORS.neutral, topColor: `${COLORS.neutral}44`, bottomColor: `${COLORS.neutral}04`, lineWidth: 2, priceFormat,
          }, 0);
        } else {
          series = h.chart.addSeries(BaselineSeries, {
            baseValue: { type: 'price', price: list[0]?.c ?? 0 },
            topLineColor: COLORS.bull, topFillColor1: `${COLORS.bull}38`, topFillColor2: `${COLORS.bull}05`,
            bottomLineColor: COLORS.bear, bottomFillColor1: `${COLORS.bear}05`, bottomFillColor2: `${COLORS.bear}38`,
            lineWidth: 2, priceFormat,
          }, 0);
        }
        altSeries.current = { type: chartType, series };
      } else {
        const s = altSeries.current.series;
        if (chartType === 'line') (s as ISeriesApi<'Line'>).applyOptions({ color: COLORS.neutral, priceFormat });
        else if (chartType === 'area') {
          (s as ISeriesApi<'Area'>).applyOptions({
            lineColor: COLORS.neutral, topColor: `${COLORS.neutral}44`, bottomColor: `${COLORS.neutral}04`, priceFormat,
          });
        } else {
          (s as ISeriesApi<'Baseline'>).applyOptions({
            baseValue: { type: 'price', price: list[0]?.c ?? 0 },
            topLineColor: COLORS.bull, topFillColor1: `${COLORS.bull}38`, topFillColor2: `${COLORS.bull}05`,
            bottomLineColor: COLORS.bear, bottomFillColor1: `${COLORS.bear}05`, bottomFillColor2: `${COLORS.bear}38`,
            priceFormat,
          });
        }
      }
      if (canIncremental && n > 0) {
        const lastBar = list[n - 1];
        altSeries.current.series.update({ time: chartTime(lastBar.t) as Time, value: lastBar.c });
      } else {
        altSeries.current.series.setData(toPricePoints(list));
      }
    }

    h.outline.setBars(list, lastIsLive);
    el.dataset.candles = String(n);
    el.dataset.chartType = chartType;
    // The crosshair handlers place and read bars on the chart: they follow the bars set here, not the ones being rendered,
    // so a crosshair from another pane never lands with a time of a kind the chart does not hold yet.
    barsRef.current = list;
    tfRef.current = payload?.tf ?? 'D';
    lastData.current = next && n > 0 ? { key: next.key, bars: n, lastT: list[n - 1].t, live: lastIsLive, themeId, chartType } : null;
    if (next) {
      if (resetsRange(shown.current, next)) {
        applyViewport(defaultRange(n), true);
        h.highlight.clear();   // its bars belonged to the chart shown before
        const seq = props.resetSeq ?? 0;
        if (consumesResetSeq(seq, consumedResetSeq.current, next, props.expectedKey ?? null)) consumedResetSeq.current = seq;
      } else if (shown.current !== null && shown.current.key === next.key && next.bars < shown.current.bars && n > 0) {
        // Bar Replay cut the chart shorter: frame the remaining candles cleanly instead of leaving empty space on the left.
        const span = Math.min(n, 90);
        const pad = Math.max(8, Math.round(span * 0.14));
        applyViewport({ from: Math.max(-2, n - span), to: n + pad }, true);
        h.highlight.clear();
      }
    }
    shown.current = next;
  }, [payload, themeId, chartType, props.hideSymbol]);

  // Explicit symbol click (even re-clicking the already-open ticker) refreshes & recenters the chart once its bars are shown.
  useEffect(() => {
    const seq = props.resetSeq ?? 0;
    const n = payload?.bars.length ?? 0;
    const current = payload ? { key: chartKey(payload), bars: n } : null;
    if (!consumesResetSeq(seq, consumedResetSeq.current, current, props.expectedKey ?? null)) return;
    consumedResetSeq.current = seq;
    const h = handles.current;
    if (!h) return;
    h.highlight.clear();
    applyViewport(defaultRange(n), true);
  }, [props.resetSeq, props.expectedKey, payload]);

  const signals = useMemo(() => (payload && props.volumeSignals ? unusualVolume(payload.bars) : NO_SIGNALS), [payload, props.volumeSignals]);
  const paperMarkers = useMemo(() => (
    payload && props.showTradeMarkers !== false && props.paperTrades && props.paperTrades.length > 0
      ? buildTradeMarkers(props.paperTrades, payload.bars)
      : []
  ), [payload, props.paperTrades, props.showTradeMarkers]);
  const legendPayload = useMemo(() => {
    if (!payload || !props.hideSymbol) return payload;
    return {
      ...payload,
      code: '••••',
      name: '',
      live: null,
      historyVendor: undefined,
    };
  }, [payload, props.hideSymbol]);
  useEffect(() => {
    const h = handles.current, el = elRef.current;
    if (!h || !el) return;
    const list = payload?.bars ?? [];
    h.volumeMarkers.setMarkers(signalMarkers(signals).map(({ idx, ...m }) => ({ ...m, time: chartTime(list[idx].t) as Time })));
    el.dataset.volumeSignals = String(signals.length);
  }, [payload, signals]);

  const clearLines = useClearLines();
  const addonIndRev = useSyncExternalStore(subscribeAddonIndicators, addonIndicatorsVersion);

  // Asynchronously evaluate any active community indicators in Main's compute sandbox and populate the cache.
  useEffect(() => {
    if (!payload || payload.bars.length === 0 || typeof api.computeAddonIndicator !== 'function') return;
    let alive = true;
    for (const inst of indicators) {
      const parsed = parseAddonIndicatorId(inst.id);
      if (!parsed) continue;
      const key = addonIndicatorCacheKey(parsed.addonId, parsed.indicatorId, payload.bars, inst.params);
      if (hasCachedAddonIndicator(key)) continue;
      void api.computeAddonIndicator(parsed.addonId, parsed.indicatorId, payload.bars, inst.params).then(
        res => { if (alive) setCachedAddonIndicator(key, res); },
        () => { if (alive) setCachedAddonIndicator(key, { lines: [], note: 'Indicator failed' }); },
      );
    }
    return () => { alive = false; };
  }, [payload, indicators, addonIndRev]);

  const computed = useMemo<Computed[]>(() => {
    const cache = indCache.current;
    const aliveUids = new Set<string>();
    const rows = indicators.flatMap(inst => {
      const def = indicatorDef(inst.id);
      if (!def) return [];
      aliveUids.add(inst.uid);
      // A hidden indicator is computed too: its series stay on the chart, invisible, so its pane keeps its place and height.
      let out: IndicatorOutput | null = null;
      if (payload) {
        const isCommunity = parseAddonIndicatorId(inst.id) !== null;
        const prev = cache.get(inst.uid);
        // Only what this indicator reads: a book frame or a new payload with the same bars keeps the others' outputs.
        const inputs = indicatorInputs(inst.id, payload);
        if (!isCommunity && prev && sameInputs(prev.inputs, inputs) && prev.id === inst.id && prev.params === inst.params
          && prev.styles === inst.styles && prev.themeId === themeId) {
          out = prev.out;
        } else {
          out = applyStyles(
            def.compute(payload.bars, inst.params, { flow: payload.flow, orderflow: payload.orderflow, book: payload.book, weekly: payload.tf === 'W', adjusted: payload.adjusted }),
            inst.styles,
          );
          cache.set(inst.uid, { inputs, id: inst.id, params: inst.params, styles: inst.styles, themeId, out });
        }
      }
      return [{ inst, def, hidden: inst.hidden, out }];
    });
    for (const uid of cache.keys()) if (!aliveUids.has(uid)) cache.delete(uid);
    return clearLines ? applyClearLines(rows, COLORS.maRamp) : rows;
  }, [payload, indicators, themeId, clearLines, addonIndRev]);

  // Indicators on the price or volume pane share that pane's scale; one with a pane of its own gets a new pane at the
  // bottom, and lightweight-charts drops a pane when its last series is removed. Only the indicators that changed are touched.
  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    const list = payload?.bars ?? [];
    // Fibonacci levels, auto-trend channels, and curved volatility envelopes (VWAP Bands) are painted by the levels primitive.
    h.levels.setModel(computed.flatMap(({ inst, out, hidden }) => (
      out && !hidden && (out.path || out.band || (out.bands && out.bands.length > 0) || (out.waves && out.waves.length > 0) || out.lines.some(l => l.kind === 'level'))
        ? [{ id: indicatorLayerId(inst.uid), out }]
        : []
    )));
    // Order flow's drawings: the first shown Order-flow levels indicator's bars and zones, and every shown Big trades' markers.
    const shownFlow = computed.flatMap(({ out, hidden }) => (out && !hidden ? [out] : []));
    h.flow.setModel(shownFlow.find(o => o.profile)?.profile ?? null, shownFlow.flatMap(o => o.marks ?? []), list);
    if (elRef.current) elRef.current.dataset.flowMarks = String(shownFlow.reduce((n, o) => n + (o.marks?.length ?? 0), 0));
    const map = indicatorSeries.current;
    const rows = new Map(computed.map(r => [r.inst.uid, r]));
    // With no bars yet an indicator keeps the series it has, so a ticker switch does not rebuild the panes.
    const next = computed.flatMap(({ inst, def, out }) => {
      const signature = out ? seriesSignature(def.placement, out.lines) : map.get(inst.uid)?.signature;
      return signature === undefined ? [] : [{ uid: inst.uid, signature }];
    });
    const plan = planIndicatorUpdate(new Map([...map].map(([uid, e]) => [uid, e.signature])), next);
    for (const uid of plan.remove) {
      for (const s of map.get(uid)!.series) h.chart.removeSeries(s);
      map.delete(uid);
    }
    // The new series go into the old pane before the old ones leave it, so the pane (and its height) survives.
    for (const uid of plan.rebuild) {
      const old = map.get(uid)!;
      map.set(uid, addIndicatorSeries(h.chart, rows.get(uid)!, list, themeId, old.series[0]?.getPane().paneIndex()));
      for (const s of old.series) h.chart.removeSeries(s);
    }
    for (const uid of plan.add) map.set(uid, addIndicatorSeries(h.chart, rows.get(uid)!, list, themeId));
    for (const uid of plan.update) {
      const entry = map.get(uid)!;
      const row = rows.get(uid)!;
      if (entry.lastBars === list && entry.lastOut === row.out) continue;
      updateIndicatorSeries(entry, row, list, themeId);
    }
    // Indicators with a pane of their own stack in the list's order (a dragged legend row moves its pane, height and all).
    const paneOf = (uid: string) => map.get(uid)?.series[0]?.getPane();
    const own = computed.filter(r => r.def.placement === 'pane' && paneOf(r.inst.uid)).map(r => r.inst.uid);
    const current = [...own].sort((a, b) => paneOf(a)!.paneIndex() - paneOf(b)!.paneIndex());
    for (const { uid, to } of paneMoves(current, own)) paneOf(uid)!.moveTo(FIXED_PANES + to);
    for (const r of computed) {
      const collapsed = r.def.placement === 'pane' && collapsedPanes.has(r.inst.uid);
      const pane = r.def.placement === 'pane' ? paneOf(r.inst.uid) : undefined;
      if (pane) pane.setStretchFactor(collapsed ? COLLAPSED_PANE_STRETCH : SUB_PANE_STRETCH);
      for (const s of map.get(r.inst.uid)?.series ?? []) s.applyOptions({ visible: !r.hidden && !collapsed });
    }
    // Clear lines' moving averages: a moving average has no levels, so its series are its lines, in order.
    maSeries.current.clear();
    for (const { inst, out } of computed) {
      const series = map.get(inst.uid)?.series ?? [];
      seriesLines(out).forEach((l, i) => {
        if (l.tag !== undefined && series[i]) maSeries.current.set(series[i], { key: maKey(inst.uid, i), color: l.color, width: l.width ?? 1 });
      });
    }
    tagsRef.current = maTags(computed);
    spotlight.prune(new Set(tagsRef.current.map(t => t.key)));
    applySpotlight();
    const divergenceUid = divergenceRsiUid(indicators, payload?.rsiPeriod ?? 14);
    const host = (divergenceUid !== null ? map.get(divergenceUid)?.series[0] : undefined) ?? null;
    if (host !== rsiHost.current) {
      // A removed series has taken its primitives with it, so only a host still on the chart is detached.
      if (rsiHost.current && [...map.values()].some(e => e.series.includes(rsiHost.current!))) rsiHost.current.detachPrimitive(h.rsiOverlay);
      host?.attachPrimitive(h.rsiOverlay);
      rsiHost.current = host;
    }
    measurePanes.current();
  }, [computed, payload, collapsedPanes]);

  // Symbol comparison overlays: align closes to payload.bars so logical indexes never shift, and toggle % scale automatically.
  const alignedComparisons = useMemo<readonly AlignedCompare[]>(() => {
    const comps = props.comparisons;
    if (!payload || !comps || comps.length === 0) return [];
    const self = payload.code.toUpperCase();
    return comps
      .filter(c => c.code.toUpperCase() !== self)
      .map(c => ({
        code: c.code,
        name: c.name,
        color: c.color,
        values: alignCompareValues(payload.bars, c.bars),
        loading: c.loading,
        error: c.error,
      }));
  }, [payload, props.comparisons]);

  useEffect(() => {
    const h = handles.current;
    if (!h) return;
    const map = compareSeries.current;
    const wanted = new Set(alignedComparisons.map(c => c.code));
    for (const [code, s] of map) {
      if (!wanted.has(code)) {
        h.chart.removeSeries(s);
        map.delete(code);
      }
    }
    const list = payload?.bars ?? [];
    let plotted = 0;
    for (const c of alignedComparisons) {
      let s = map.get(c.code);
      if (!s) {
        s = h.chart.addSeries(LineSeries, {
          color: c.color,
          lineWidth: 2,
          priceLineVisible: false,
          lastValueVisible: true,
          crosshairMarkerVisible: true,
        }, 0);
        map.set(c.code, s);
      } else {
        s.applyOptions({ color: c.color });
      }
      if (list.length > 0 && c.values.some(Number.isFinite)) {
        s.setData(toComparePoints(list, c.values));
        plotted++;
      } else {
        s.setData([]);
      }
    }
    h.chart.priceScale('right').applyOptions({
      mode: plotted > 0 ? PriceScaleMode.Percentage : PriceScaleMode.Normal,
    });
    if (elRef.current) elRef.current.dataset.comparisons = String(plotted);
  }, [alignedComparisons, payload]);

  // `model` is built from `payload`'s hits, so its bar indexes are indexes into `payload.bars`.
  useEffect(() => {
    const h = handles.current, el = elRef.current;
    if (!h || !el) return;
    const list = payload?.bars ?? [];
    const focus = selected ? hitKey(selected) : null;
    h.priceOverlay.setModel(model, focus, props.hoverKey);
    h.rsiOverlay.setModel(model, focus, props.hoverKey);
    // The hit key is the marker's id, so hovering or clicking a focus-mode dot names its hit.
    const patternMarkers: { idx: number; order: number; marker: SeriesMarker<Time> }[] = model.markers
      .filter(m => list[m.idx] !== undefined)
      .map(m => ({
        idx: m.idx,
        order: 0,
        marker: {
          id: m.key, time: chartTime(list[m.idx].t) as Time, position: m.position, shape: m.shape, text: m.text, size: m.size,
          color: isFaded(m.key, focus, props.hoverKey) ? `${m.color}26` : m.color,
        },
      }));
    const tradeMarkers: { idx: number; order: number; marker: SeriesMarker<Time> }[] = paperMarkers
      .filter(m => list[m.idx] !== undefined)
      .map(m => ({
        idx: m.idx,
        order: m.kind === 'entry' ? 1 : 2,
        marker: {
          id: m.id, time: chartTime(list[m.idx].t) as Time, position: m.position, shape: m.shape, text: m.text,
          size: 1, color: COLORS[m.color],
        },
      }));
    // LWC 5.2.1 requires markers sorted non-decreasing by time and stacks same-bar markers cleanly.
    const merged = [...patternMarkers, ...tradeMarkers].sort((a, b) => a.idx - b.idx || a.order - b.order);
    h.markers.setMarkers(merged.map(x => x.marker));
    el.dataset.overlays = String(model.segments.length + model.zones.length + model.markers.length);
    el.dataset.paperMarkers = String(paperMarkers.length);
  }, [payload, model, selected, props.hoverKey, paperMarkers, themeId]);

  // History click-to-focus: bring [entryIdx - 10, exitIdx + 10] into view.
  const consumedFocusSeq = useRef(0);
  useEffect(() => {
    const seq = props.focusTradeSeq ?? 0;
    if (seq === 0 || seq === consumedFocusSeq.current) return;
    const trade = props.focusTrade;
    if (!trade || !payload || payload.bars.length === 0 || !handles.current) return;
    if (trade.code.toUpperCase() !== payload.code.toUpperCase()) return;
    consumedFocusSeq.current = seq;
    const bars = payload.bars;
    const entryIdx = resolveReplayBarIndex(bars, trade.entryTime);
    const exitIdx = resolveReplayBarIndex(bars, trade.exitTime);
    const from = Math.max(0, entryIdx - 10);
    const to = Math.max(from + 1, Math.max(entryIdx, exitIdx) + 10);
    applyViewport({ from, to }, true);
  }, [props.focusTradeSeq, props.focusTrade, payload]);

  // A newly selected hit is brought into view without zooming in on it (see `focusRange`) and highlighted for a moment; a
  // reload of the same chart handing over the same hit again does neither. A negative `from` (a hit near the first bar) is
  // accepted: with `fixLeftEdge` off, 5.2.1 leaves empty space on the left.
  const barCount = payload?.bars.length ?? 0;
  useEffect(() => {
    const h = handles.current;
    const key = selected ? hitKey(selected) : null;
    if (key === zoomedKey.current) return;
    zoomedKey.current = key;
    if (!h) return;
    if (!selected) {
      h.highlight.clear();
      return;
    }
    const range = pendingReset.current?.range ?? h.chart.timeScale().getVisibleLogicalRange();
    const next = focusRange(selected, barCount, range && { from: range.from, to: range.to });
    if (next) applyViewport(next, true);
    h.highlight.flash(selected.startIdx, selected.endIdx);
  }, [selected, barCount]);

  /**
   * Reset chart view: back to the latest bars, and every pane's price scale back to fitting its data, however far the user
   * scrolled, zoomed or dragged a scale. The selected pattern stays selected.
   */
  function resetView() {
    const n = payload?.bars.length ?? 0;
    if (n <= 0) return;
    applyViewport(defaultRange(n), true);
  }
  const resetRef = useRef(resetView);
  useEffect(() => { resetRef.current = resetView; });
  const handleResetView = useCallback(() => resetRef.current(), []);

  // Receives the crosshair from the other panes: coalesced to 1 rAF per pane so high-rate mouse moves never flood multi-chart repaints.
  const { sync, pane } = props;
  useEffect(() => {
    let rafId = 0;
    let pendingDate: number | null | undefined = undefined;
    const flush = () => {
      rafId = 0;
      const date = pendingDate;
      pendingDate = undefined;
      if (date === undefined) return;
      const h = handles.current;
      if (!h) return;
      const list = barsRef.current;
      const i = date === null ? null : syncedIndex(list, tfRef.current, date);
      if (i === null) {
        h.chart.clearCrosshairPosition();
        hover.set(null);
      } else {
        h.chart.setCrosshairPosition(list[i].c, chartTime(list[i].t) as Time, h.candles);
        hover.set(i);
      }
    };
    const off = sync.subscribe(pane, date => {
      if (!syncCrosshairRef.current) return;
      pendingDate = date;
      if (rafId === 0) rafId = requestAnimationFrame(flush);
    });
    return () => {
      off();
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [sync, pane]);

  // Receives visible time-range updates from other panes when Range Sync is enabled, coalesced to 1 rAF and loop-guarded.
  const rangeSync = props.rangeSync;
  useEffect(() => {
    if (!rangeSync) return;
    let rafId = 0;
    let pendingWin: TimeWindow | null = null;
    const flush = () => {
      rafId = 0;
      const win = pendingWin;
      pendingWin = null;
      if (!win || !syncRangeRef.current) return;
      const h = handles.current;
      if (!h) return;
      const next = timeWindowToLogical(barsRef.current, win);
      if (!next) return;
      applyingRangeRef.current = true;
      try {
        h.chart.timeScale().setVisibleLogicalRange(next);
      } finally {
        applyingRangeRef.current = false;
      }
    };
    const off = rangeSync.subscribe(pane, win => {
      if (!syncRangeRef.current) return;
      pendingWin = win;
      if (rafId === 0) rafId = requestAnimationFrame(flush);
    });
    return () => {
      off();
      if (rafId !== 0) cancelAnimationFrame(rafId);
    };
  }, [rangeSync, pane]);

  // Alt+R, as on TradingView. The tab stays mounted while hidden, so a hidden chart (no layout box) ignores it; so does a pane that is not the active one.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isResetShortcut(e) || elRef.current?.offsetParent == null || !activeRef.current) return;
      e.preventDefault();
      resetRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Feed paper-trading positions and pending orders to PaperTradePrimitive.
  const lastBar = payload && payload.bars.length > 0 ? payload.bars[payload.bars.length - 1] : null;
  const markPrice = lastBar ? lastBar.c : null;
  const lastBarTime = lastBar ? lastBar.t : null;
  const paperPos = props.paperPosition ?? null;
  const paperOrds = props.paperOrders ?? [];
  useEffect(() => {
    const prim = paperPrimRef.current;
    if (!prim) return;
    const lines: PaperLineItem[] = [];
    const zones: PaperZone[] = [];
    if (paperPos) {
      const livePnl = markPrice !== null ? unrealizedPnl(paperPos, markPrice).pnl : 0;
      const entryColor = livePnl >= 0 ? COLORS.bull : COLORS.bear;
      lines.push({ id: `pos:${paperPos.id}`, kind: 'entry', price: paperPos.avgEntry, color: entryColor, dashed: false });
      if (paperPos.sl !== null) {
        lines.push({ id: `sl:${paperPos.id}`, kind: 'sl', price: paperPos.sl, color: COLORS.bear, dashed: true });
        zones.push({ fromPrice: paperPos.avgEntry, toPrice: paperPos.sl, color: `${COLORS.bear}12` });
      }
      if (paperPos.tp !== null) {
        lines.push({ id: `tp:${paperPos.id}`, kind: 'tp', price: paperPos.tp, color: COLORS.bull, dashed: true });
        zones.push({ fromPrice: paperPos.avgEntry, toPrice: paperPos.tp, color: `${COLORS.bull}12` });
      }
    }
    for (const o of paperOrds) {
      lines.push({
        id: `ord:${o.id}`,
        kind: o.orderType,
        price: o.price,
        color: o.side === 'buy' ? COLORS.bull : COLORS.bear,
        dashed: true,
      });
    }
    prim.setModel({ lines, zones, lastPrice: markPrice });
    handles.current?.levels.setTradeZones(zones);
  }, [paperPos, paperOrds, markPrice, themeId]);

  useEffect(() => {
    if (props.layerOrder) handles.current?.levels.setLayerOrder(props.layerOrder);
  }, [props.layerOrder]);

  // Bar Replay cut-point picker: tracks hovered candle with a vertical blue cut line and commits on click.
  const pickReplayRef = useRef(props.onPickReplayBar);
  pickReplayRef.current = props.onPickReplayBar;
  useEffect(() => {
    const el = elRef.current;
    const prim = paperPrimRef.current;
    if (!el || !prim) return;
    if (!props.replayPicking) {
      prim.setReplayCut(null);
      return;
    }
    const logicalAt = (e: MouseEvent): number | null => {
      const h = handles.current;
      if (!h) return null;
      const box = el.getBoundingClientRect();
      const x = e.clientX - box.left;
      if (x < 0 || x > h.chart.timeScale().width()) return null;
      const logical = h.chart.timeScale().coordinateToLogical(x);
      return logical === null ? null : Math.round(logical as number);
    };
    const onMove = (e: MouseEvent) => prim.setReplayCut(logicalAt(e));
    const onLeave = () => prim.setReplayCut(null);
    const onDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const idx = logicalAt(e);
      if (idx === null) return;
      e.stopPropagation();
      e.preventDefault();
      prim.setReplayCut(null);
      pickReplayRef.current?.(idx);
    };
    el.addEventListener('mousemove', onMove);
    el.addEventListener('mouseleave', onLeave);
    el.addEventListener('mousedown', onDown, true);
    return () => {
      el.removeEventListener('mousemove', onMove);
      el.removeEventListener('mouseleave', onLeave);
      el.removeEventListener('mousedown', onDown, true);
      prim.setReplayCut(null);
    };
  }, [props.replayPicking]);

  return (
    <div className={`chart-wrap${props.tool !== null ? ' drawing-mode' : ''}${props.replayPicking ? ' replay-picking' : ''}`}>
      <div className="chart" data-testid="chart" ref={elRef} />
      <div className="flow-tip" data-testid="flow-tip" ref={tipRef} hidden />
      {payload && (props.paperEnabled || paperPos !== null || paperOrds.length > 0) && (
        <PaperOverlay
          code={payload.code}
          markPrice={markPrice}
          barTime={lastBarTime}
          position={paperPos}
          orders={paperOrds}
          paperEnabled={!!props.paperEnabled}
          suppressQuickAdd={props.tool !== null || !!props.replayPicking}
          amount={props.paperAmount ?? '100'}
          unit={props.paperUnit ?? 'notional'}
          primitiveRef={paperPrimRef}
          chartElRef={elRef}
          onUpdateBrackets={(sl, tp) => props.onPaperUpdateBrackets?.(sl, tp)}
          onClosePosition={() => props.onPaperClosePosition?.()}
          onModifyOrder={(id, px) => props.onPaperModifyOrder?.(id, px)}
          onCancelOrder={id => props.onPaperCancelOrder?.(id)}
          onPlaceQuickPending={(side, orderType, qty, px) => props.onPaperQuickPending?.(side, orderType, qty, px)}
        />
      )}
      {payload && payload.bars.length > 0 && (
        <button type="button" className="chart-reset" data-testid="reset-view" title="Reset chart view (Alt+R)" aria-label="Reset chart view"
          onClick={resetView}><ResetIcon size={15} /></button>
      )}
      {payload && legendPayload && (
        <ChartLegend payload={legendPayload} rows={computed} signals={signals} hover={hover} spotlight={spotlight} onToggle={onToggleIndicator} onRemove={onRemoveIndicator}
          onEdit={onEditIndicator} onMove={onMoveIndicator} onResetView={handleResetView} comparisons={alignedComparisons} onRemoveCompare={props.onRemoveCompare} quickOrder={props.quickOrder}
          paneTops={paneTops} collapsedPanes={collapsedPanes} onToggleCollapsePane={toggleCollapsePane} hideSymbol={props.hideSymbol} />
      )}
    </div>
  );
});

/** The series lines of an indicator's output: its Fibonacci levels are not series. */
const seriesLines = (out: IndicatorOutput | null) => (out?.lines ?? []).filter(l => l.kind !== 'level');

/** Replaces the dashed level lines on an indicator's first series when its levels changed. */
function setLevels(e: SeriesEntry, levels: readonly number[] | undefined): void {
  const key = JSON.stringify(levels ?? []);
  if (key === e.levels) return;
  for (const pl of e.priceLines) e.series[0]?.removePriceLine(pl);
  const first = e.series[0];
  e.priceLines = first
    ? (levels ?? []).map(price => first.createPriceLine({ price, color: COLORS.muted, lineStyle: LineStyle.Dashed, axisLabelVisible: false }))
    : [];
  e.levels = key;
}

/** The candles' price format: the axis labels, and a `minMove` that follows the last close (see `priceMinMove`). */
const candlePriceFormat = (bars: readonly Bar[]) => ({ type: 'custom' as const, formatter: fmtAxisPrice, minMove: priceMinMove(bars.at(-1)?.c ?? NaN) });

/** An indicator's price format: on the price scale it steps like the candles, in a pane of its own by 0.01. */
const indicatorPriceFormat = (def: IndicatorDef, bars: readonly Bar[]) => (
  { type: 'custom' as const, formatter: FORMATTERS[def.format], minMove: def.placement === 'price' ? priceMinMove(bars.at(-1)?.c ?? NaN) : def.format === 'rp' ? 1 : 0.01 }
);

/**
 * Only sub-pane indicators (RSI, Stoch, etc.) place a value tag on their own Y-axis. On the main price pane, only the
 * active Last Price pill stays pinned permanently; hovered/pinned moving averages reveal their price tag via `applySpotlight`.
 */
const lastValueVisible = (def: Pick<IndicatorDef, 'placement'>, l: IndicatorLine) =>
  def.placement === 'pane' && l.fitScale !== false;

/** The autoscale of a line the price scale fits without (`IndicatorLine.fitScale`): no range of its own. */
const noFit = () => null;

/** Draws an indicator's series: in pane `at` when given (a rebuild), else in its placement's pane or a new one at the bottom. */
function addIndicatorSeries(chart: IChartApi, { inst, def, out }: Computed, bars: readonly Bar[], themeId: string, at?: number): SeriesEntry {
  const newPane = at === undefined && def.placement === 'pane';
  const pane = at ?? (def.placement === 'pane' ? Math.max(FIXED_PANES, chart.panes().length) : 0);
  const priceFormat = indicatorPriceFormat(def, bars);
  const series = seriesLines(out).map(l => {
    const common = {
      ...(def.placement === 'volume' ? { priceScaleId: 'volume' } : {}),
      priceFormat, priceLineVisible: false, lastValueVisible: lastValueVisible(def, l), color: l.color,
      ...(l.fitScale === false ? { autoscaleInfoProvider: noFit } : {}),
    };
    const s: ISeriesApi<'Line' | 'Histogram'> = l.kind === 'histogram'
      ? chart.addSeries(HistogramSeries, common, pane)
      : chart.addSeries(LineSeries, {
        ...common, lineWidth: l.width ?? 1, lineStyle: DASH_STYLE[l.dash ?? 'solid'], crosshairMarkerVisible: false,
      }, pane);
    s.setData(toIndicatorPoints(bars, l));
    return s;
  });
  const e: SeriesEntry = {
    series, signature: seriesSignature(def.placement, out?.lines ?? []), levels: '[]', priceLines: [],
    lastBars: bars, lastOut: out, lastParams: inst.params, lastStyles: inst.styles, lastThemeId: themeId,
  };
  setLevels(e, out?.levels);
  if (newPane && series.length > 0) chart.panes()[pane]?.setStretchFactor(SUB_PANE_STRETCH);
  return e;
}

/** Restyles an indicator's series and sets their data, leaving the series, and so their pane, in place. */
function updateIndicatorSeries(e: SeriesEntry, { inst, def, out }: Computed, bars: readonly Bar[], themeId: string): void {
  const prevBars = e.lastBars, prevOut = e.lastOut;
  const sameConfig = e.lastParams === inst.params && e.lastStyles === inst.styles && e.lastThemeId === themeId;
  e.lastBars = bars;
  e.lastOut = out;
  e.lastParams = inst.params;
  e.lastStyles = inst.styles;
  e.lastThemeId = themeId;
  if (!out) {
    for (const s of e.series) s.setData([]);
    return;
  }
  const priceFormat = indicatorPriceFormat(def, bars);
  const lines = seriesLines(out);
  // A live quote or a new bar: when nothing before the previous last bar changed, send only the points from there on, not
  // every point of a long intraday history.
  const from = prevBars !== null && prevOut !== null && lines.length === e.series.length
    ? tailFrom(prevBars, seriesLines(prevOut), bars, lines, sameConfig ? def.id : undefined)
    : null;
  lines.forEach((l, i) => {
    const s = e.series[i];
    s.applyOptions({ priceFormat, lastValueVisible: lastValueVisible(def, l), priceLineVisible: false });
    if (l.kind === 'histogram') (s as ISeriesApi<'Histogram'>).applyOptions({ color: l.color });
    else (s as ISeriesApi<'Line'>).applyOptions({ color: l.color, lineWidth: l.width ?? 1, lineStyle: DASH_STYLE[l.dash ?? 'solid'] });
    if (from === null) s.setData(toIndicatorPoints(bars, l));
    else for (let j = from; j < bars.length; j++) s.update(indicatorPoint(bars[j], l, j));
  });
  setLevels(e, out.levels);
}

/** The hit key of the marker under the mouse, or null: pattern markers carry their hit key (`kind:name:…`) as their id. */
const hitUnder = (id: unknown): string | null => (typeof id === 'string' && id.includes(':') ? id : null);
