// In-memory live market state shared by every live source (the local HTTP bridge and the Arthara add-on stream).
// Each source keeps its own capped buffers; per ticker and per kind the 'arthara' data wins when present, and the
// bridge's data stays underneath so clearing 'arthara' falls back to it. Zero Electron imports so it runs under Vitest.
import { minuteKey } from '../../shared/bar-time';
import {
  DEFAULT_LIVE_BRIDGE_PORT,
  LIVE_ORDERBOOK_STALE_MS,
  wibDayKey,
  type AlertConfluence,
  type LiveBridgeIngest,
  type LiveBridgeSnapshot,
  type LiveBridgeUpdate,
  type LiveBridgeView,
  type LiveMinuteBar,
  type LiveOrderbook,
  type LiveRadarAlert,
  type LiveTick,
  type LiveTickerQuote,
} from '../../shared/live-feed';
import type { ConfluenceLiveContext } from './confluence';

export const MAX_LEVELS = 30;
export const MAX_MINUTE_BARS = 500;
export const MAX_QUOTES = 1200;
export const MAX_TICKS_PER_CODE = 40;
export const MAX_TICK_CODES = 300;
export const MAX_ALERTS = 120;
export const MAX_FLUSH_TICKS = 160;
export const FLUSH_MS = 160;
export const STALE_PRUNE_MS = LIVE_ORDERBOOK_STALE_MS * 3;
const WIB_OFFSET_S = 7 * 3600;

export type LiveSource = 'bridge' | 'arthara';
// `bars` is ignored: LiveMinuteBar carries no ticker code, so minute data comes via `quotes[].minutes`.
// `replaceTicks` names codes whose tape this source replaces with the `ticks` of the same ingest (Arthara's `replace: true`).
export type LiveStoreIngest = LiveBridgeIngest & { bars?: LiveMinuteBar[]; quotes?: LiveTickerQuote[]; replaceTicks?: string[] };
/** The parts of the view only the HTTP server knows. The store adds the book list and the counters. */
export type LiveViewBase = Omit<LiveBridgeView, 'activeOrderbooks' | 'ticksReceived' | 'booksReceived' | 'alertsReceived'>;

export type LiveStoreDeps = {
  emit: (u: LiveBridgeUpdate & { view: LiveBridgeView }) => void;
  now: () => number;
  /** Optional local SQLite + live technical confluence enricher applied to every alert. */
  lookupConfluence?: (code: string, live?: ConfluenceLiveContext) => AlertConfluence;
  viewBase?: () => LiveViewBase;
};

export type LiveStore = {
  /** Returns how many alerts were new (an alert id already held is ignored). */
  ingest(source: LiveSource, i: LiveStoreIngest): { acceptedAlerts: number };
  snapshot(): LiveBridgeSnapshot;
  /** Drops everything a source holds, or only what it holds for `codes`. The renderer is told at once what to show instead. */
  clear(source: LiveSource, codes?: readonly string[]): void;
  view(): LiveBridgeView;
  /** Marks the view changed and schedules a flush. */
  touchView(): void;
  /** Emits everything pending now. */
  flush(): void;
  /** Cancels a scheduled flush without emitting. */
  cancelFlush(): void;
  /** Drops books older than the stale cutoff from every source. */
  pruneStale(): void;
};

type SourceState = {
  orderbooks: Map<string, LiveOrderbook>;
  quotes: Map<string, LiveTickerQuote>;
  ticks: Map<string, LiveTick[]>;
};

const newSource = (): SourceState => ({ orderbooks: new Map(), quotes: new Map(), ticks: new Map() });

/** The marker the renderer credits the add-on by. Only the store sets it, so a bridge push cannot claim it. */
function marked<T extends Pick<LiveTickerQuote, 'source'>>(source: LiveSource, v: T): T {
  const { source: _claimed, ...rest } = v;
  return (source === 'arthara' ? { ...rest, source: 'arthara' } : rest) as T;
}

