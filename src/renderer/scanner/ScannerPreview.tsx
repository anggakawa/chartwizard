// Collapsible right-hand mini chart preview for triaging Scanner hits with keyboard navigation (↑/↓, W, Enter).
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { CandlestickSeries, LineSeries, LineStyle, createChart, type IChartApi, type IPriceLine, type ISeriesApi, type Time } from 'lightweight-charts';
import { TF_LABEL, type ChartPayload, type ScannerRow } from '../../shared/ipc';
import type { Market } from '../../shared/markets';
import { AUTO_CHANNEL_LOOKBACK, AUTO_CHANNEL_MULT, autoTrendChannel } from '../../shared/trend';
import { api } from '../api';
import { barTimes, toCandles } from '../chart/series-data';
import { COLORS, biasColor, candleColors, chartColorOptions, chartOptions } from '../chart/theme';
import { useThemeId } from '../chart/useTheme';
import { errorText, fmtMoney, fmtPrice, fmtRatio, humanName } from '../format';
import { BookmarkIcon, ChartIcon, CloseIcon } from '../icons';
import { setupRiskReward } from './filter';

type Props = {
  row: ScannerRow | null;
  market: Market;
  watched: boolean;
  onToggleWatch(code: string): void;
  onOpen(r: ScannerRow): void;
  onClose(): void;
};

const MAX_CACHE = 24;
const PREVIEW_BARS = 110;
const payloadCache = new Map<string, ChartPayload>();

function cacheGet(key: string): ChartPayload | undefined {
  const v = payloadCache.get(key);
  if (!v) return undefined;
  payloadCache.delete(key);
  payloadCache.set(key, v);
  return v;
}

function cacheSet(key: string, payload: ChartPayload): void {
  if (payloadCache.has(key)) payloadCache.delete(key);
  else if (payloadCache.size >= MAX_CACHE) {
    const oldest = payloadCache.keys().next().value;
    if (oldest !== undefined) payloadCache.delete(oldest);
  }
  payloadCache.set(key, payload);
}

const ZONE_LABELS = { lower: 'Near lower rail', mid: 'Mid channel', upper: 'Near upper rail' } as const;

