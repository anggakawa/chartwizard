// The stock screener: preset and saved screens on the left, the stocks that pass the chosen screen on the right. Every
// screen can be edited (rules, columns, sort) and saved as the user's own. Clicking a row opens its chart.
// With US or crypto tickers stored it also switches between the IDX, US and crypto universes, each with its own presets,
// saved screens, benchmark and money unit.
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AppStatus, ChartTf } from '../../shared/ipc';
import { wibHhMm } from '../../shared/live';
import { isMarket, MARKET_LABEL, MARKETS, type Market } from '../../shared/markets';
import { providerInfo } from '../../shared/providers';
import { DEFAULT_MIN_AVG_VALUE } from '../../shared/scanner-filter';
import { screenMarket, withMarket, type MetricKey, type Screen, type ScreenerPayload, type ScreenerRow } from '../../shared/screener';
import { api } from '../api';
import { ChecklistPicker } from '../ChecklistPicker';
import { errorText, ymdToIso } from '../format';
import {
  BookmarkIcon, BuildingIcon, CoinsIcon, ColumnsIcon, DownloadIcon, FlameIcon, PencilIcon, PlusIcon, TagIcon, TrashIcon, TrendIcon,
} from '../icons';
import { readStorage, writeStorage } from '../storage';
import { fmtMetric, metricMeta, metricOptions, screenerMetricsVersion, subscribeScreenerMetrics, type MarketMetricMeta } from './metrics-meta';
import { RuleList } from './RuleList';
import { DEFAULT_COLUMNS_BY_MARKET, presetCategoriesFor, presetsFor, presetsVersion, subscribePresets, type PresetCategory } from './presets';
import {
  brokersFootnote, flowFootnote, runScreen, sameScreen, screenCsv, screenerVersion, usesBrokers, usesFlow, usesFundamentals,
} from './screen';
import './screener.css';

type Props = {
  status: AppStatus | null; onOpen(r: { code: string; tf: ChartTf }): void;
  /** Whether US or crypto tickers are stored: only then are the market buttons shown. */
  multiMarket: boolean;
  /** Whether this tab is currently visible; hidden tabs defer post-sync reloads until focused. */
  active?: boolean;
};
type Kind = 'preset' | 'saved' | 'new';

/** Where the chosen market is kept. */
const MARKET_KEY = 'idx-chart.screener.market';

const CATEGORY_ICONS: Record<PresetCategory['icon'], typeof FlameIcon> = {
  flame: FlameIcon, trend: TrendIcon, tag: TagIcon, coins: CoinsIcon, building: BuildingIcon,
};
/** What Create screener starts from in `market`: its liquidity floor and its default columns. */
const newScreen = (market: Market): Screen => ({
  id: 'new', name: 'New screener', description: '', filters: [{ metric: 'avgValue20', op: 'gte', value: DEFAULT_MIN_AVG_VALUE[market] }],
  sort: { key: 'avgValue20', dir: 'desc' }, columns: [...DEFAULT_COLUMNS_BY_MARKET[market]],
});
/** A first click on a column sorts biggest first, except the code, which sorts A to Z. */
const firstDir = (key: MetricKey | 'code'): 'asc' | 'desc' => (key === 'code' ? 'asc' : 'desc');

const copy = (s: Screen): Screen => ({ ...s, filters: s.filters.map(f => ({ ...f })), sort: { ...s.sort }, columns: [...s.columns] });
const newId = (): string => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NO_ROWS: readonly ScreenerRow[] = [];
const SC_ROW_HEIGHT = 31;
const SC_OVERSCAN = 15;

/** One table row; memoised so a status push renders none of the rows. */
const Row = memo(function Row({ r, columns, market, meta, onOpen }: { r: ScreenerRow; columns: readonly MetricKey[]; market: Market; meta: MarketMetricMeta; onOpen(code: string): void }) {
  return (
    <tr tabIndex={0} onClick={() => onOpen(r.code)} onKeyDown={e => { if (e.key === 'Enter') onOpen(r.code); }}>
      <td className="sc-symbol" title={[r.name, r.sector, r.industry].filter(Boolean).join(' · ')}>
        <span className="sc-code">{r.code}</span><span className="sc-name">{r.name}</span>
      </td>
      {columns.map(k => {
        const v = r.metrics[k] ?? null;
        const tone = meta[k]?.format === 'pct' && v !== null && v !== 0 ? (v > 0 ? ' up' : ' down') : '';
        return <td key={k} className={`num${tone}`}>{fmtMetric(k, v, market)}</td>;
      })}
      <td className="sc-fill" />
    </tr>
  );
});

