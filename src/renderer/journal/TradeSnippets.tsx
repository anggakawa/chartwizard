// The trade drawer's two chart snippets: the chart as it stood at the entry with its wave count and Fibonacci levels, and
// the same levels against what price did up to the exit and after it, with which levels were reached spelled out below.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { CandlestickSeries, LineStyle, createChart, createSeriesMarkers, type Time } from 'lightweight-charts';
import { dayOf } from '../../shared/bar-time';
import type { ChartPayload } from '../../shared/ipc';
import type { JournalTradeRow } from '../../shared/trading/journal-types';
import { api } from '../api';
import { DrawingsPrimitive } from '../chart/DrawingsPrimitive';
import { DRAWINGS_KEY, anchorToLogical, parseSavedDrawings, type Drawing } from '../chart/drawings';
import { LevelsPrimitive } from '../chart/LevelsPrimitive';
import { barTimes, toCandles } from '../chart/series-data';
import { COLORS, candleColors, chartOptions } from '../chart/theme';
import { INDICATORS_KEY } from '../chart/useIndicators';
import { useThemeId } from '../chart/useTheme';
import { errorText, fmtAxisPrice, fmtPrice, priceMinMove } from '../format';
import { readStorage } from '../storage';
import { TRADE_DRAWINGS_KEY, drawingsOfTrade, parseTradeDrawings } from './trade-drawings';
import { AFTER_BARS, buildTradeSnippet, elliottParams, elliottShown, type LevelOutcome, type TradeSnippet } from './trade-snippet';
import { formatJournalDate } from './helpers';

/** How many bars before the entry the entry snippet shows, and the exit snippet. */
const BEFORE_ENTRY = 60, BEFORE_EXIT = 15;
/** The entry snippet reaches further back for a drawing that starts earlier, up to this many bars. */
const MAX_BEFORE_ENTRY = 160;
/** The fewest bars the exit snippet spans, so a short trade is not a handful of wide candles. */
const MIN_EXIT_SPAN = 45;
/** Room right of the last bar for the level labels and the projection arrow, in bars. */
const ENTRY_PAD = 10, EXIT_PAD = 3;

type View = 'entry' | 'exit';

function SnippetChart({ snippet, drawings, trade, view, label }: {
  snippet: TradeSnippet; drawings: readonly Drawing[]; trade: JournalTradeRow; view: View; label: string;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const themeId = useThemeId();
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const { entryIdx, exitIdx, targets, drawn, invalidation, waves } = snippet;
    const bars = view === 'entry' ? snippet.bars.slice(0, entryIdx + 1) : snippet.bars;
    const base = chartOptions();
    // Still pictures: a wheel over them scrolls the drawer.
    const chart = createChart(el, { ...base, autoSize: true, handleScroll: false, handleScale: false });
    // The scale makes room for the nearest target, the reached ones and the invalidation, which the candles alone would cut off.
    const near = [targets, drawn].flatMap(list => list.filter((x, i) => i === 0 || (view === 'exit' && (x.when !== null || list[i - 1].when !== null)))).map(x => x.price);
    const wanted = [trade.avgEntry, ...near, ...(invalidation ? [invalidation.price] : [])];
    const candles = chart.addSeries(CandlestickSeries, {
      ...candleColors(), priceLineVisible: false, lastValueVisible: false,
      priceFormat: { type: 'custom', formatter: fmtAxisPrice, minMove: priceMinMove(bars.at(-1)?.c ?? NaN) },
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } | null } | null) => {
        const info = original();
        if (!info?.priceRange) return info;
        return {
          ...info,
          priceRange: { minValue: Math.min(info.priceRange.minValue, ...wanted), maxValue: Math.max(info.priceRange.maxValue, ...wanted) },
        };
      },
    });
    const levels = new LevelsPrimitive();
    candles.attachPrimitive(levels);
    candles.setData(toCandles(bars));
    // The projection arrow belongs to the entry; afterwards the candles themselves say where price went.
    levels.setModel([view === 'entry' ? waves : { ...waves, waves: waves.waves?.map(({ projection: _, ...w }) => w) }]);

    const own = new DrawingsPrimitive();
    candles.attachPrimitive(own);
    const items = drawings.map(d => ({
      id: d.id, tool: d.tool, points: d.points.map(a => ({ logical: anchorToLogical(snippet.bars, a), price: a.price, date: '' })),
    }));
    own.setModel({ items, preview: null, selectedId: null, hidden: false });
    el.dataset.drawings = String(items.length);
    const firstDrawn = Math.min(...items.flatMap(d => d.points.map(p => p.logical))) - 3;

    const times = barTimes(bars);
    const long = trade.side === 'long';
    const buy = { position: 'belowBar', shape: 'arrowUp', color: COLORS.bull } as const;
    const sell = { position: 'aboveBar', shape: 'arrowDown', color: COLORS.bear } as const;
    createSeriesMarkers(candles, [
      { time: times[entryIdx] as Time, ...(long ? buy : sell), text: long ? 'Buy' : 'Short' },
      ...(view === 'exit' && exitIdx !== null && trade.avgExit !== null
        ? [{ time: times[exitIdx] as Time, ...(long ? sell : buy), text: long ? 'Sell' : 'Cover' }] : []),
    ]);
    candles.createPriceLine({ price: trade.avgEntry, color: COLORS.muted, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: '' });
    // A drawn fib ends where the user let go of it: afterwards its reached levels, and the next one, run on across the chart.
    if (view === 'exit') {
      const next = drawn.findIndex(x => x.when === null);
      for (const x of drawn.filter((d, i) => d.when !== null || i === next)) {
        candles.createPriceLine({
          price: x.price, color: x.when === null ? COLORS.muted : COLORS.bull, lineWidth: 1, lineStyle: LineStyle.Dashed,
          axisLabelVisible: true, title: x.label.replace(/^Your /, ''),
        });
      }
    }
    chart.timeScale().setVisibleLogicalRange(view === 'entry'
      ? { from: Math.max(entryIdx - MAX_BEFORE_ENTRY, Math.min(entryIdx - BEFORE_ENTRY, firstDrawn)), to: entryIdx + ENTRY_PAD }
      : { from: Math.min(entryIdx - BEFORE_EXIT, bars.length - MIN_EXIT_SPAN), to: bars.length - 1 + EXIT_PAD });
    return () => chart.remove();
  }, [snippet, drawings, trade, view, themeId]);
  return <div className="journal-snippet-chart" ref={hostRef} role="img" aria-label={label} data-testid={`journal-snippet-${view}`} />;
}

