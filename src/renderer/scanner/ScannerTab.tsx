// The scanner tab: every live pattern hit the last scan stored, filtered by kind, name, bias, status, score,
// confluence, liquidity and technical rules on the stock's daily data, sortable by column and exportable as CSV. Clicking a row opens the chart on that hit.
// With US or crypto tickers stored it also switches between the IDX, US and crypto universes, each with its own money unit.
// Intraday timeframes (1h, 4h) cover IDX stocks only.
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { PATTERN_NAMES } from '../../engine/index';
import type { PatternKind } from '../../engine/index';
import { barLabel } from '../../shared/bar-time';
import type { BacktestSummary } from '../../shared/backtest';
import { isScanIntradayTf } from '../../shared/intraday';
import { TF_LABEL, type AppStatus, type ScannerList, type ScannerRow, type ScannerTf } from '../../shared/ipc';
import type { ScreenFilter, ScreenerRow } from '../../shared/screener';
import { isProState } from '../../shared/license';
import { isMarket, MARKET_LABEL, MARKETS, type Market } from '../../shared/markets';
import { providerInfo } from '../../shared/providers';
import { api } from '../api';
import { recordFor, recordText, recordTitle } from '../backtest/record';
import { INTRADAY_PROVIDER_TITLE, INTRADAY_SCAN_IDX_ONLY_TITLE, INTRADAY_SCAN_LOCKED_TITLE } from '../copy';
import { hitKey, pointOffsets } from '../chart/overlays';
import { biasColor } from '../chart/theme';
import { useThemeId } from '../chart/useTheme';
import type { PendingHit } from '../chart/state';
import { VOLUME_SIGNAL_DEFAULTS } from '../chart/volume-signals';
import { errorText, fmtMoney, fmtPrice, fmtRatio, humanName, moneyScale, moneyUnit, ymdToIso } from '../format';
import { ChecklistPicker } from '../ChecklistPicker';
import { BookmarkIcon, ChartIcon, ChevronDownIcon, CloseIcon, DownloadIcon, LayersIcon, LockIcon, PlusIcon, SearchIcon } from '../icons';
import { readStorage, writeStorage } from '../storage';
import { RuleChips, RulesPicker } from './RulesPicker';
import { ScannerPreview } from './ScannerPreview';
import {
  DEFAULT_MIN_AVG_VALUE, DEFAULT_SCANNER_FILTER, DEFAULT_SORT, RP_BN, SCANNER_BIASES, SCANNER_CHANNEL_ZONES, SCANNER_KINDS, SCANNER_STATUSES,
  SCANNER_TREND_DIRS, SCANNER_TREND_STRUCTURES, defaultAvgText, defaultAvgTexts, defaultMinAvg, filterByRules, filterBySearchAndWatchlist,
  filterScanner, groupRowsByStock, isDefaultFilter, noMarketRules, parseMinAvgValue, parseMinRR, parseMinVolRatio, setupRiskReward, sortScanner,
  toCsv, withAvgText, withMarketRules,
  type AvgTexts, type ChannelZone, type MarketRules, type ScannerFilter, type ScannerSort, type SortKey, type TrendDir,
} from './filter';
import {
  BUILTIN_SCANNER_PRESETS, applyPreset, applyPresetView, matchesPreset, parsePersistedState, parseSavedPresets, toPresetFilter,
  type PresetView, type ScannerPreset, type ScannerView,
} from './presets';
import { scanControls, scanOutcomeMessage, scanSummary } from './scan-summary';
import './scanner.css';

type Props = {
  status: AppStatus | null;
  /** Whether the Scanner tab is currently visible (used to keep the watchlist toggle fresh after edits on the Chart tab). */
  active?: boolean;
  onOpen(r: { code: string; tf: ScannerTf; pending: PendingHit }): void; onUnlock(): void;
  /** Whether US or crypto tickers are stored: only then are the market buttons shown. */
  multiMarket: boolean;
  /** The backtest's records, null without Pro or before they load: the Record column then reads — throughout. */
  summary: BacktestSummary | null;
};

/** Where the chosen market, filters and user presets are kept. */
const MARKET_KEY = 'idx-chart.scanner.market';
const STATE_KEY = 'idx-chart.scanner.state.v1';
const PRESETS_KEY = 'idx-chart.scanner.presets.v1';

function floorTextFor(market: Market, value: number): string {
  return value === 0 ? '' : String(Number((value / moneyScale(market)).toFixed(4)));
}

function avgTextsFromFloors(floors: Readonly<Record<Market, number>>): AvgTexts {
  return {
    IDX: floorTextFor('IDX', floors.IDX),
    US: floorTextFor('US', floors.US),
    CC: floorTextFor('CC', floors.CC),
  };
}

const TIMEFRAMES: readonly ScannerTf[] = ['1h', '4h', 'D', 'W'];
/** The intraday timeframes' traded-value box (IDX only): its text (it may be half a number) and the last valid value, in rupiah. */
const intradayAvgBox = () => ({ text: String(defaultMinAvg('1h') / RP_BN), value: defaultMinAvg('1h') });
const KIND_LABELS: Record<PatternKind, string> = { classic: 'Classic', level: 'S/R', candle: 'Candles', divergence: 'Divergence' };
const TREND_DIR_LABELS: Record<TrendDir, string> = { up: 'Uptrend', flat: 'Sideways', down: 'Downtrend' };
const CHANNEL_ZONE_LABELS: Record<ChannelZone, string> = { lower: 'Near lower rail', mid: 'Mid channel', upper: 'Near upper rail' };
const CONFLUENCE_MODES: { value: ScannerFilter['confluence']; label: string }[] = [
  { value: 'any', label: 'Any' }, { value: 'with', label: 'With confirmation' }, { value: 'reversal', label: 'Reversal + confirmation' },
];
const TREND_TITLE = 'Auto Trend Channel (60D) direction & move · hover a cell for R², channel zone, and Auto Trendlines structure';
const TRENDLINE_TITLE = 'Auto Trendlines (100D) swing-high / swing-low channel structure';
const CHANNEL_ZONE_TITLE = 'Where the latest close sits inside the 60D Auto Trend Channel (lower ≤ 30%, upper ≥ 70%)';
const RR_TITLE = 'Live Risk:Reward ratio from latest close to target vs invalidation';
const RR_HINT = 'Enter a ratio, e.g. 2';
const VOL_RATIO_TITLE = "Latest day's volume over the average of the 20 days before it";
const AVG_VALUE_TITLE = 'Average daily traded value over the last 20 days';
const PRO_RESEARCH_INSTALLING = 'Installing Pro Research…';
const PRO_RESEARCH_FAILED = 'Pro Research could not be installed. It will try again.';
const PRO_RESEARCH_OFFLINE = 'Pro Research downloads when you are online.';
const ROW_HEIGHT = 34;
const OVERSCAN = 12;
/** The sortable columns, in table order (Record is on a Pro licence only); Confluence follows them and takes the leftover width. */
const COLUMNS: { label: string; key: SortKey; numeric?: boolean; title?: string }[] = [
  { label: 'Stock', key: 'code' }, { label: 'Pattern', key: 'pattern' }, { label: 'Bias', key: 'bias' }, { label: 'Status', key: 'status' },
  { label: 'Trend', key: 'trend', numeric: true, title: TREND_TITLE },
  { label: 'Score', key: 'score', numeric: true },
  { label: 'R:R', key: 'rr', numeric: true, title: RR_TITLE },
  { label: 'Record', key: 'record', numeric: true, title: '20-day win rate and number of past signals on IDX' },
  { label: 'Target', key: 'target', numeric: true },
  { label: 'Invalidation', key: 'invalidation', numeric: true },
  { label: 'Vol vs 20d', key: 'volRatio', numeric: true, title: VOL_RATIO_TITLE },
  { label: 'Avg value 20d', key: 'avgValue', numeric: true, title: AVG_VALUE_TITLE },
  { label: 'End date', key: 'endDate' },
];
/** A first click on a text column sorts A to Z; on a number or a date, biggest or newest first. */
const TEXT_KEYS: readonly SortKey[] = ['code', 'pattern', 'bias', 'status'];
const NO_ROWS: ScannerRow[] = [];
const NO_RULES: ScreenFilter[] = [];
const RULES_TITLE = 'Technical rules on the stock’s daily data: price against its moving averages, volume surges, crossovers';
/** What the traded-value box asks for in a market's unit: `Enter a number of billions (Rp bn)`, `Enter a number of millions ($ M)`. */
const avgValueHint = (market: Market): string => `Enter a number of ${market === 'IDX' ? 'billions' : 'millions'} (${moneyUnit(market)})`;
const VOL_RATIO_HINT = 'Enter a multiple, e.g. 2.5';

