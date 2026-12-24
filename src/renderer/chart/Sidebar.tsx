// The chart tab's sidebar: Apple-style segmented [ Watchlist | Patterns ] switcher (plus optional split view), crisp cards,
// and progressive-disclosure pattern cards that isolate the hovered pattern on the chart.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { TickerItem } from '../../shared/ipc';
import type { WatchQuote } from '../../shared/watch-quote';
import { bareCode, MARKET_LABEL, marketOf } from '../../shared/markets';
import { api } from '../api';
import { pressureOf, useAnyBookPressure, useBookReading } from '../book-feed';
import { errorText, humanName } from '../format';
import { ChevronDownIcon, CloseIcon, Layout2Icon, OrderbookIcon, PlusIcon, SearchIcon } from '../icons';
import { useLiveQuote } from '../live-feed';
import { readStorage, writeStorage } from '../storage';
import { splitFailed, type PatternListItem, type PatternMode, type PatternSort } from './overlays';
import { biasColor } from './theme';
import { nextPressureSort, pressureCells, quoteCells, sortByPressure, sparkPath, withLiveQuote, type PressureSort } from './watch-row';
import { useThemeId } from './useTheme';
import './watch-pressure.css';

export type SidebarTab = 'watchlist' | 'patterns' | 'split';

type Props = {
  code: string; tickers: TickerItem[]; items: PatternListItem[]; selectedKey: string | null;
  onOpen(code: string): void; onSelect(key: string): void; onError(text: string | null): void;
  /** The pattern row under the mouse, null when it leaves: isolates that pattern on the chart and dims others to 15%. */
  onHover(key: string | null): void;
  /** How the chart draws the patterns: as dots with the hovered or selected one in full, or all in full. */
  patternMode: PatternMode; onPatternMode(mode: PatternMode): void;
  /** The list's order: nearest level to the last close first, or the newest first. */
  sort: PatternSort; onSort(sort: PatternSort): void;
  /** Changes when the stored or live bars do, so the watchlist's prices are read again. */
  quotesVersion: string;
  /** Reports the current watchlist order to the chart tab for Alt+[ / Alt+] keyboard stepping. */
  onWatchlistChange?(codes: readonly string[]): void;
  /** Active sidebar view: Watchlist (W), Patterns (P), or Split (both stacked). */
  activeTab?: SidebarTab;
  onActiveTab?(tab: SidebarTab): void;
};

const NO_QUOTES: ReadonlyMap<string, WatchQuote> = new Map();
const SPARK_W = 46;
const SPARK_H = 18;
const PRESSURE_SORT_KEY = 'idx-chart.watch-pressure-sort';
/** How often a list sorted by pressure is ordered again: the readings move every second, the rows should not. */
const RESORT_MS = 5000;
const SORT_TITLES: Record<PressureSort, string> = {
  off: 'Sort by order book pressure', buyers: 'Sorted by pressure, strongest buyers first', sellers: 'Sorted by pressure, strongest sellers first',
};

/** One watchlist row: the code and name, a smooth inline sparkline, right-aligned price + % change, and the order book's pressure. */
const WatchOpen = memo(function WatchOpen({ code, name, quote: stored, showBook, onOpen }: {
  code: string; name: string; quote: WatchQuote | undefined; /** Some row has a pressure, so every row leaves room for it. */ showBook: boolean; onOpen(code: string): void;
}) {
  const liveQuote = useLiveQuote(code);
  const reading = useBookReading(code);
  const pressure = reading?.pressure ?? null;
  const quote = stored && withLiveQuote(stored, liveQuote, Date.now());
  const book = pressure === null ? null : pressureCells(pressure);
  const cells = quote === undefined ? null : quoteCells(quote);
  const path = quote === undefined ? '' : sparkPath(quote.spark, SPARK_W, SPARK_H);
  return (
    <button type="button" className={showBook ? 'watch-open has-book' : 'watch-open'} title={cells?.title} onClick={() => onOpen(code)}>
      <span className="watch-id">
        <span className="watch-code">
          {bareCode(code)}
          {marketOf(code) !== 'IDX' && <span className="watch-market">{MARKET_LABEL[marketOf(code)]}</span>}
        </span>
        <span className="watch-name">{name}</span>
      </span>
      {path === '' ? <span /> : (
        <svg className={`watch-spark tone-${cells?.tone ?? 'flat'}`} width={SPARK_W} height={SPARK_H} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} aria-hidden="true">
          <path d={path} />
        </svg>
      )}
      {cells === null ? showBook && <span /> : (
        <span className="watch-quote" data-testid="watch-quote">
          <span className="watch-last">{cells.last}</span>
          <span className={`watch-chg tone-${cells.tone}`}>{cells.pct}</span>
        </span>
      )}
      {book !== null && (
        <span className={`watch-book tone-${book.tone}`} title={book.title} data-testid="watch-book">
          <span className="watch-book-num">{book.text}</span>
          <span className="watch-book-track"><span style={{ left: `${book.left}%`, width: `${book.width}%` }} /></span>
        </span>
      )}
    </button>
  );
});