function OutcomeRow({ x, entryWord, exitWord, invalid = false }: { x: LevelOutcome; entryWord: string; exitWord: string; invalid?: boolean }) {
  const date = formatJournalDate(x.t);
  const verb = invalid ? 'Broken' : 'Reached';
  const text = x.when === null ? (invalid ? 'Held' : 'Not reached')
    : x.when === 'entryDay' ? `${verb} on the ${entryWord} day`
      : x.when === 'after' ? `${verb} ${date}, after the ${exitWord}` : `${verb} ${date}`;
  const good = invalid ? x.when === null : x.when !== null;
  return (
    <li data-reached={x.when !== null}>
      <span>{x.label}</span>
      <span>{fmtPrice(x.price)}</span>
      <span className={good ? 'up' : invalid ? 'down' : ''}>{text}</span>
    </li>
  );
}

function sameTrade(a: { trade: JournalTradeRow }, b: { trade: JournalTradeRow }): boolean {
  const x = a.trade, y = b.trade;
  return x.id === y.id && x.code === y.code && x.side === y.side && x.avgEntry === y.avgEntry && x.avgExit === y.avgExit
    && x.entryTime === y.entryTime && x.exitTime === y.exitTime;
}

/** Skips the renders the review form causes: the charts depend only on the trade's fills. */
export const TradeSnippets = memo(function TradeSnippets({ trade }: { trade: JournalTradeRow }) {
  const [loaded, setLoaded] = useState<{ adjusted: ChartPayload; raw: ChartPayload } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoaded(null);
    setError(null);
    const load = (adjusted: boolean) => api.loadChart({ code: trade.code, tf: 'D', adjusted, skipPatterns: true });
    Promise.all([load(true), load(false)]).then(
      ([adjusted, raw]) => { if (live) setLoaded({ adjusted, raw }); },
      e => { if (live) setError(errorText(e)); },
    );
    return () => { live = false; };
  }, [trade.code, trade.id]);

  const own = useMemo(
    () => drawingsOfTrade(trade, parseTradeDrawings(readStorage(TRADE_DRAWINGS_KEY)), parseSavedDrawings(readStorage(DRAWINGS_KEY))),
    [trade],
  );
  // The wave count is drawn when the user has it on the chart, and stands in for the user's drawings when there are none.
  const snippet = useMemo(() => {
    if (!loaded) return null;
    const saved = readStorage(INDICATORS_KEY);
    const params = elliottShown(saved) || own.drawings.length === 0 ? elliottParams(saved) : null;
    const built = buildTradeSnippet(trade, loaded.adjusted.bars, loaded.raw.bars, params, own.drawings);
    return built && { ...built, counted: params !== null };
  }, [loaded, trade, own]);

  const long = trade.side === 'long';
  const entryWord = long ? 'buy' : 'short', exitWord = long ? 'sell' : 'cover';
  if (error !== null) return <p className="journal-snippet-note" role="alert">Could not load the chart: {error}</p>;
  if (!loaded) return <p className="journal-snippet-note">Loading the chart…</p>;
  if (!snippet) return <p className="journal-snippet-note" data-testid="journal-snippet-none">No price history stored for the {entryWord} date.</p>;

  const { targets, drawn, invalidation, after, against, counted } = snippet;
  const move = after ? Math.round(after.pct * 10) / 10 : 0;
  const hasCount = snippet.waves.lines.length > 0;
  const days = after ? `${after.bars} trading day${after.bars === 1 ? '' : 's'}` : '';
  return (
    <section className="journal-snippets" data-testid="journal-snippets" aria-label="Trade charts">
      <figure>
        <figcaption>At the {entryWord}<span>{formatJournalDate(dayOf(trade.entryTime))}</span></figcaption>
        <SnippetChart snippet={snippet} drawings={own.drawings} trade={trade} view="entry" label={`Daily chart at the ${entryWord}`} />
      </figure>
      <figure>
        <figcaption>
          {trade.exitTime === null ? `Since the ${entryWord}` : `At the ${exitWord}, and after`}
          {trade.exitTime !== null && <span>{formatJournalDate(dayOf(trade.exitTime))}</span>}
        </figcaption>
        <SnippetChart snippet={snippet} drawings={own.drawings} trade={trade} view="exit" label={`Daily chart up to the ${exitWord} and after`} />
      </figure>
      <p className="journal-snippet-after" data-testid="journal-snippet-after">
        {after
          ? <>After the {exitWord}: price {move === 0 ? 'ended flat' : <>went <b className={move > 0 ? 'up' : 'down'}>
            {move > 0 ? 'up' : 'down'} {Math.abs(move).toFixed(1)}%</b></>} in {days}.</>
          : `No trading days after the ${exitWord} yet.`}
      </p>
      {against !== null && (
        <p className="journal-snippet-after" data-testid="journal-snippet-against">
          The wave count's main target was against this trade: {fmtPrice(against)}, {long ? 'below' : 'above'} your entry.
        </p>
      )}
      {drawn.length > 0 && (
        <ul className="journal-snippet-levels" data-testid="journal-snippet-drawn">
          {drawn.map((x, i) => <OutcomeRow key={i} x={x} entryWord={entryWord} exitWord={exitWord} />)}
        </ul>
      )}
      {targets.length > 0 || invalidation ? (
        <ul className="journal-snippet-levels" data-testid="journal-snippet-levels">
          {targets.map(x => <OutcomeRow key={x.label} x={x} entryWord={entryWord} exitWord={exitWord} />)}
          {invalidation && <OutcomeRow x={invalidation} entryWord={entryWord} exitWord={exitWord} invalid />}
        </ul>
      ) : null}
      <p className="journal-snippet-note">
        {own.drawings.length === 0 ? (own.kept ? `You had no drawings on this stock at the ${entryWord}. ` : `No drawings on this stock from the ${entryWord} date or before. `)
          : own.kept ? `Your drawings as you had them at the ${entryWord}. `
            : `Your drawings made by the ${entryWord} date, as they are on the chart now; any deleted since are missing. `}
        {!counted ? `Levels are checked on daily bars, up to ${AFTER_BARS} trading days after the ${exitWord}.`
          : !hasCount ? `No valid Elliott Wave count on the ${entryWord} date, so there are no Auto Elliott levels to check.`
          : `${targets.length === 0 ? `The wave count had no fib target ${long ? 'above' : 'below'} your entry. ` : ''}`
            + `Auto Elliott fib levels as they stood at the ${entryWord}, on daily bars, checked up to ${AFTER_BARS} trading days after the ${exitWord}.`}
      </p>
    </section>
  );
}, sameTrade);