/** What the intraday timeframes say while the paid engine installs, or null when there is nothing to say: idle, absent or installed. */
function installText(install: AppStatus['proResearchInstall']): string | null {
  if (install === undefined || install.state === 'idle') return null;
  if (install.state === 'installing') return PRO_RESEARCH_INSTALLING;
  if (install.state === 'offline') return PRO_RESEARCH_OFFLINE;
  return install.message ?? PRO_RESEARCH_FAILED;
}
/** A latest-day volume this many times its 20-day average or more is a fresh spike: the chart's unusual-volume multiple. */
const SPIKE_RATIO = VOLUME_SIGNAL_DEFAULTS.mult;

/** `all` with `x` switched: the members of `on` in `all`'s order, plus or minus `x`. */
function toggled<T>(all: readonly T[], on: readonly T[], x: T): T[] {
  return all.filter(v => (v === x ? !on.includes(v) : on.includes(v)));
}

/** A labelled row of toggle chips, one per member of `all`; pressed when it is in `on`. */
function Chips<T extends string>({ title, all, on, label, onToggle }: { title: string; all: readonly T[]; on: readonly T[]; label(v: T): string; onToggle(v: T): void }) {
  return (
    <div className="filter-group">
      <span className="field-label">{title}</span>
      <div className="chips" role="group" aria-label={title}>
        {all.map(v => (
          <button key={v} type="button" className={`chip chip-${v}`} aria-pressed={on.includes(v)} onClick={() => onToggle(v)}>{label(v)}</button>
        ))}
      </div>
    </div>
  );
}

/** The pattern-name filter: a checklist of the names of the kinds switched on. None ticked is all. */
function PatternPicker({ kinds, names, onChange }: { kinds: readonly PatternKind[]; names: string[]; onChange(names: string[]): void }) {
  const all = kinds.flatMap(k => PATTERN_NAMES[k]);
  const label = names.length === 0 ? 'All patterns' : names.length === 1 ? humanName(names[0]) : `${names.length} patterns`;
  return (
    <ChecklistPicker label={label} ariaLabel="Pattern names" active={names.length > 0} checked={names}
      onToggle={n => onChange(toggled(all, names, n))}
      groups={kinds.map(kind => ({ title: KIND_LABELS[kind], items: PATTERN_NAMES[kind].map(n => ({ value: n, label: humanName(n) })) }))}
      head={<>
        <span>{names.length === 0 ? 'Tick patterns to show only those' : `${names.length} selected`}</span>
        <button type="button" className="link-btn" disabled={names.length === 0} onClick={() => onChange([])}>Clear</button>
      </>} />
  );
}

function trendTitle(t: ScannerRow['trend']): string | undefined {
  if (!t) return undefined;
  const word = TREND_DIR_LABELS[t.dir];
  const pct = `${t.pct >= 0 ? '+' : '−'}${Math.abs(t.pct).toFixed(1)}%`;
  const zone = t.zone ? ` · ${CHANNEL_ZONE_LABELS[t.zone]} (${Math.round((t.pos ?? 0.5) * 100)}%)` : '';
  return `Trend channel (60D): ${word} ${pct} (R² ${t.r2.toFixed(2)})${zone} · Auto trendlines: ${t.structure}`;
}

function rrTitle(r: ScannerRow, rr: ReturnType<typeof setupRiskReward>): string | undefined {
  if (!rr || r.lastClose == null) return undefined;
  return `Last: ${fmtPrice(r.lastClose)} · Upside: +${rr.upsidePct.toFixed(1)}% · Risk: −${rr.riskPct.toFixed(1)}%`;
}

/**
 * One table row. Memoised so that a status push (every progress tick of a sync or scan) or a filter change only renders
 * the rows that appeared; `onSelect` and `onOpen` must be stable functions for that to hold.
 */