/** Human-friendly semantic status label for pattern cards. */
function statusLabel(status: PatternListItem['status']): string {
  if (status === 'breakout') return 'Confirmed';
  return humanName(status);
}

export const Sidebar = memo(function Sidebar({
  code, tickers, items, selectedKey, onOpen, onSelect, onError, onHover, patternMode, onPatternMode, sort, onSort,
  quotesVersion, onWatchlistChange, activeTab = 'patterns', onActiveTab,
}: Props) {
  useThemeId();   // the bias colours come from the theme
  const [localTab, setLocalTab] = useState<SidebarTab>(activeTab);
  const tab = onActiveTab ? activeTab : localTab;
  const setTab = (next: SidebarTab) => {
    if (onActiveTab) onActiveTab(next);
    else setLocalTab(next);
  };
  // null until the stored list has loaded: saving before then would overwrite it.
  const [watch, setWatch] = useState<string[] | null>(null);
  const [watchFilterOpen, setWatchFilterOpen] = useState(false);
  const [watchQuery, setWatchQuery] = useState('');
  const names = useMemo(() => new Map(tickers.map(t => [t.code, t.name])), [tickers]);

  useEffect(() => {
    let live = true;
    const read = () => { api.getSettings().then(s => { if (live) setWatch(s.watchlist); }, e => { if (live) onError(errorText(e)); }); };
    read();
    const off = api.onOutsideChange(what => { if (what === 'watchlist') read(); });
    return () => { live = false; off(); };
  }, [onError]);

  const showBook = useAnyBookPressure();
  const [pressureSort, setPressureSort] = useState<PressureSort>(() => {
    const saved = readStorage(PRESSURE_SORT_KEY);
    return saved === 'buyers' || saved === 'sellers' ? saved : 'off';
  });
  /** The mouse is over the list: rows stay put, so none moves from under a click. */
  const overList = useRef(false);
  const [resort, setResort] = useState(0);
  useEffect(() => {
    if (pressureSort === 'off') return;
    const id = setInterval(() => { if (!overList.current) setResort(n => n + 1); }, RESORT_MS);
    return () => clearInterval(id);
  }, [pressureSort]);
  const ordered = useMemo(
    () => (watch === null ? null : sortByPressure(watch, pressureSort, pressureOf)),
    [watch, pressureSort, resort, showBook],
  );

  useEffect(() => {
    if (ordered !== null) onWatchlistChange?.(ordered);
  }, [ordered, onWatchlistChange]);

  const visibleWatch = useMemo(() => {
    const list = ordered ?? [];
    const q = watchQuery.trim().toLowerCase();
    if (!watchFilterOpen || q === '') return list;
    return list.filter(c => bareCode(c).toLowerCase().includes(q) || (names.get(c) ?? '').toLowerCase().includes(q));
  }, [ordered, watchFilterOpen, watchQuery, names]);

  function save(prev: string[], next: string[]) {
    setWatch(next);
    api.setWatchlist(next).then(
      s => { setWatch(s.watchlist); onError(null); },
      e => { setWatch(prev); onError(errorText(e)); },
    );
  }

  // The prices of the listed codes, read again when the list or the bars change; a failed read leaves the rows without prices.
  const [quotes, setQuotes] = useState<ReadonlyMap<string, WatchQuote>>(NO_QUOTES);
  const watchKey = watch?.join(',') ?? '';
  useEffect(() => {
    if (watchKey === '') { setQuotes(NO_QUOTES); return; }
    let live = true;
    api.getWatchQuotes(watchKey.split(',')).then(qs => { if (live) setQuotes(new Map(qs.map(q => [q.code, q]))); }, () => {});
    return () => { live = false; };
  }, [watchKey, quotesVersion]);

  const watched = watch !== null && watch.includes(code);
  const { active, failed } = splitFailed(items);
  // The failed patterns are folded away; selecting one (from the chart) opens the group so its row shows.
  const [failedOpen, setFailedOpen] = useState(false);
  const showFailed = failedOpen || failed.some(it => it.key === selectedKey);
  const showWatchlist = tab === 'watchlist' || tab === 'split';
  const showPatterns = tab === 'patterns' || tab === 'split';

  const row = (it: PatternListItem) => {
    const hasDetails = it.record !== undefined || it.target !== undefined || it.invalidation !== undefined;
    return (
      <li key={it.key} title={it.tooltip.join('\n')} className={it.key === selectedKey ? 'selected' : undefined}>
        <button type="button" aria-pressed={it.key === selectedKey} onClick={() => onSelect(it.key)}
          onMouseEnter={() => onHover(it.key)} onMouseLeave={() => onHover(null)}
          onFocus={() => onHover(it.key)} onBlur={() => onHover(null)}>
          <span className="pattern-bias" style={{ background: biasColor(it.bias) }} />
          <span className="pattern-head">
            <span className="pattern-title">{it.title}</span>
            <span className={`badge status-${it.status}`}>{statusLabel(it.status)}</span>
          </span>
          <span className="pattern-meta">
            <span className="pattern-date">{it.endDate}</span>
            {it.away !== undefined && <span className="pattern-away" data-testid="pattern-away">{it.away}</span>}
          </span>
          {hasDetails && (
            <span className="pattern-details">
              {it.record !== undefined && <span className="pattern-record" title={it.record.title}>{it.record.text}</span>}
              {(it.target !== undefined || it.invalidation !== undefined) && (
                <span className="pattern-levels">
                  {it.target !== undefined && <span>Target <b>{it.target}</b></span>}
                  {it.invalidation !== undefined && <span>Invalid. <b>{it.invalidation}</b></span>}
                </span>
              )}
            </span>
          )}
        </button>
      </li>
    );
  };

  return (
    <aside className={`sidebar sidebar-mode-${tab}`}>
      <div className="sidebar-switcher" data-testid="sidebar-switcher">
        <div className="seg sidebar-seg" role="tablist" aria-label="Sidebar view">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'watchlist'}
            aria-pressed={tab === 'watchlist'}
            title="Watchlist (W)"
            onClick={() => setTab('watchlist')}
          >
            Watchlist{watch !== null && watch.length > 0 && <span className="seg-count">{watch.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'patterns'}
            aria-pressed={tab === 'patterns'}
            title="Patterns (P)"
            onClick={() => setTab('patterns')}
          >
            Patterns{items.length > 0 && <span className="seg-count">{items.length}</span>}
          </button>
        </div>
        <button
          type="button"
          className="icon-btn sidebar-split-btn"
          aria-pressed={tab === 'split'}
          title={tab === 'split' ? 'Single list view' : 'Split view: show Watchlist and Patterns together'}
          aria-label="Split sidebar view"
          onClick={() => setTab(tab === 'split' ? 'patterns' : 'split')}
        >
          <Layout2Icon size={14} />
        </button>
      </div>

      {showWatchlist && (
        <section className={`watchlist${tab === 'watchlist' ? ' is-full' : ''}`} data-testid="watchlist">
          <div className="panel-head">
            <span className="panel-title">Watchlist</span>
            {watch !== null && watch.length > 1 && (
              <button type="button" className={`icon-btn watch-sort sort-${pressureSort}`} aria-pressed={pressureSort !== 'off'} data-testid="watch-sort"
                title={SORT_TITLES[pressureSort]} aria-label={SORT_TITLES[pressureSort]}
                onClick={() => { const next = nextPressureSort(pressureSort); setPressureSort(next); writeStorage(PRESSURE_SORT_KEY, next); }}
              ><OrderbookIcon size={14} /></button>
            )}
            {watch !== null && watch.length > 0 && (
              <button type="button" className="icon-btn" aria-pressed={watchFilterOpen}
                title="Filter watchlist (Alt+[ / Alt+] to step symbols)" aria-label="Filter watchlist"
                onClick={() => { setWatchFilterOpen(o => !o); setWatchQuery(''); }}><SearchIcon size={14} /></button>
            )}
            <button type="button" className="icon-btn" disabled={watch === null || watched}
              title={watched ? `${code} is in the watchlist` : `Add ${code} to the watchlist`} aria-label={`Add ${code} to the watchlist`}
              onClick={() => watch && save(watch, [...watch, code])}><PlusIcon size={15} /></button>
          </div>
          {watchFilterOpen && (
            <div className="watch-filter-bar">
              <SearchIcon size={13} />
              <input type="search" placeholder="Filter watchlist…" aria-label="Filter watchlist" value={watchQuery} autoFocus
                onChange={e => setWatchQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Escape') { setWatchFilterOpen(false); setWatchQuery(''); } }} />
            </div>
          )}
          {watch !== null && watch.length === 0 && <p className="panel-empty">Add the open chart with +.</p>}
          {watch !== null && watch.length > 0 && visibleWatch.length === 0 && <p className="panel-empty">No matching symbols.</p>}
          <ul onMouseEnter={() => { overList.current = true; }} onMouseLeave={() => { overList.current = false; }}>
            {visibleWatch.map(c => (
              <li key={c} className={c === code ? 'active' : undefined}>
                <WatchOpen code={c} name={names.get(c) ?? ''} quote={quotes.get(c)} showBook={showBook} onOpen={onOpen} />
                <button type="button" className="watch-remove" aria-label={`Remove ${c}`} title={`Remove ${c}`}
                  onClick={() => watch && save(watch, watch.filter(w => w !== c))}><CloseIcon size={13} /></button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {showPatterns && (
        <section className="patterns">
          <div className="panel-head">
            <span className="panel-title">Patterns</span>
            <span className="count">{items.length}</span>
            <div className="seg" role="group" aria-label="Pattern drawing">
              <button type="button" aria-pressed={patternMode === 'off'} title="Hide the patterns; hover or select one to draw it (Alt+A)"
                onClick={() => onPatternMode('off')}>Off</button>
              <button type="button" aria-pressed={patternMode === 'focus'} title="Patterns as dots; hover or select one to draw it"
                onClick={() => onPatternMode('focus')}>Focus</button>
              <button type="button" aria-pressed={patternMode === 'all'} title="Draw every pattern in full"
                onClick={() => onPatternMode('all')}>All</button>
            </div>
          </div>
          {items.length > 0 && (
            <div className="pattern-sort">
              <span>Sort</span>
              <div className="seg" role="group" aria-label="Pattern order">
                <button type="button" aria-pressed={sort === 'near'} title="Nearest level to the last close first" onClick={() => onSort('near')}>Near price</button>
                <button type="button" aria-pressed={sort === 'new'} title="The newest patterns first" onClick={() => onSort('new')}>Newest</button>
              </div>
            </div>
          )}
          {items.length === 0 && <p className="panel-empty">No patterns match the filters.</p>}
          <ul className="pattern-list" data-testid="pattern-list">
            {active.map(row)}
            {failed.length > 0 && (
              <li className="pattern-group">
                <button type="button" className="pattern-group-head" aria-expanded={showFailed} data-testid="pattern-failed-toggle"
                  onClick={() => setFailedOpen(!showFailed)}>
                  <ChevronDownIcon size={13} /> Failed ({failed.length})
                </button>
              </li>
            )}
            {showFailed && failed.map(row)}
          </ul>
        </section>
      )}
    </aside>
  );
});