export const ScreenerTab = memo(function ScreenerTab({ status, onOpen, multiMarket, active = true }: Props) {
  const [chosen, setChosen] = useState<Market>(() => { const m = readStorage(MARKET_KEY); return isMarket(m) ? m : 'IDX'; });
  // The tickers load after the tab mounts, so the remembered market applies only once there is more than IDX to choose from.
  const market: Market = multiMarket ? chosen : 'IDX';
  const presetRev = useSyncExternalStore(subscribePresets, presetsVersion);
  const metricRev = useSyncExternalStore(subscribeScreenerMetrics, screenerMetricsVersion);
  const categories = useMemo(() => presetCategoriesFor(market), [market, presetRev]);
  // The previous market's rows stay until the new ones arrive, but are never screened as the new market's.
  const [loaded, setLoaded] = useState<{ market: Market; payload: ScreenerPayload } | null>(null);
  const payload = loaded?.market === market ? loaded.payload : null;
  const [loadError, setLoadError] = useState<string | null>(null);
  // Every market's saved screens; the sidebar lists the current market's.
  const [saved, setSaved] = useState<Screen[]>([]);
  const [side, setSide] = useState<'preset' | 'saved'>('preset');
  // Every market lists Popular first, so the open categories carry over a switch of market.
  const [openCats, setOpenCats] = useState<string[]>([categories[0].id]);
  const [base, setBase] = useState<{ kind: Kind; screen: Screen }>(() => ({ kind: 'preset', screen: presetsFor(market)[0] }));
  const [work, setWork] = useState<Screen>(() => copy(presetsFor(market)[0]));
  const [editing, setEditing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [syncsFinished, setSyncsFinished] = useState(0);
  const syncing = status?.sync.running ?? false;
  const wasSyncing = useRef(syncing);
  const latestDate = status?.latestDate ?? null;
  // Exact foreign flow and broker metrics change without a sync: an Arthara run or fetch, or a new flow mode.
  const artharaVersion = screenerVersion(status);

  // A finished sync may have stored bars or a company snapshot.
  useEffect(() => {
    if (wasSyncing.current && !syncing) setSyncsFinished(n => n + 1);
    wasSyncing.current = syncing;
  }, [syncing]);

  const fetchedKeyRef = useRef<string | null>(null);
  const fetchKey = `${market}|${latestDate ?? ''}|${syncsFinished}|${artharaVersion}|${metricRev}`;
  useEffect(() => {
    if (!active || fetchedKeyRef.current === fetchKey) return;
    let live = true;   // a response arriving after this effect is cleaned up is for a market or sync no longer shown
    api.listScreener(market).then(
      p => { if (live) { fetchedKeyRef.current = fetchKey; setLoaded({ market, payload: p }); setLoadError(null); } },
      e => { if (live) setLoadError(errorText(e)); },
    );
    return () => { live = false; };
  }, [active, market, fetchKey]);

  useEffect(() => {
    const read = () => { api.getSavedScreens().then(setSaved, e => setActionError(errorText(e))); };
    read();
    return api.onOutsideChange(what => { if (what === 'screens') read(); });
  }, []);

  const onOpenRef = useRef(onOpen);
  useEffect(() => { onOpenRef.current = onOpen; });
  const openCode = useCallback((code: string) => onOpenRef.current({ code, tf: 'D' }), []);

  const rows = payload?.rows ?? NO_ROWS;
  // Filter/sort only when rows, filters, or sort change — editing Name/Description skips full re-screening.
  const shown = useMemo(
    () => runScreen(rows, { ...work, filters: work.filters, sort: work.sort }),
    [rows, work.filters, work.sort],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollState, setScrollState] = useState({ top: 0, height: 700 });
  const scrollRaf = useRef<number | null>(null);
  const onTableScroll = useCallback(() => {
    if (scrollRaf.current !== null) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = null;
      const el = scrollRef.current;
      if (el) setScrollState({ top: el.scrollTop, height: el.clientHeight || 700 });
    });
  }, []);
  useEffect(() => () => { if (scrollRaf.current !== null) cancelAnimationFrame(scrollRaf.current); }, []);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setScrollState(prev => (prev.height === (el.clientHeight || 700) ? prev : { top: el.scrollTop, height: el.clientHeight || 700 }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const startIdx = Math.max(0, Math.floor(scrollState.top / SC_ROW_HEIGHT) - SC_OVERSCAN);
  const endIdx = Math.min(shown.length, Math.ceil((scrollState.top + scrollState.height) / SC_ROW_HEIGHT) + SC_OVERSCAN);
  const topPad = startIdx * SC_ROW_HEIGHT;
  const bottomPad = Math.max(0, (shown.length - endIdx) * SC_ROW_HEIGHT);
  const colSpan = work.columns.length + 2;
  const meta = useMemo(() => metricMeta(market), [market, metricRev]);
  const visibleRows = useMemo(
    () => shown.slice(startIdx, endIdx).map(r => <Row key={r.code} r={r} columns={work.columns} market={market} meta={meta} onOpen={openCode} />),
    [shown, startIdx, endIdx, work.columns, market, meta, openCode],
  );
  const dirty = useMemo(() => base.kind === 'new' || !sameScreen(work, base.screen), [base, work]);
  const mine = useMemo(() => saved.filter(s => screenMarket(s) === market), [saved, market]);
  const metricGroups = useMemo(
    () => metricOptions(market).map(o => ({ title: o.group, items: o.keys.map(k => ({ value: k, label: meta[k]?.label ?? k, title: meta[k]?.help })) })),
    [market, meta, metricRev],
  );

  function select(kind: Kind, screen: Screen) {
    setBase({ kind, screen });
    setWork(copy(screen));
    setEditing(kind === 'new');
    setActionError(null);
  }

  // Another market (a button, or the tickers arriving with a remembered market) has its own screens: open its first preset.
  const [screenedMarket, setScreenedMarket] = useState(market);
  if (market !== screenedMarket) {
    setScreenedMarket(market);
    select('preset', presetsFor(market)[0]);
  }

  function changeMarket(m: Market) {
    setChosen(m);
    writeStorage(MARKET_KEY, m);
  }

  // Preserve untouched field references (`filters`, `sort`, `columns`) so editing Name/Description does not bypass Row memo.
  const update = useCallback((change: (s: Screen) => Screen) => setWork(change), []);

  function sortBy(key: MetricKey | 'code') {
    update(s => ({ ...s, sort: s.sort.key === key ? { key, dir: s.sort.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: firstDir(key) } }));
  }

  function toggleColumn(key: string) {
    const k = key as MetricKey;
    update(s => ({ ...s, columns: s.columns.includes(k) ? s.columns.filter(c => c !== k) : [...s.columns, k] }));
  }

  /** Stores `next` (every market's screens) and opens `picked`, one of them. */
  async function persist(next: Screen[], picked: Screen) {
    try {
      const stored = await api.setSavedScreens(next);
      setSaved(stored);
      const kept = stored.find(s => s.id === picked.id) ?? picked;
      setBase({ kind: 'saved', screen: kept });
      setWork(copy(kept));
      setSide('saved');
      setEditing(false);
      setActionError(null);
    } catch (e) {
      setActionError(errorText(e));
    }
  }

  function saveAsNew() {
    const name = work.name.trim() === '' ? 'My screener' : work.name.trim();
    const taken = new Set(mine.map(s => s.name));
    const unique = !taken.has(name) ? name : `${name} (${[...Array(99).keys()].map(i => i + 2).find(i => !taken.has(`${name} (${i})`))})`;
    const screen = withMarket({ ...copy(work), id: newId(), name: unique }, market);
    void persist([...saved, screen], screen);
  }

  function saveChanges() {
    if (base.kind !== 'saved') return;
    const screen = withMarket({ ...copy(work), id: base.screen.id, name: work.name.trim() || base.screen.name }, market);
    void persist(saved.map(s => (s.id === screen.id ? screen : s)), screen);
  }

  async function deleteSaved() {
    if (base.kind !== 'saved' || !window.confirm(`Delete the screen “${base.screen.name}”?`)) return;
    try {
      setSaved(await api.setSavedScreens(saved.filter(s => s.id !== base.screen.id)));
      select('preset', presetsFor(market)[0]);
    } catch (e) {
      setActionError(errorText(e));
    }
  }

  function exportCsv() {
    const date = payload?.latestDate;
    const slug = work.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'screen';
    api.exportCsv(screenCsv(shown, work.columns), `idx-screener-${slug}${date ? `-${ymdToIso(date)}` : ''}.csv`).then(
      () => setActionError(null),
      e => setActionError(errorText(e)),
    );
  }

  const snapshot = payload?.snapshot ?? null;
  // US and crypto payloads carry no foreign flow (null): it is IDX data.
  const flowNote = payload?.flow ? flowFootnote(usesFlow(work), payload.flow, status?.extraSource) : null;
  const brokersNote = payload?.brokers ? brokersFootnote(usesBrokers(work), payload.brokers, status?.extraSource) : null;
  const provider = status === null ? null : providerInfo(status.provider);
  const noCompanyData = snapshot === null || snapshot.count === 0;
  const empty = payload === null ? (loadError === null ? 'Loading…' : null)
    : rows.length === 0 ? 'No price history yet. Add your data provider\'s API token in Settings and sync to download it.'
    : shown.length > 0 ? null
    : usesFundamentals(work) && noCompanyData
      ? `This screen filters on company data (market cap, EPS, dividend yield), which ${snapshot?.error ? `could not be downloaded: ${snapshot.error}` : 'arrives with the next sync.'}`
    : 'No stocks pass these filters.';

  const isSelected = (kind: Kind, id: string) => base.kind === kind && base.screen.id === id;
  const card = (kind: Kind, s: Screen) => (
    <button key={s.id} type="button" className={isSelected(kind, s.id) ? 'sc-card selected' : 'sc-card'} aria-pressed={isSelected(kind, s.id)}
      onClick={() => select(kind, s)}>
      <span className="sc-card-title">{s.name}</span>
      {s.description !== '' && <span className="sc-card-desc">{s.description}</span>}
    </button>
  );

  return (
    <div className="screener-tab">
      <aside className="sc-side">
        <div className="sc-side-head">
          <h2>Screener</h2>
          <button type="button" className="sc-create" onClick={() => select('new', newScreen(market))}>
            <PlusIcon size={14} />Create screener
          </button>
        </div>
        {multiMarket && (
          <div className="seg sc-market" role="group" aria-label="Market">
            {MARKETS.map(m => (
              <button key={m} type="button" aria-pressed={market === m} onClick={() => changeMarket(m)}>{MARKET_LABEL[m]}</button>
            ))}
          </div>
        )}
        <div className="sc-side-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={side === 'preset'} onClick={() => setSide('preset')}>Preset</button>
          <button type="button" role="tab" aria-selected={side === 'saved'} onClick={() => setSide('saved')}>
            Saved{mine.length > 0 && <span className="sc-count">{mine.length}</span>}
          </button>
        </div>
        <div className="sc-side-list">
          {side === 'preset' ? categories.map(c => {
            const Icon = CATEGORY_ICONS[c.icon];
            const open = openCats.includes(c.id);
            return (
              <section key={c.id} className="sc-cat">
                <button type="button" className="sc-cat-head" aria-expanded={open}
                  onClick={() => setOpenCats(o => (o.includes(c.id) ? o.filter(x => x !== c.id) : [...o, c.id]))}>
                  <span className={`sc-cat-icon cat-${c.id}`}><Icon size={18} /></span>
                  <span className="sc-cat-text"><span className="sc-cat-title">{c.title}</span><span className="sc-cat-sub">{c.subtitle}</span></span>
                  <span className={open ? 'sc-chevron open' : 'sc-chevron'} aria-hidden="true" />
                </button>
                {open && <div className="sc-cards">{c.screens.map(s => card('preset', s))}</div>}
              </section>
            );
          }) : mine.length === 0 ? (
            <div className="sc-side-empty">
              <BookmarkIcon size={22} />
              <p>No saved screens yet.</p>
              <p>Open a preset or create a screener, change its filters or columns, then choose <b>Save as new</b>.</p>
            </div>
          ) : <div className="sc-cards">{mine.map(s => card('saved', s))}</div>}
        </div>
      </aside>

      <div className="sc-main">
        <div className="sc-head">
          <div className="sc-title">
            <h1>{work.name || 'Untitled screen'}</h1>
            <button type="button" className={editing ? 'sc-action pressed' : 'sc-action'} aria-pressed={editing} onClick={() => setEditing(e => !e)}>
              <PencilIcon size={14} />Edit
            </button>
            <span className="sc-symbols"><b>{shown.length.toLocaleString('en-US')}</b> Symbols</span>
          </div>
          <div className="sc-tools">
            {dirty && base.kind !== 'new' && <button type="button" className="link-btn" onClick={() => select(base.kind, base.screen)}>Discard changes</button>}
            {base.kind === 'saved' && dirty && <button type="button" className="btn btn-primary" onClick={saveChanges}>Save</button>}
            {(base.kind !== 'saved' || dirty) && (
              <button type="button" className={base.kind === 'saved' ? 'btn' : 'btn btn-primary'} disabled={!dirty && base.kind === 'preset'}
                title={!dirty && base.kind === 'preset' ? 'Change a filter, column or sort first' : undefined} onClick={saveAsNew}>
                <BookmarkIcon size={14} />Save as new
              </button>
            )}
            <ChecklistPicker label="Metrics" ariaLabel="Columns" icon={<ColumnsIcon size={15} />} align="right" className="sc-metrics"
              checked={work.columns} onToggle={toggleColumn}
              groups={metricGroups}
              head={<>
                <span>{work.columns.length} columns shown</span>
                <button type="button" className="link-btn" onClick={() => update(s => ({ ...s, columns: [...base.screen.columns] }))}>Reset</button>
              </>} />
            <button type="button" className="sc-action" disabled={shown.length === 0} onClick={exportCsv}><DownloadIcon size={14} />Export</button>
            {base.kind === 'saved' && (
              <button type="button" className="sc-action danger" onClick={() => void deleteSaved()} title="Delete this saved screen"><TrashIcon size={14} /></button>
            )}
          </div>
        </div>
        {work.description !== '' && !editing && <p className="sc-desc">{work.description}</p>}

        {editing && (
          <div className="sc-editor">
            <div className="sc-editor-meta">
              <label><span className="field-label">Name</span>
                <input type="text" value={work.name} maxLength={80} onChange={e => update(s => ({ ...s, name: e.target.value }))} /></label>
              <label className="grow"><span className="field-label">Description</span>
                <input type="text" value={work.description} maxLength={200} placeholder="What this screen looks for"
                  onChange={e => update(s => ({ ...s, description: e.target.value }))} /></label>
            </div>
            <span className="field-label">Rules <span className="sc-hint">every rule must pass</span></span>
            <RuleList rules={work.filters} market={market} emptyText="No rules: every stock is listed." onChange={filters => update(s => ({ ...s, filters }))} />
          </div>
        )}

        {(loadError !== null || actionError !== null) && (
          <div className="messages">{[loadError, actionError].filter(Boolean).map((m, i) => <div key={i}>{m}</div>)}</div>
        )}

        <div className="sc-scroll" ref={scrollRef} onScroll={onTableScroll}>
          <table className="sc-table" data-testid="screener-table">
            <thead>
              <tr>
                {[{ key: 'code' as const, label: 'Symbol', title: undefined }, ...work.columns.map(k => ({ key: k, label: meta[k]?.label ?? k, title: meta[k]?.help }))]
                  .map(c => {
                    const sorted = work.sort.key === c.key;
                    return (
                      <th key={c.key} className={c.key === 'code' ? 'sc-symbol' : 'num'} title={c.title}
                        aria-sort={sorted ? (work.sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                        <button type="button" className={sorted ? 'th-sort sorted' : 'th-sort'} onClick={() => sortBy(c.key)}>
                          {c.label}<span className="sort-arrow" aria-hidden="true">{sorted && work.sort.dir === 'asc' ? '▲' : '▼'}</span>
                        </button>
                      </th>
                    );
                  })}
                <th className="sc-fill" />
              </tr>
            </thead>
            <tbody>
              {topPad > 0 && <tr aria-hidden="true" style={{ height: topPad }}><td colSpan={colSpan} style={{ padding: 0, border: 0 }} /></tr>}
              {visibleRows}
              {bottomPad > 0 && <tr aria-hidden="true" style={{ height: bottomPad }}><td colSpan={colSpan} style={{ padding: 0, border: 0 }} /></tr>}
            </tbody>
          </table>
          {empty !== null && <p className="sc-empty">{empty}</p>}
        </div>

        <footer className="sc-foot">
          {payload?.latestDate
            ? `Prices and technicals from your daily history through ${ymdToIso(payload.latestDate)}${market === 'IDX' && status?.live ? `, including live bars as of ${wibHhMm(status.live.asOf)} WIB` : ''}.`
            : 'No price history yet.'}
          {' '}
          {market === 'CC' ? 'Crypto pairs have no market cap, EPS or dividend yield.'
            : provider !== null && !provider.has.fundamentals ?`${provider.name} has no market cap, EPS or dividend yield, so those columns stay blank.`
            : snapshot === null ? 'Market cap, EPS and dividend yield arrive from your data provider with the next sync.'
            : snapshot.error !== null && snapshot.count === 0 ? `Company data could not be downloaded: ${snapshot.error}`
            // Dated 0 after a switch of provider: the rows are the old provider's until the next sync.
            : `Market cap, EPS and dividend yield for ${snapshot.count.toLocaleString('en-US')} stocks${snapshot.date > 0 ? ` (${ymdToIso(snapshot.date)})` : ', refreshed with the next sync'}${snapshot.error ? `; the latest refresh failed: ${snapshot.error}` : ''}. Blank where the provider has none.`}
          {flowNote !== null && ` ${flowNote}`}
          {brokersNote !== null && ` ${brokersNote}`}
        </footer>
      </div>
    </div>
  );
});