const HitRow = memo(function HitRow({ r, rowKey, selected, extraCount, otherNames, market, onSelect, onOpen, showRecord, summary }: {
  r: ScannerRow; rowKey: string; selected: boolean; extraCount: number; otherNames: readonly string[]; market: Market;
  onSelect(rowKey: string, r: ScannerRow): void; onOpen(r: ScannerRow): void; showRecord: boolean; summary: BacktestSummary | null;
}) {
  useThemeId();   // the bias colour comes from the theme
  const h = r.hit;
  const record = showRecord ? recordFor(summary, h, r.code, r.tf) : null;
  const t = r.trend;
  const rr = setupRiskReward(h, r.lastClose);
  const extraTitle = extraCount > 0 ? `Also matched: ${otherNames.map(humanName).join(', ')}` : undefined;
  return (
    <tr tabIndex={0} className={selected ? 'selected' : undefined} aria-selected={selected || undefined}
      onClick={() => onSelect(rowKey, r)} onDoubleClick={() => onOpen(r)}
      onKeyDown={e => { if (e.key === 'Enter') onOpen(r); }}>
      <td className="scanner-stock"><span className="scanner-code">{r.code}</span><span className="scanner-company" title={r.name}>{r.name}</span></td>
      <td className="scanner-pattern">
        {humanName(h.name)}
        {extraCount > 0 && <span className="extra-hits-badge" title={extraTitle}>{`+${extraCount}`}</span>}
      </td>
      <td><span className="bias" style={{ color: biasColor(h.bias) }}><span className="bias-dot" style={{ background: biasColor(h.bias) }} />{humanName(h.bias)}</span></td>
      <td><span className={`badge status-${h.status}`}>{humanName(h.status)}</span></td>
      <td className="num" title={trendTitle(t)}>
        {t ? (
          <span className={`scanner-trend trend-${t.dir}`}>
            {t.dir === 'up' ? '↗' : t.dir === 'down' ? '↘' : '→'} {`${t.pct > 0 ? '+' : t.pct < 0 ? '−' : ''}${Math.abs(t.pct).toFixed(1)}%`}
          </span>
        ) : '—'}
      </td>
      <td className="num">
        <span className="score-cell"><span className="score-track"><span style={{ width: `${Math.round(h.score * 100)}%` }} /></span>{h.score.toFixed(2)}</span>
      </td>
      <td className={`num${rr ? (rr.rr >= 2 ? ' rr-good' : rr.rr < 1 ? ' rr-low' : '') : ''}`} title={rrTitle(r, rr)}>
        {rr ? `${rr.rr.toFixed(1)}R` : '—'}
      </td>
      {showRecord && <td className="num" title={record === null ? undefined : recordTitle(h, record)}>{recordText(record)}</td>}
      <td className="num">{h.target === undefined ? '—' : fmtPrice(h.target)}</td>
      <td className="num">{h.invalidation === undefined ? '—' : fmtPrice(h.invalidation)}</td>
      <td className={r.volRatio20 !== null && r.volRatio20 >= SPIKE_RATIO ? 'num vol-spike' : 'num'} title={VOL_RATIO_TITLE}>{fmtRatio(r.volRatio20)}</td>
      <td className="num">{fmtMoney(r.avgValue20, market)}</td>
      <td className="date">{barLabel(r.endDate)}</td>
      <td className="scanner-confluence" title={(h.confluence ?? []).map(c => humanName(c.name)).join(', ') || undefined}>
        {(h.confluence ?? []).map(c => <span key={c.name} className="tag">{humanName(c.name)}</span>)}
      </td>
    </tr>
  );
});