export const ScannerPreview = memo(function ScannerPreview({ row, market, watched, onToggleWatch, onOpen, onClose }: Props) {
  const themeId = useThemeId();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const upperRef = useRef<ISeriesApi<'Line'> | null>(null);
  const midRef = useRef<ISeriesApi<'Line'> | null>(null);
  const lowerRef = useRef<ISeriesApi<'Line'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const [payload, setPayload] = useState<ChartPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const reqKey = row ? `${row.code}:${row.tf}` : null;

  // Create chart instance once and dispose on unmount.
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const chart = createChart(el, {
      ...chartOptions(),
      width: el.clientWidth || 360,
      height: el.clientHeight || 280,
      timeScale: { borderColor: COLORS.border, rightOffset: 6, barSpacing: 5, minBarSpacing: 1 },
    });
    const candles = chart.addSeries(CandlestickSeries, { ...candleColors(), priceLineVisible: true, lastValueVisible: true });
    const lineOpts = { lineWidth: 1 as const, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false };
    const upper = chart.addSeries(LineSeries, { ...lineOpts, color: COLORS.neutral });
    const mid = chart.addSeries(LineSeries, { ...lineOpts, color: COLORS.neutral, lineStyle: LineStyle.Dashed });
    const lower = chart.addSeries(LineSeries, { ...lineOpts, color: COLORS.neutral });
    chartRef.current = chart;
    candleRef.current = candles;
    upperRef.current = upper;
    midRef.current = mid;
    lowerRef.current = lower;

    const ro = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0 && rect.height > 0) chart.resize(Math.floor(rect.width), Math.floor(rect.height));
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      priceLinesRef.current = [];
      chart.remove();
      chartRef.current = null;
      candleRef.current = null;
      upperRef.current = null;
      midRef.current = null;
      lowerRef.current = null;
    };
  }, []);

  // Keep chart colours in sync with theme switches.
  useEffect(() => {
    chartRef.current?.applyOptions(chartColorOptions());
    candleRef.current?.applyOptions(candleColors());
  }, [themeId]);

  // Fetch bars for the active row with a small LRU cache for instant ↑/↓ stepping.
  useEffect(() => {
    if (!row || !reqKey) {
      setPayload(null);
      setErr(null);
      setLoading(false);
      return;
    }
    const cached = cacheGet(reqKey);
    if (cached) {
      setPayload(cached);
      setErr(null);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    setErr(null);
    // Debounce uncached loads briefly so holding ↑/↓ does not queue IPC work for skipped rows; skipPatterns avoids scanning.
    const timer = setTimeout(() => {
      api.loadChart({ code: row.code, tf: row.tf, adjusted: true, skipPatterns: true }).then(
        p => {
          if (!live) return;
          if (p.bars.length > 0 && p.notice === null) cacheSet(reqKey, p);
          setPayload(p);
          setLoading(false);
        },
        e => {
          if (!live) return;
          setErr(errorText(e));
          setLoading(false);
        },
      );
    }, 80);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [reqKey]);

  // Paint candles, 60-bar Auto Trend Channel, and Target / Invalidation lines whenever data or selected hit changes.
  useEffect(() => {
    const candles = candleRef.current;
    const upper = upperRef.current;
    const mid = midRef.current;
    const lower = lowerRef.current;
    const chart = chartRef.current;
    if (!candles || !upper || !mid || !lower || !chart) return;

    for (const pl of priceLinesRef.current) candles.removePriceLine(pl);
    priceLinesRef.current = [];

    if (!payload || !row || payload.bars.length === 0) {
      candles.setData([]);
      upper.setData([]);
      mid.setData([]);
      lower.setData([]);
      return;
    }

    const bars = payload.bars.length > PREVIEW_BARS ? payload.bars.slice(-PREVIEW_BARS) : payload.bars;
    const times = barTimes(bars);
    candles.setData(toCandles(bars, payload.live !== null));

    const ch = autoTrendChannel(bars, AUTO_CHANNEL_LOOKBACK, AUTO_CHANNEL_MULT);
    const chColor = ch.dir === 'up' ? COLORS.bull : ch.dir === 'down' ? COLORS.bear : COLORS.neutral;
    upper.applyOptions({ color: chColor });
    mid.applyOptions({ color: chColor });
    lower.applyOptions({ color: chColor });
    const toLine = (vals: readonly number[]) => {
      const pts: { time: Time; value: number }[] = [];
      for (let i = 0; i < vals.length; i++) if (Number.isFinite(vals[i])) pts.push({ time: times[i], value: vals[i] });
      return pts;
    };
    upper.setData(toLine(ch.upper));
    mid.setData(toLine(ch.mid));
    lower.setData(toLine(ch.lower));

    if (row.hit.target !== undefined) {
      priceLinesRef.current.push(candles.createPriceLine({
        price: row.hit.target,
        color: COLORS.bull,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'Target',
      }));
    }
    if (row.hit.invalidation !== undefined) {
      priceLinesRef.current.push(candles.createPriceLine({
        price: row.hit.invalidation,
        color: COLORS.bear,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'Invalid.',
      }));
    }
    chart.timeScale().fitContent();
  }, [payload, row, themeId]);

  const rr = useMemo(() => (row ? setupRiskReward(row.hit, row.lastClose) : null), [row]);
  const t = row?.trend;

  return (
    <aside className="scanner-preview" aria-label="Setup chart preview">
      <div className="scanner-preview-head">
        {row ? (
          <>
            <div className="scanner-preview-title">
              <span className="scanner-preview-code">{row.code}</span>
              <span className="scanner-preview-tf">{TF_LABEL[row.tf]}</span>
              <span className="scanner-preview-name" title={row.name}>{row.name}</span>
            </div>
            <div className="scanner-preview-actions">
              <button type="button" className="scanner-toggle" aria-pressed={watched}
                title={watched ? 'Remove from watchlist (W)' : 'Add to watchlist (W)'}
                onClick={() => onToggleWatch(row.code)}>
                <BookmarkIcon size={13} />{watched ? 'Watched' : 'Watch'}
              </button>
              <button type="button" className="btn" title="Open full chart (Enter)" onClick={() => onOpen(row)}>
                <ChartIcon size={13} />Open
              </button>
              <button type="button" className="scanner-preview-close" aria-label="Close preview" title="Close preview" onClick={onClose}>
                <CloseIcon size={14} />
              </button>
            </div>
          </>
        ) : (
          <>
            <span className="scanner-preview-empty-head">Chart preview</span>
            <button type="button" className="scanner-preview-close" aria-label="Close preview" onClick={onClose}>
              <CloseIcon size={14} />
            </button>
          </>
        )}
      </div>

      <div className="scanner-preview-chart-wrap">
        <div ref={hostRef} className="scanner-preview-chart" />
        {!row && <div className="scanner-preview-overlay">Select a setup row to preview its chart and trend channel.</div>}
        {row && loading && <div className="scanner-preview-overlay">Loading chart…</div>}
        {row && err && <div className="scanner-preview-overlay error">{err}</div>}
      </div>

      {row && (
        <div className="scanner-preview-meta">
          <div className="preview-meta-row">
            <span className="preview-pattern">{humanName(row.hit.name)}</span>
            <span className="bias" style={{ color: biasColor(row.hit.bias) }}>
              <span className="bias-dot" style={{ background: biasColor(row.hit.bias) }} />{humanName(row.hit.bias)}
            </span>
            <span className={`badge status-${row.hit.status}`}>{humanName(row.hit.status)}</span>
            <span className="preview-score">Score {row.hit.score.toFixed(2)}</span>
          </div>
          <div className="preview-grid">
            <div>
              <span className="preview-k">Last close</span>
              <span className="preview-v">{row.lastClose != null ? fmtPrice(row.lastClose) : '—'}</span>
            </div>
            <div>
              <span className="preview-k">Risk : Reward</span>
              <span className={`preview-v${rr ? (rr.rr >= 2 ? ' rr-good' : rr.rr < 1 ? ' rr-low' : '') : ''}`}>
                {rr ? `${rr.rr.toFixed(1)}R (+${rr.upsidePct.toFixed(1)}% / −${rr.riskPct.toFixed(1)}%)` : '—'}
              </span>
            </div>
            <div>
              <span className="preview-k">Target</span>
              <span className="preview-v">{row.hit.target !== undefined ? fmtPrice(row.hit.target) : '—'}</span>
            </div>
            <div>
              <span className="preview-k">Invalidation</span>
              <span className="preview-v">{row.hit.invalidation !== undefined ? fmtPrice(row.hit.invalidation) : '—'}</span>
            </div>
            <div>
              <span className="preview-k">Trend (60D)</span>
              <span className={`preview-v${t ? ` scanner-trend trend-${t.dir}` : ''}`}>
                {t ? `${t.pct >= 0 ? '+' : '−'}${Math.abs(t.pct).toFixed(1)}% · R² ${t.r2.toFixed(2)}` : '—'}
              </span>
            </div>
            <div>
              <span className="preview-k">Channel zone</span>
              <span className="preview-v">{t?.zone ? ZONE_LABELS[t.zone] : '—'}</span>
            </div>
            <div>
              <span className="preview-k">Trendlines</span>
              <span className="preview-v">{t ? t.structure : '—'}</span>
            </div>
            <div>
              <span className="preview-k">Vol / Avg 20d</span>
              <span className="preview-v">{`${fmtRatio(row.volRatio20)} · ${fmtMoney(row.avgValue20, market)}`}</span>
            </div>
          </div>
        </div>
      )}

      <div className="scanner-preview-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
        <span><kbd>W</kbd> Watchlist</span>
        <span><kbd>Enter</kbd> Open chart</span>
      </div>
    </aside>
  );
});