function upsertMinuteBar(minutes: LiveMinuteBar[], minKey: number, price: number, shares: number): void {
  const n = minutes.length;
  if (n > 0 && minutes[n - 1].t === minKey) {
    const last = minutes[n - 1];
    last.h = Math.max(last.h, price);
    last.l = Math.min(last.l, price);
    last.c = price;
    last.v += shares;
    return;
  }
  // Rarely a trade arrives slightly out of order within a batch.
  if (n > 0 && minKey < minutes[n - 1].t) {
    for (let i = n - 1; i >= 0; i--) {
      if (minutes[i].t === minKey) {
        minutes[i].h = Math.max(minutes[i].h, price);
        minutes[i].l = Math.min(minutes[i].l, price);
        minutes[i].c = price;
        minutes[i].v += shares;
        return;
      }
      if (minutes[i].t < minKey) {
        minutes.splice(i + 1, 0, { t: minKey, o: price, h: price, l: price, c: price, v: shares });
        break;
      }
    }
  } else {
    minutes.push({ t: minKey, o: price, h: price, l: price, c: price, v: shares });
  }
  if (minutes.length > MAX_MINUTE_BARS) {
    minutes.splice(0, minutes.length - MAX_MINUTE_BARS);
  }
}

export function createLiveStore(d: LiveStoreDeps): LiveStore {
  const sources: Record<LiveSource, SourceState> = { bridge: newSource(), arthara: newSource() };
  const alerts: LiveRadarAlert[] = [];
  const alertIds = new Set<string>();
  let ticksReceived = 0;
  let booksReceived = 0;
  let alertsReceived = 0;

  // Codes touched since the last flush. Each is resolved against both sources at flush time, so the renderer
  // always gets the winning source's value, or a removal when no source holds the book any more.
  const touchedBooks = new Set<string>();
  const dirtyQuotes = new Set<string>();
  // Set only by clear(): quotes the renderer must drop and tapes it must reset before the ticks below are appended.
  const removedQuotes = new Set<string>();
  const resetTicks = new Set<string>();
  let pendingPushTicks: LiveTick[] = [];
  let pendingPushAlerts: LiveRadarAlert[] = [];
  let viewDirty = false;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const effectiveBook = (code: string): LiveOrderbook | undefined =>
    sources.arthara.orderbooks.get(code) ?? sources.bridge.orderbooks.get(code);

  function effectiveQuote(code: string): LiveTickerQuote | undefined {
    const a = sources.arthara.quotes.get(code);
    const b = sources.bridge.quotes.get(code);
    const q = a ?? b;
    if (!q) return undefined;
    // Minute bars follow the same rule: the add-on's series wins when it has one.
    const other = q === a ? b : undefined;
    const minutes = q.minutes.length === 0 && other ? other.minutes : q.minutes;
    return { ...q, minutes: minutes.slice() };
  }

  function effectiveTicks(code: string): LiveTick[] | undefined {
    const a = sources.arthara.ticks.get(code);
    if (a && a.length > 0) return a;
    return sources.bridge.ticks.get(code);
  }

  const unionCodes = (pick: (s: SourceState) => Map<string, unknown>): string[] => {
    const out = new Set<string>(pick(sources.bridge).keys());
    for (const c of pick(sources.arthara).keys()) out.add(c);
    return [...out];
  };

  function buildView(): LiveBridgeView {
    const base: LiveViewBase = d.viewBase?.() ?? {
      enabled: false,
      port: DEFAULT_LIVE_BRIDGE_PORT,
      token: '',
      listening: false,
      error: null,
      lastSeenAt: null,
    };
    return {
      ...base,
      activeOrderbooks: unionCodes(s => s.orderbooks).sort(),
      ticksReceived,
      booksReceived,
      alertsReceived,
    };
  }

  function flush(): void {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (
      !viewDirty
      && touchedBooks.size === 0
      && dirtyQuotes.size === 0
      && removedQuotes.size === 0
      && resetTicks.size === 0
      && pendingPushTicks.length === 0
      && pendingPushAlerts.length === 0
    ) return;

    const booksOut: LiveOrderbook[] = [];
    const removedOut: string[] = [];
    for (const c of touchedBooks) {
      const b = effectiveBook(c);
      if (b) booksOut.push(b);
      else removedOut.push(c);
    }
    const quotesOut: LiveTickerQuote[] = [];
    for (const c of dirtyQuotes) {
      const q = effectiveQuote(c);
      if (q) quotesOut.push(q);
    }
    const ticksOut = pendingPushTicks;
    const alertsOut = pendingPushAlerts;
    const removedQuotesOut = [...removedQuotes];
    const resetTicksOut = [...resetTicks];

    touchedBooks.clear();
    dirtyQuotes.clear();
    removedQuotes.clear();
    resetTicks.clear();
    pendingPushTicks = [];
    pendingPushAlerts = [];
    viewDirty = false;

    d.emit({
      view: buildView(),
      ...(booksOut.length > 0 ? { orderbooks: booksOut } : {}),
      ...(removedOut.length > 0 ? { removedBooks: removedOut } : {}),
      ...(quotesOut.length > 0 ? { quotes: quotesOut } : {}),
      ...(removedQuotesOut.length > 0 ? { removedQuotes: removedQuotesOut } : {}),
      ...(resetTicksOut.length > 0 ? { resetTicks: resetTicksOut } : {}),
      ...(ticksOut.length > 0 ? { ticks: ticksOut } : {}),
      ...(alertsOut.length > 0 ? { alerts: alertsOut } : {}),
    });
  }

  function scheduleFlush(): void {
    if (flushTimer !== null) return;
    flushTimer = setTimeout(flush, FLUSH_MS);
  }

  function evictOldest(map: Map<string, unknown>): void {
    const oldest = map.keys().next().value as string | undefined;
    if (oldest) map.delete(oldest);
  }

  function ensureQuote(source: LiveSource, code: string, date: number, asOfSec: number, price: number): LiveTickerQuote {
    const s = sources[source];
    let q = s.quotes.get(code);
    if (!q || q.date !== date) {
      if (!q && s.quotes.size >= MAX_QUOTES) evictOldest(s.quotes);
      q = marked<LiveTickerQuote>(source, {
        code,
        date,
        asOf: asOfSec,
        lastPrice: price,
        open: price,
        high: price,
        low: price,
        volumeShares: 0,
        hasSessionVolume: false,
        prevClose: null,
        changePct: null,
        lastSide: null,
        minutes: [],
      });
      s.quotes.set(code, q);
    }
    return q;
  }

  function ingestOrderbook(source: LiveSource, input: LiveOrderbook): void {
    const s = sources[source];
    const book: LiveOrderbook = marked(source, {
      ...input,
      bids: input.bids.slice(0, MAX_LEVELS),
      offers: input.offers.slice(0, MAX_LEVELS),
    });
    s.orderbooks.set(book.code, book);
    touchedBooks.add(book.code);
    booksReceived += 1;

    const date = wibDayKey(book.ts);
    const asOfSec = Math.floor(book.ts / 1000);
    const q = ensureQuote(source, book.code, date, asOfSec, book.lastPrice);
    q.asOf = Math.max(q.asOf, asOfSec);
    q.lastPrice = book.lastPrice;
    if (book.stats.open > 0) q.open = book.stats.open;
    if (book.stats.high > 0) q.high = Math.max(q.high, book.stats.high, book.lastPrice);
    else q.high = Math.max(q.high, book.lastPrice);
    if (book.stats.low > 0) q.low = q.low > 0 ? Math.min(q.low, book.stats.low, book.lastPrice) : Math.min(book.stats.low, book.lastPrice);
    else q.low = q.low > 0 ? Math.min(q.low, book.lastPrice) : book.lastPrice;
    if (book.stats.lot > 0) {
      const shares = Math.round(book.stats.lot * 100);
      q.volumeShares = q.hasSessionVolume ? Math.max(q.volumeShares, shares) : shares;
      q.hasSessionVolume = true;
    }
    if (book.prevClose > 0) q.prevClose = book.prevClose;
    if (book.changePct !== null) q.changePct = book.changePct;
    dirtyQuotes.add(book.code);
  }

  function ingestTick(source: LiveSource, s: SourceState, tick: LiveTick): void {
    const date = wibDayKey(tick.ts);
    const asOfSec = Math.floor(tick.ts / 1000);
    const shares = Math.round(tick.lot * 100);
    const q = ensureQuote(source, tick.code, date, asOfSec, tick.price);
    q.asOf = Math.max(q.asOf, asOfSec);
    q.lastPrice = tick.price;
    if (q.open <= 0) q.open = tick.price;
    q.high = Math.max(q.high, tick.price);
    q.low = q.low > 0 ? Math.min(q.low, tick.price) : tick.price;
    if (!q.hasSessionVolume) {
      q.volumeShares += shares;
    }
    if (tick.side === 'BUY' || tick.side === 'SELL') q.lastSide = tick.side;
    if (q.prevClose !== null && q.prevClose > 0) {
      q.changePct = ((tick.price - q.prevClose) / q.prevClose) * 100;
    }
    upsertMinuteBar(q.minutes, minuteKey(asOfSec, WIB_OFFSET_S), tick.price, shares);
    dirtyQuotes.add(tick.code);
    ticksReceived += 1;

    // Keep rolling per-ticker mini tape for the Order Book panel.
    let list = s.ticks.get(tick.code);
    if (!list) {
      if (s.ticks.size >= MAX_TICK_CODES) evictOldest(s.ticks);
      list = [];
      s.ticks.set(tick.code, list);
    }
    list.push(tick);
    if (list.length > MAX_TICKS_PER_CODE) list.splice(0, list.length - MAX_TICKS_PER_CODE);

    // While the add-on holds a ticker's tape, the bridge's prints for it stay underneath and are not pushed.
    if (source === 'bridge' && (sources.arthara.ticks.get(tick.code)?.length ?? 0) > 0) return;
    pendingPushTicks.push(tick);
    if (pendingPushTicks.length > MAX_FLUSH_TICKS) {
      pendingPushTicks = pendingPushTicks.slice(pendingPushTicks.length - MAX_FLUSH_TICKS);
    }
  }

  function ingestQuote(source: LiveSource, input: LiveTickerQuote): void {
    const s = sources[source];
    if (!s.quotes.has(input.code) && s.quotes.size >= MAX_QUOTES) evictOldest(s.quotes);
    // The bars are copied too: ticks later update the held bars in place, which must never reach the caller's objects.
    s.quotes.set(input.code, marked(source, { ...input, minutes: input.minutes.slice(-MAX_MINUTE_BARS).map(b => ({ ...b })) }));
    dirtyQuotes.add(input.code);
  }

  /** Drops a source's tape for a code ahead of its replacement; the renderer resets it unless it was hidden under the add-on's. */
  function dropTape(source: LiveSource, code: string): void {
    sources[source].ticks.delete(code);
    if (source === 'bridge' && (sources.arthara.ticks.get(code)?.length ?? 0) > 0) return;
    resetTicks.add(code);
    pendingPushTicks = pendingPushTicks.filter(t => t.code !== code);
  }

  function ingestAlert(alert: LiveRadarAlert): boolean {
    if (alertIds.has(alert.id)) return false;
    const enriched: LiveRadarAlert = d.lookupConfluence
      ? {
          ...alert,
          cw: d.lookupConfluence(alert.code, {
            price: alert.price > 0 ? alert.price : undefined,
            sentiment: alert.sentiment,
            ts: alert.ts,
            quote: effectiveQuote(alert.code) ?? null,
            orderbook: effectiveBook(alert.code) ?? null,
          }),
        }
      : alert;
    alertIds.add(enriched.id);
    alerts.unshift(enriched);
    while (alerts.length > MAX_ALERTS) {
      const dropped = alerts.pop();
      if (dropped) alertIds.delete(dropped.id);
    }
    pendingPushAlerts.push(enriched);
    alertsReceived += 1;
    return true;
  }

  return {
    ingest(source, i) {
      const s = sources[source];
      let acceptedAlerts = 0;

      if (Array.isArray(i.removedBooks)) {
        for (const code of i.removedBooks) {
          if (s.orderbooks.delete(code)) touchedBooks.add(code);
        }
      }
      if (Array.isArray(i.orderbooks)) for (const book of i.orderbooks) ingestOrderbook(source, book);
      const replaced = Array.isArray(i.replaceTicks) ? i.replaceTicks : [];
      for (const code of replaced) dropTape(source, code);
      if (Array.isArray(i.ticks)) for (const tick of i.ticks) ingestTick(source, s, tick);
      // An add-on tape replaced by nothing shows the bridge's tape for the code again.
      if (source === 'arthara') {
        for (const code of replaced) {
          const under = sources.bridge.ticks.get(code);
          if (!s.ticks.has(code) && under) pendingPushTicks.push(...under);
        }
      }
      if (Array.isArray(i.quotes)) for (const q of i.quotes) ingestQuote(source, q);
      if (Array.isArray(i.alerts)) {
        for (const a of i.alerts) if (ingestAlert(a)) acceptedAlerts += 1;
      }

      viewDirty = true;
      scheduleFlush();
      return { acceptedAlerts };
    },

    snapshot() {
      const recentTicks: Record<string, LiveTick[]> = {};
      for (const code of unionCodes(s => s.ticks)) {
        const list = effectiveTicks(code);
        if (list) recentTicks[code] = list.slice();
      }
      const orderbooks: LiveOrderbook[] = [];
      for (const code of unionCodes(s => s.orderbooks)) {
        const b = effectiveBook(code);
        if (b) orderbooks.push(b);
      }
      const quotes: LiveTickerQuote[] = [];
      for (const code of unionCodes(s => s.quotes)) {
        const q = effectiveQuote(code);
        if (q) quotes.push(q);
      }
      return { view: buildView(), orderbooks, quotes, alerts: alerts.slice(), recentTicks };
    },

    clear(source, only) {
      const s = sources[source];
      const picked = only === undefined ? null : new Set(only);
      const held = (m: Map<string, unknown>) => [...m.keys()].filter(c => picked === null || picked.has(c));
      const books = held(s.orderbooks);
      const quoted = held(s.quotes);
      const taped = held(s.ticks);
      for (const code of books) touchedBooks.add(code);
      const fallback = source === 'arthara' ? sources.bridge : sources.arthara;
      for (const code of quoted) {
        dirtyQuotes.add(code);
        // Nothing underneath for this code: the renderer has to drop the quote, an upsert would not.
        if (!fallback.quotes.has(code)) removedQuotes.add(code);
      }
      // The renderer appends ticks, so reset every tape the cleared source held and replay the other source's tape for it.
      // A bridge tape the add-on's tape was covering was never on screen, so it needs no reset.
      const codes = new Set(taped.filter(c => source === 'arthara' || !((fallback.ticks.get(c)?.length ?? 0) > 0)));
      for (const code of codes) resetTicks.add(code);
      pendingPushTicks = pendingPushTicks.filter(t => !codes.has(t.code));
      for (const code of codes) {
        const under = fallback.ticks.get(code);
        if (under) pendingPushTicks.push(...under);
      }
      for (const code of books) s.orderbooks.delete(code);
      for (const code of quoted) s.quotes.delete(code);
      for (const code of taped) s.ticks.delete(code);
      viewDirty = true;
      flush();
    },

    view: buildView,

    touchView() {
      viewDirty = true;
      scheduleFlush();
    },

    flush,

    cancelFlush() {
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    },

    pruneStale() {
      const cutoff = d.now() - STALE_PRUNE_MS;
      let changed = false;
      for (const s of Object.values(sources)) {
        for (const [code, book] of s.orderbooks) {
          if (book.ts < cutoff) {
            s.orderbooks.delete(code);
            touchedBooks.add(code);
            changed = true;
          }
        }
      }
      if (changed) flush();
    },
  };
}