export const ScannerTab = memo(function ScannerTab({ status, active = true, onOpen, onUnlock, multiMarket, summary }: Props) {
  const licenseState = status?.license.state ?? 'none';
  const pro = status?.proResearch ?? isProState(licenseState);
  const installMessage = pro ? null : installText(status?.proResearchInstall);
  const columns = useMemo(() => (pro ? COLUMNS : COLUMNS.filter(c => c.key !== 'record')), [pro]);
  const [chosen, setChosen] = useState<Market>(() => { const saved = readStorage(MARKET_KEY); return isMarket(saved) ? saved : 'IDX'; });
  // The tickers load after the tab mounts, so the remembered market applies only once there is more than IDX to choose from.
  const market: Market = multiMarket ? chosen : 'IDX';
  // Intraday bars come from a provider that has them; the buttons are off with any other.
  const canIntraday = status !== null && providerInfo(status.provider).has.intraday;
  // Intraday hits are Pro only, need such a provider and cover IDX stocks only: without any of these the tab shows 1D whatever
  // was picked, so no effect asks for an intraday list. A status not loaded yet is no reason to leave the timeframe picked.
  const [picked, setTf] = useState<ScannerTf>('D');
  const tf: ScannerTf = isScanIntradayTf(picked) && (!pro || (status !== null && !canIntraday) || market !== 'IDX') ? 'D' : picked;
  const intraday = isScanIntradayTf(tf) ? tf : null;
  const [initialState] = useState(() => parsePersistedState(readStorage(STATE_KEY)));
  const [filter, setFilter] = useState<ScannerFilter>(() => (
    initialState ? { ...initialState.filter, minAvgValue: initialState.floors.IDX } : DEFAULT_SCANNER_FILTER
  ));
  const [sort, setSort] = useState<ScannerSort>(DEFAULT_SORT);
  const [savedPresets, setSavedPresets] = useState<ScannerPreset[]>(() => parseSavedPresets(readStorage(PRESETS_KEY)));
  // What the Scalp preset replaced outside the filter, until another preset or Reset puts it back.
  const viewBefore = useRef<ScannerView | null>(null);
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [watchlistOnly, setWatchlistOnly] = useState(() => initialState?.watchlistOnly ?? false);
  const [groupByStock, setGroupByStock] = useState(() => initialState?.groupByStock ?? false);
  const [previewOpen, setPreviewOpen] = useState(() => initialState?.previewOpen ?? false);
  const [filtersCollapsed, setFiltersCollapsed] = useState(() => initialState?.filtersCollapsed ?? false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [copiedCount, setCopiedCount] = useState<number | null>(null);
  const [watchlist, setWatchlist] = useState<ReadonlySet<string>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const [scrollState, setScrollState] = useState({ top: 0, height: 600 });
  // The traded-value box keeps what was typed (it may be half a number), per market since each has its own unit; `floors`
  // holds each market's last valid value. The intraday timeframes (IDX only) keep a box of their own, with a higher default.
  // The filter's own `minAvgValue` is replaced by the box shown.
  const [floors, setFloors] = useState<Readonly<Record<Market, number>>>(() => initialState?.floors ?? DEFAULT_MIN_AVG_VALUE);
  const [avgTexts, setAvgTexts] = useState<AvgTexts>(() => (initialState ? avgTextsFromFloors(initialState.floors) : defaultAvgTexts()));
  const [intradayAvg, setIntradayAvg] = useState(intradayAvgBox);
  const avgText = intraday !== null ? intradayAvg.text : avgTexts[market];
  const floor = intraday !== null ? intradayAvg.value : floors[market];
  const marketFilter = useMemo<ScannerFilter>(() => ({ ...filter, minAvgValue: floor }), [filter, floor]);
  const [volText, setVolText] = useState(() => (initialState && initialState.filter.minVolRatio > 0 ? String(initialState.filter.minVolRatio) : ''));
  const [rrText, setRrText] = useState(() => (initialState?.filter.minRR && initialState.filter.minRR > 0 ? String(initialState.filter.minRR) : ''));
  // `scan` is an intraday timeframe's last scan.
  const [loaded, setLoaded] = useState<{ tf: ScannerTf; market: Market; rows: ScannerRow[]; scan: ScannerList['scan'] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  // A refused intraday scan, one Yahoo cut off or one that fetched no stock; cleared when the next scan starts and when the
  // timeframe changes.
  const [scanError, setScanError] = useState<string | null>(null);
  // From the Scan click until the call settles: the button stays disabled, so a double click starts one scan.
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  // From the Stop click until the scan ends: Stop reads Stopping… while the requests in flight finish.
  const [stopping, setStopping] = useState(false);
  const [scansFinished, setScansFinished] = useState(0);
  const scanning = status?.scan.running ?? false;
  const wasScanning = useRef(scanning);
  const [intradayScansFinished, setIntradayScansFinished] = useState(0);
  const intradayRun = status?.intradayScan ?? { running: false, tf: null, done: 0, total: 0 };
  const intradayScanning = intradayRun.running;
  const wasIntradayScanning = useRef(intradayScanning);
  const latestDate = status?.latestDate ?? null;
  // Technical rules read the screener's rows (the stock's latest daily metrics), loaded only while there is a rule. The
  // screener is free, so the rules filter on every plan. Each market keeps its own rules (their money values and metrics are
  // that market's), so a switch never reinterprets another market's rules.
  const [ruleDrafts, setRuleDrafts] = useState<MarketRules>(noMarketRules);
  const [rulesOpen, setRulesOpen] = useState(false);
  const rules = ruleDrafts[market];
  const setRules = useCallback((next: readonly ScreenFilter[]) => setRuleDrafts(all => withMarketRules(all, market, next)), [market]);
  const [loadedStocks, setLoadedStocks] = useState<{ market: Market; byCode: Map<string, ScreenerRow> } | null>(null);
  // The previous market's rows stay until the new ones arrive, but never filter the new market's hits.
  const stocks = loadedStocks?.market === market ? loadedStocks.byCode : null;
  const [stocksError, setStocksError] = useState<string | null>(null);
  const [syncsFinished, setSyncsFinished] = useState(0);
  const syncing = status?.sync.running ?? false;
  const wasSyncing = useRef(syncing);
  const wantStocks = rules.length > 0;

  // The scan stores its hits as it ends, so a finished scan is the moment the table has new rows.
  useEffect(() => {
    if (wasScanning.current && !scanning) setScansFinished(n => n + 1);
    wasScanning.current = scanning;
  }, [scanning]);

  // An intraday scan stores its hits as it ends too; a Stop pressed during it is done with.
  useEffect(() => {
    if (wasIntradayScanning.current && !intradayScanning) setIntradayScansFinished(n => n + 1);
    if (!intradayScanning) setStopping(false);
    wasIntradayScanning.current = intradayScanning;
  }, [intradayScanning]);

  // A licence that stops being Pro, a provider without intraday bars or a market other than IDX, on an intraday timeframe,
  // leaves the tab on 1D, so it stays there if Pro, the provider or IDX comes back.
  useEffect(() => {
    if (picked !== tf) { setTf(tf); setScanError(null); }
  }, [picked, tf]);

  // A finished sync may have stored bars, so the stocks' metrics are read again.
  useEffect(() => {
    if (wasSyncing.current && !syncing) setSyncsFinished(n => n + 1);
    wasSyncing.current = syncing;
  }, [syncing]);

  useEffect(() => {
    if (!wantStocks) return;
    let live = true;
    api.listScreener(market).then(
      p => { if (live) { setLoadedStocks({ market, byCode: new Map(p.rows.map(r => [r.code, r])) }); setStocksError(null); } },
      e => { if (live) setStocksError(errorText(e)); },
    );
    return () => { live = false; };
  }, [wantStocks, market, scansFinished, syncsFinished]);

  // Refresh the watchlist whenever the Scanner tab becomes active so stars added on the Chart tab appear immediately.
  useEffect(() => {
    if (!active) return;
    let live = true;
    const read = () => { api.getSettings().then(s => { if (live) setWatchlist(new Set(s.watchlist)); }, () => {}); };
    read();
    const off = api.onOutsideChange(what => { if (what === 'watchlist') read(); });
    return () => { live = false; off(); };
  }, [active]);

  // Persist filters, per-market liquidity floors, and view toggles across reloads.
  useEffect(() => {
    writeStorage(STATE_KEY, JSON.stringify({
      filter: toPresetFilter(filter),
      floors,
      watchlistOnly,
      groupByStock,
      previewOpen,
      filtersCollapsed,
    }));
  }, [filter, floors, watchlistOnly, groupByStock, previewOpen, filtersCollapsed]);

  // Measure the scrollable table viewport for lightweight row virtualization.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const syncHeight = () => setScrollState(s => (s.height === el.clientHeight ? s : { ...s, height: el.clientHeight || 600 }));
    syncHeight();
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  const handleTableScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const top = scrollRef.current?.scrollTop ?? 0;
      setScrollState(s => (s.top === top ? s : { ...s, top }));
    });
  }, []);

  // Only an intraday timeframe's list changes when an intraday scan ends.
  const intradayVersion = intraday === null ? 0 : intradayScansFinished;
  useEffect(() => {
    let live = true;   // a response arriving after this effect is cleaned up is for a timeframe, market, scan or licence no longer asked for
    api.listScanner(tf, market).then(
      list => { if (live) { setLoaded({ tf, market, rows: list.rows, scan: list.scan }); setLoadError(null); } },
      e => { if (live) setLoadError(errorText(e)); },
    );
    return () => { live = false; };
  }, [tf, market, scansFinished, intradayVersion, licenseState]);   // the licence decides whether an intraday timeframe may be listed

  // The rows are memoised, so the functions they hold must keep their identity when the parent passes a new `onOpen`.
  const onOpenRef = useRef(onOpen);
  useEffect(() => { onOpenRef.current = onOpen; });
  const openRow = useCallback((r: ScannerRow) => {
    onOpenRef.current({ code: r.code, tf: r.tf, pending: { name: r.hit.name, startDate: r.startDate, endDate: r.endDate, offsets: pointOffsets(r.hit) } });
  }, []);
  const previewOpenRef = useRef(previewOpen);
  previewOpenRef.current = previewOpen;
  const selectRow = useCallback((key: string, r: ScannerRow) => {
    setSelectedKey(key);
    if (!previewOpenRef.current) openRow(r);
  }, [openRow]);

  const toggleWatch = useCallback((code: string) => {
    setWatchlist(prev => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      api.setWatchlist([...next]).then(s => setWatchlist(new Set(s.watchlist)), () => {});
      return next;
    });
  }, []);

  // Rows of the previous timeframe or market stay in `loaded` until the new ones arrive, but are never shown or exported as the new one's.
  const loading = loaded?.tf !== tf || loaded.market !== market;
  const rows = loaded !== null && !loading ? loaded.rows : NO_ROWS;
  const lastScan = loaded !== null && !loading ? loaded.scan : null;
  // A free licence has no Record column, so a record sort left over from Pro falls back to the default order there.
  const effectiveSort = pro || sort.key !== 'record' ? sort : DEFAULT_SORT;
  const filtered = useMemo(() => {
    const base = filterByRules(filterScanner(rows, marketFilter), rules, stocks);
    const narrowed = filterBySearchAndWatchlist(base, deferredQuery, watchlistOnly, watchlist);
    return sortScanner(narrowed, effectiveSort, summary);
  }, [rows, marketFilter, rules, stocks, deferredQuery, watchlistOnly, watchlist, effectiveSort, summary]);
  const closePreview = useCallback(() => setPreviewOpen(false), []);
  const displayed = useMemo(() => groupRowsByStock(filtered, groupByStock), [filtered, groupByStock]);
  const displayedKeys = useMemo(() => displayed.map(({ row: r }) => `${r.code}:${hitKey(r.hit)}`), [displayed]);

  // Keep the selected row valid while Preview is open; auto-select the first row if none is selected.
  const selectedIndex = useMemo(() => {
    if (displayed.length === 0) return -1;
    if (selectedKey !== null) {
      const idx = displayedKeys.indexOf(selectedKey);
      if (idx >= 0) return idx;
    }
    return previewOpen ? 0 : -1;
  }, [displayed.length, displayedKeys, selectedKey, previewOpen]);
  const selectedRow = selectedIndex >= 0 ? displayed[selectedIndex].row : null;
  const activeKey = selectedIndex >= 0 ? displayedKeys[selectedIndex] : null;

  // Virtualized window over `displayed`: only ~30-45 DOM rows render even with 2,000+ hits.
  const startIdx = Math.max(0, Math.floor(scrollState.top / ROW_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(displayed.length, Math.ceil((scrollState.top + scrollState.height) / ROW_HEIGHT) + OVERSCAN);
  const topPad = startIdx * ROW_HEIGHT;
  const bottomPad = Math.max(0, (displayed.length - endIdx) * ROW_HEIGHT);
  const colSpan = columns.length + 1;

  const body = useMemo(() => displayed.slice(startIdx, endIdx).map(({ row: r, extraCount, otherNames }, i) => {
    const key = displayedKeys[startIdx + i];
    return (
      <HitRow key={key} rowKey={key} r={r} selected={key === activeKey} extraCount={extraCount} otherNames={otherNames}
        market={market} onSelect={selectRow} onOpen={openRow} showRecord={pro} summary={summary} />
    );
  }), [displayed, displayedKeys, startIdx, endIdx, activeKey, market, selectRow, openRow, pro, summary]);

  // Keyboard triage: ↑/↓ moves selection & scrolls into view, W stars/unstars Watchlist, Enter opens the full Chart.
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (displayed.length === 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const next = selectedIndex < 0 ? (delta > 0 ? 0 : displayed.length - 1) : Math.max(0, Math.min(displayed.length - 1, selectedIndex + delta));
      setSelectedKey(displayedKeys[next]);
      const el = scrollRef.current;
      if (el) {
        const rowTop = next * ROW_HEIGHT;
        const rowBottom = rowTop + ROW_HEIGHT;
        const headerH = 34;
        if (rowTop < el.scrollTop) el.scrollTop = rowTop;
        else if (rowBottom > el.scrollTop + el.clientHeight - headerH) el.scrollTop = rowBottom - el.clientHeight + headerH;
      }
    } else if ((e.key === 'w' || e.key === 'W') && !e.ctrlKey && !e.metaKey && !e.altKey && selectedRow) {
      e.preventDefault();
      toggleWatch(selectedRow.code);
    } else if (e.key === 'Enter' && tag !== 'BUTTON' && selectedRow) {
      e.preventDefault();
      openRow(selectedRow);
    }
  }, [displayed, displayedKeys, selectedIndex, selectedRow, toggleWatch, openRow]);

  function toggleKind(kind: PatternKind) {
    setFilter(f => ({
      ...f, kinds: toggled(SCANNER_KINDS, f.kinds, kind),
      // A name of a kind that is switched off has left the list, so it must not keep filtering unseen.
      names: f.kinds.includes(kind) ? f.names.filter(n => !PATTERN_NAMES[kind].includes(n)) : f.names,
    }));
  }

  function toggleTrendDir(dir: TrendDir) {
    setFilter(f => {
      const next = toggled(SCANNER_TREND_DIRS, f.trendDirs ?? SCANNER_TREND_DIRS, dir);
      if (next.length === SCANNER_TREND_DIRS.length) {
        const { trendDirs: _, ...rest } = f;
        return rest;
      }
      return { ...f, trendDirs: next };
    });
  }

  function changeTrendStructure(value: string) {
    setFilter(f => {
      if (value === 'any') {
        const { trendStructure: _, ...rest } = f;
        return rest;
      }
      const match = SCANNER_TREND_STRUCTURES.find(s => s === value);
      return match ? { ...f, trendStructure: match } : f;
    });
  }

  function toggleWithTrend() {
    setFilter(f => {
      if (f.withTrend === true) {
        const { withTrend: _, ...rest } = f;
        return rest;
      }
      return { ...f, withTrend: true };
    });
  }

  function changeChannelZone(value: string) {
    setFilter(f => {
      if (value === 'any') {
        const { channelZone: _, ...rest } = f;
        return rest;
      }
      const match = SCANNER_CHANNEL_ZONES.find(z => z === value);
      return match ? { ...f, channelZone: match } : f;
    });
  }

  function changeMinRR(text: string) {
    setRrText(text);
    const value = parseMinRR(text);
    if (value === null) return;
    setFilter(f => {
      if (value === 0) {
        const { minRR: _, ...rest } = f;
        return rest;
      }
      return { ...f, minRR: value };
    });
  }
  const rrInvalid = parseMinRR(rrText) === null;

  function changeMarket(m: Market) {
    setChosen(m);
    writeStorage(MARKET_KEY, m);
  }

  function sortBy(key: SortKey) {
    setSort(s => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: TEXT_KEYS.includes(key) ? 'asc' : 'desc' }));
  }

  /** Applies a preset's view, or with none puts back what an earlier one changed. */
  function changeView(view: PresetView | undefined) {
    if (view === undefined && viewBefore.current === null) return;
    const { next, before } = applyPresetView(
      { idxFloor: floors.IDX, intradayFloor: intradayAvg.value, groupByStock, sort }, viewBefore.current, view,
    );
    viewBefore.current = before;
    setFloors(f => ({ ...f, IDX: next.idxFloor }));
    setAvgTexts(t => withAvgText(t, 'IDX', floorTextFor('IDX', next.idxFloor)));
    setIntradayAvg({ text: floorTextFor('IDX', next.intradayFloor), value: next.intradayFloor });
    setGroupByStock(next.groupByStock);
    setSort(next.sort);
  }

  function resetFilters() {
    changeView(undefined);
    setFilter(DEFAULT_SCANNER_FILTER);
    setRules([]);
    setQuery('');
    setWatchlistOnly(false);
    setGroupByStock(false);
    // Only the box shown goes back to its default; the other markets' boxes, and the other group's, keep what they hold.
    if (intraday !== null) setIntradayAvg(intradayAvgBox());
    else {
      setAvgTexts(t => withAvgText(t, market, defaultAvgText(market)));
      setFloors(f => ({ ...f, [market]: DEFAULT_MIN_AVG_VALUE[market] }));
    }
    setVolText('');
    setRrText('');
  }

  function selectPreset(preset: ScannerPreset) {
    const next = applyPreset(filter, preset.filter);
    changeView(preset.view);
    setFilter(next);
    setVolText(next.minVolRatio > 0 ? String(next.minVolRatio) : '');
    setRrText(next.minRR && next.minRR > 0 ? String(next.minRR) : '');
  }

  function copyTickers() {
    const unique = [...new Set(displayed.map(d => d.row.code))];
    if (unique.length === 0) return;
    navigator.clipboard?.writeText(unique.join(', ')).then(() => {
      setCopiedCount(unique.length);
      setTimeout(() => setCopiedCount(c => (c === unique.length ? null : c)), 1800);
    }, () => {});
  }

  function saveCurrentPreset() {
    const trimmed = presetName.trim().slice(0, 40);
    if (!trimmed) return;
    const preset: ScannerPreset = {
      id: `custom-${Date.now()}`,
      name: trimmed,
      description: 'Saved Scanner preset',
      filter: toPresetFilter(filter),
    };
    const next = [...savedPresets, preset].slice(0, 20);
    setSavedPresets(next);
    writeStorage(PRESETS_KEY, JSON.stringify(next));
    setPresetName('');
    setSavingPreset(false);
  }

  function deleteSavedPreset(id: string) {
    const next = savedPresets.filter(p => p.id !== id);
    setSavedPresets(next);
    writeStorage(PRESETS_KEY, JSON.stringify(next));
  }

  function changeAvgValue(text: string) {
    const value = parseMinAvgValue(text, market);
    if (intraday !== null) {
      setIntradayAvg(a => ({ text, value: value ?? a.value }));
      return;
    }
    setAvgTexts(t => withAvgText(t, market, text));
    if (value !== null) setFloors(f => ({ ...f, [market]: value }));
  }
  const avgInvalid = parseMinAvgValue(avgText, market) === null;
  const [unitPrefix, unitSuffix] = moneyUnit(market).split(' ');

  function pickTf(next: ScannerTf) {
    setTf(next);
    if (next !== tf) setScanError(null);
  }

  function startScan() {
    if (intraday === null || startingRef.current || avgInvalid) return;
    startingRef.current = true;
    setStarting(true);
    setScanError(null);
    setStopping(false);
    api.scanIntraday(intraday, marketFilter.minAvgValue).then(
      outcome => { const m = scanOutcomeMessage(outcome); if (m !== null) setScanError(m); },
      e => setScanError(errorText(e)),
    ).finally(() => {
      startingRef.current = false;
      setStarting(false);
      // The list is read again here too: a scan too short for the status to show it running would otherwise not reload it.
      setIntradayScansFinished(n => n + 1);
    });
  }

  function stopScan() {
    setStopping(true);
    // A refused stop leaves the scan running, so Stop is offered again.
    api.stopIntradayScan().catch(e => { setStopping(false); setScanError(errorText(e)); });
  }

  function changeVolRatio(text: string) {
    setVolText(text);
    const value = parseMinVolRatio(text);
    if (value !== null) setFilter(f => ({ ...f, minVolRatio: value }));
  }
  const volInvalid = parseMinVolRatio(volText) === null;

  function exportCsv() {
    if (latestDate === null) return;
    // A canceled save dialog resolves to null: nothing to report.
    api.exportCsv(toCsv(displayed.map(d => d.row)), `idx-scanner-${tf}-${ymdToIso(latestDate)}.csv`).then(
      () => setExportError(null),
      e => setExportError(errorText(e)),
    );
  }

  const allPresets = useMemo(() => [...BUILTIN_SCANNER_PRESETS, ...savedPresets], [savedPresets]);
  const isDefaultMain = isDefaultFilter(marketFilter, tf, market);
  const anyFilterActive = !isDefaultMain || rules.length > 0 || query.trim() !== '' || watchlistOnly || groupByStock;

  const messages = [loadError, exportError, wantStocks ? stocksError : null, scanError].filter(m => m !== null);
  // On an intraday timeframe the summary line speaks for a timeframe never scanned, or one whose results new pattern settings cleared.
  const empty = loading ? (loadError === null ? 'Loading…' : null)
    : wantStocks && stocks === null ? (stocksError === null ? 'Loading…' : null)
    : rows.length === 0 ? (intraday === null ? 'No live pattern hits are stored for this timeframe yet.'
      : lastScan === null || !lastScan.current ? null : 'The last scan found no live hits.')
    : displayed.length === 0 ? (watchlistOnly && watchlist.size === 0 ? 'Your watchlist is empty. Add stocks on the Chart tab first.' : 'No hits match the filters.') : null;
  // On 1D and 1W only a running scan shows, so it can be followed and stopped from there too.
  const controls = scanControls(tf, intradayRun, syncing, !avgInvalid, starting, stopping);

  return (
    <div className="scanner-tab" onKeyDown={handleKeyDown}>
      <div className={`filters${filtersCollapsed ? ' collapsed' : ''}`}>
        <div className="preset-bar" role="group" aria-label="Scanner presets">
          <span className="field-label">Presets</span>
          <button type="button" className="preset-pill" aria-pressed={matchesPreset(filter, toPresetFilter(DEFAULT_SCANNER_FILTER))}
            title="Show all pattern setups with default filters"
            onClick={() => { changeView(undefined); setFilter(f => ({ ...DEFAULT_SCANNER_FILTER, minAvgValue: f.minAvgValue })); setVolText(''); setRrText(''); }}>
            All setups
          </button>
          {allPresets.map(p => {
            const pressed = matchesPreset(filter, p.filter);
            return p.builtin ? (
              <button key={p.id} type="button" className="preset-pill" aria-pressed={pressed} title={p.description} onClick={() => selectPreset(p)}>
                {p.name}
              </button>
            ) : (
              <span key={p.id} className={`preset-pill custom${pressed ? ' active' : ''}`}>
                <button type="button" className="preset-pill-main" aria-pressed={pressed} title={p.description} onClick={() => selectPreset(p)}>{p.name}</button>
                <button type="button" className="preset-pill-x" aria-label={`Delete preset ${p.name}`} title="Delete saved preset" onClick={() => deleteSavedPreset(p.id)}>
                  <CloseIcon size={11} />
                </button>
              </span>
            );
          })}
          {savingPreset ? (
            <form className="preset-save-form" onSubmit={e => { e.preventDefault(); saveCurrentPreset(); }}>
              <input type="text" value={presetName} maxLength={40} placeholder="Preset name…" aria-label="Preset name" autoFocus
                onChange={e => setPresetName(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { setSavingPreset(false); setPresetName(''); } }} />
              <button type="submit" className="preset-save-ok" disabled={presetName.trim() === ''}>Save</button>
              <button type="button" className="preset-save-cancel" onClick={() => { setSavingPreset(false); setPresetName(''); }}>Cancel</button>
            </form>
          ) : (
            <button type="button" className="preset-add-btn" title="Save current filters as a reusable preset"
              onClick={() => setSavingPreset(true)}>
              <PlusIcon size={12} />Save preset
            </button>
          )}
          <button type="button" className="filters-collapse-btn" aria-expanded={!filtersCollapsed}
            title={filtersCollapsed ? 'Expand filter controls' : 'Collapse filter controls for more table space'}
            onClick={() => setFiltersCollapsed(c => !c)}>
            <span>{filtersCollapsed ? 'Show filters' : 'Hide filters'}</span>
            <ChevronDownIcon size={13} />
          </button>
        </div>
        {!filtersCollapsed && <>
        <div className="filter-row">
          {multiMarket && (
            <div className="filter-group">
              <span className="field-label">Market</span>
              <div className="seg" role="group" aria-label="Market">
                {MARKETS.map(m => (
                  <button key={m} type="button" aria-pressed={market === m} onClick={() => changeMarket(m)}>{MARKET_LABEL[m]}</button>
                ))}
              </div>
            </div>
          )}
          <div className="filter-group">
            <span className="field-label">Timeframe</span>
            <div className="seg" role="group" aria-label="Timeframe">
              {TIMEFRAMES.map(t => {
                // On a market other than IDX an intraday button is off: intraday scans cover IDX stocks only. On IDX, as on the
                // chart: without Pro it shows the lock and opens Settings; with Pro but a provider without intraday bars it is
                // off (still pressed if it was the timeframe shown).
                const notIdx = isScanIntradayTf(t) && market !== 'IDX';
                const locked = isScanIntradayTf(t) && !notIdx && !pro;
                const off = isScanIntradayTf(t) && !locked && (notIdx || !canIntraday);
                return (
                  <button key={t} type="button"
                    title={notIdx ? INTRADAY_SCAN_IDX_ONLY_TITLE : locked ? INTRADAY_SCAN_LOCKED_TITLE : off ? INTRADAY_PROVIDER_TITLE : undefined}
                    aria-pressed={tf === t} disabled={off} onClick={() => (locked ? onUnlock() : pickTf(t))}>
                    {TF_LABEL[t]}{locked && <LockIcon size={12} />}
                  </button>
                );
              })}
            </div>
            {installMessage !== null && market === 'IDX' && (
              <span className="scanner-hint" data-testid="pro-research-install" role="status">{installMessage}</span>
            )}
            {controls !== null && <>
              {controls.scan !== null && (
                <button type="button" className="btn" disabled={controls.scan.disabled} title={controls.scan.title} onClick={startScan}>{controls.scan.label}</button>
              )}
              {controls.stop !== null && <button type="button" className="btn" disabled={controls.stop.disabled} onClick={stopScan}>{controls.stop.label}</button>}
              {controls.progress !== null && <span className="scan-progress" data-testid="scan-progress" role="status">{controls.progress}</span>}
            </>}
          </div>
          <Chips title="Kind" all={SCANNER_KINDS} on={filter.kinds} label={k => KIND_LABELS[k]} onToggle={toggleKind} />
          <Chips title="Bias" all={SCANNER_BIASES} on={filter.biases} label={v => humanName(v)} onToggle={b => setFilter(f => ({ ...f, biases: toggled(SCANNER_BIASES, f.biases, b) }))} />
          <Chips title="Status" all={SCANNER_STATUSES} on={filter.statuses} label={v => humanName(v)} onToggle={st => setFilter(f => ({ ...f, statuses: toggled(SCANNER_STATUSES, f.statuses, st) }))} />
        </div>
        <div className="filter-row">
          <div className="filter-group">
            <span className="field-label">Patterns</span>
            <PatternPicker kinds={filter.kinds} names={filter.names} onChange={names => setFilter(f => ({ ...f, names }))} />
          </div>
          <div className="filter-group">
            <span className="field-label">Confluence</span>
            <select value={filter.confluence} aria-label="Confluence" onChange={e => {
              const mode = CONFLUENCE_MODES.find(m => m.value === e.target.value);
              if (mode) setFilter(f => ({ ...f, confluence: mode.value }));
            }}>
              {CONFLUENCE_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </div>
          <div className="filter-group">
            <span className="field-label" title={TREND_TITLE}>Trend</span>
            <div className="chips" role="group" aria-label="Trend">
              {SCANNER_TREND_DIRS.map(d => (
                <button key={d} type="button" className={`chip chip-${d}`} aria-pressed={(filter.trendDirs ?? SCANNER_TREND_DIRS).includes(d)}
                  onClick={() => toggleTrendDir(d)}>{TREND_DIR_LABELS[d]}</button>
              ))}
            </div>
            <button type="button" className="scanner-pill-toggle" aria-pressed={filter.withTrend === true}
              title="Only show setups aligned with the 60D trend (Bullish + Uptrend or Bearish + Downtrend)"
              onClick={toggleWithTrend}>
              With trend
            </button>
          </div>
          <div className="filter-group">
            <span className="field-label" title={CHANNEL_ZONE_TITLE}>Zone</span>
            <select value={filter.channelZone ?? 'any'} aria-label="Channel position" title={CHANNEL_ZONE_TITLE}
              onChange={e => changeChannelZone(e.target.value)}>
              <option value="any">Any zone</option>
              {SCANNER_CHANNEL_ZONES.map(z => <option key={z} value={z}>{CHANNEL_ZONE_LABELS[z]}</option>)}
            </select>
          </div>
          <div className="filter-group">
            <span className="field-label" title={TRENDLINE_TITLE}>Trendlines</span>
            <select value={filter.trendStructure ?? 'any'} aria-label="Trendline structure" title={TRENDLINE_TITLE}
              onChange={e => changeTrendStructure(e.target.value)}>
              <option value="any">Any structure</option>
              {SCANNER_TREND_STRUCTURES.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>
        <div className="filter-row">
          <div className="filter-group">
            <span className="field-label">Min score</span>
            <label className="score">
              <input type="range" min={0} max={1} step={0.05} value={filter.minScore} aria-label="Min score"
                onChange={e => setFilter(f => ({ ...f, minScore: Number(e.target.value) }))} />
              <span className="score-value">{filter.minScore === 0 ? 'Any' : filter.minScore.toFixed(2)}</span>
            </label>
          </div>
          <div className="filter-group scanner-rr">
            <span className="field-label" title={RR_TITLE}>Min R:R ≥</span>
            <span className="input-affix">
              <input type="text" inputMode="decimal" aria-label="Minimum Risk:Reward ratio" aria-invalid={rrInvalid} value={rrText}
                placeholder="any" title="e.g. 2 finds setups with at least 2.0R upside vs risk" onChange={e => changeMinRR(e.target.value)} />
              <span>R</span>
            </span>
            {rrInvalid && <span className="scanner-hint" role="status">{RR_HINT}</span>}
          </div>
          <div className="filter-group scanner-vol">
            <span className="field-label" title={VOL_RATIO_TITLE}>Vol vs 20d ≥</span>
            <span className="input-affix">
              <input type="text" inputMode="decimal" aria-label="Min. volume vs 20-day average" aria-invalid={volInvalid} value={volText}
                placeholder="any" data-testid="scanner-min-vol" title={`${SPIKE_RATIO} finds fresh volume spikes`} onChange={e => changeVolRatio(e.target.value)} />
              <span>×</span>
            </span>
            {volInvalid && <span className="scanner-hint" role="status">{VOL_RATIO_HINT}</span>}
          </div>
          {/* Text, not type=number: a number box reports half-typed or invalid input as empty, which would read as no floor. */}
          <div className="filter-group scanner-avg">
            <span className="field-label" title={AVG_VALUE_TITLE}>Avg value 20d ≥</span>
            <span className="input-affix">
              <span>{unitPrefix}</span>
              <input type="text" inputMode="decimal" aria-label={`Min. avg. traded value (${moneyUnit(market)})`} aria-invalid={avgInvalid} value={avgText}
                placeholder="any" onChange={e => changeAvgValue(e.target.value)} />
              <span>{unitSuffix}</span>
            </span>
            {avgInvalid && <span className="scanner-hint" role="status">{avgValueHint(market)}</span>}
          </div>
          <div className="filter-group">
            <span className="field-label" title={RULES_TITLE}>Rules</span>
            <RulesPicker rules={rules} market={market} open={rulesOpen} onOpenChange={setRulesOpen} onChange={setRules} />
          </div>
        </div>
        <RuleChips rules={rules} market={market} onEdit={() => setRulesOpen(true)} onChange={setRules} />
        </>}
      </div>
      {messages.length > 0 && (
        <div className="messages">{messages.map((m, i) => <div key={i}>{m}</div>)}</div>
      )}
      {intraday !== null && !loading && (
        <div className="scanner-scan-summary" data-testid="scan-summary">{scanSummary(intraday, lastScan, marketFilter.minAvgValue, new Date())}</div>
      )}
      <div className="scanner-summary">
        <span className="scanner-count" data-testid="scanner-count">
          <b>{displayed.length.toLocaleString('en-US')}</b>
          {groupByStock
            ? ` ${displayed.length === 1 ? 'stock' : 'stocks'} (${filtered.length.toLocaleString('en-US')} of ${rows.length.toLocaleString('en-US')} hits)`
            : ` of ${rows.length.toLocaleString('en-US')} live hits`}
        </span>
        <span className="scanner-summary-sep" aria-hidden="true" />
        <div className="scanner-quick-tools">
          <div className="scanner-search">
            <SearchIcon size={13} />
            <input type="text" value={query} placeholder="Filter ticker or name…" aria-label="Filter ticker or company name"
              onChange={e => setQuery(e.target.value)} />
            {query !== '' && (
              <button type="button" className="scanner-search-clear" aria-label="Clear search" onClick={() => setQuery('')}>
                <CloseIcon size={12} />
              </button>
            )}
          </div>
          <button type="button" className="scanner-toggle" aria-pressed={watchlistOnly}
            title={watchlist.size > 0 ? `Show only stocks in your watchlist (${watchlist.size})` : 'Show only stocks in your watchlist'}
            onClick={() => setWatchlistOnly(v => !v)}>
            <BookmarkIcon size={13} />Watchlist{watchlist.size > 0 ? ` (${watchlist.size})` : ''}
          </button>
          <button type="button" className="scanner-toggle" aria-pressed={groupByStock}
            title="Show only the top-ranked setup per stock and collapse duplicates"
            onClick={() => setGroupByStock(v => !v)}>
            <LayersIcon size={13} />1 per stock
          </button>
          {anyFilterActive && <button type="button" className="link-btn" onClick={resetFilters}>Reset</button>}
        </div>
        <div className="scanner-summary-actions">
          <button type="button" className="scanner-toggle" aria-pressed={previewOpen}
            title="Toggle side-by-side live chart preview (↑/↓ navigate · W watchlist · Enter open)"
            onClick={() => setPreviewOpen(v => !v)}>
            <ChartIcon size={13} />Preview
          </button>
          <button type="button" className="btn" disabled={displayed.length === 0}
            title="Copy unique matching ticker codes to clipboard" onClick={copyTickers}>
            {copiedCount !== null ? `Copied ${copiedCount}` : 'Copy tickers'}
          </button>
          <button type="button" className="btn" disabled={latestDate === null || displayed.length === 0}
            onClick={exportCsv}><DownloadIcon size={14} />Export CSV</button>
        </div>
      </div>
      <div className="scanner-body">
        <div ref={scrollRef} className="scanner-scroll" onScroll={handleTableScroll}>
          <table className="scanner-table" data-testid="scanner-table">
            <thead>
              <tr>
                {columns.map(c => {
                  const sorted = effectiveSort.key === c.key;
                  return (
                    <th key={c.key} className={c.numeric ? 'num' : undefined} title={c.title}
                      aria-sort={sorted ? (effectiveSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                      <button type="button" className={sorted ? 'th-sort sorted' : 'th-sort'} onClick={() => sortBy(c.key)}>
                        {c.label}<span className="sort-arrow" aria-hidden="true">{sorted && effectiveSort.dir === 'asc' ? '▲' : '▼'}</span>
                      </button>
                    </th>
                  );
                })}
                <th className="scanner-confluence">Confluence</th>
              </tr>
            </thead>
            <tbody>
              {topPad > 0 && <tr aria-hidden="true" className="virtual-spacer"><td colSpan={colSpan} style={{ height: topPad }} /></tr>}
              {body}
              {bottomPad > 0 && <tr aria-hidden="true" className="virtual-spacer"><td colSpan={colSpan} style={{ height: bottomPad }} /></tr>}
            </tbody>
          </table>
          {empty !== null && <p className="scanner-empty">{empty}</p>}
        </div>
        {previewOpen && (
          <ScannerPreview
            row={selectedRow}
            market={market}
            watched={selectedRow !== null && watchlist.has(selectedRow.code)}
            onToggleWatch={toggleWatch}
            onOpen={openRow}
            onClose={closePreview}
          />
        )}
      </div>
    </div>
  );
});
