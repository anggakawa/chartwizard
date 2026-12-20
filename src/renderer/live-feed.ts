// Renderer-side external store for the local 127.0.0.1 HTTP live feed (orderbooks, real-time quotes, mini tape, and alerts).
// Subscribes once to `api.onLiveBridge` and notifies only subscribers whose watched key actually changed.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type {
  LiveBridgeSnapshot,
  LiveBridgeUpdate,
  LiveBridgeView,
  LiveOrderbook,
  LiveRadarAlert,
  LiveTick,
  LiveTickerQuote,
} from '../shared/live-feed';
import { isCryptoVenue, type CryptoLiveState } from '../shared/crypto-live';
import { bareCode } from '../shared/markets';
import { api } from './api';

type Listener = () => void;

const MAX_TICKS_PER_CODE = 40;
const MAX_ALERTS = 120;
const EMPTY_TICKS: readonly LiveTick[] = Object.freeze([]);
const EMPTY_ALERTS: readonly LiveRadarAlert[] = Object.freeze([]);

let started = false;
let view: LiveBridgeView | null = null;
const orderbooks = new Map<string, LiveOrderbook>();
const quotes = new Map<string, LiveTickerQuote>();
const ticksByCode = new Map<string, readonly LiveTick[]>();
let radarAlerts: readonly LiveRadarAlert[] = EMPTY_ALERTS;
const alertIds = new Set<string>();
let activeOrderbooksList: readonly string[] = [];
let crypto: CryptoLiveState = { venues: {}, problems: {} };
const cryptoListeners = new Set<Listener>();

const viewListeners = new Set<Listener>();
const bookListListeners = new Set<Listener>();
const bookListeners = new Map<string, Set<Listener>>();
const quoteListeners = new Map<string, Set<Listener>>();
const tickListeners = new Map<string, Set<Listener>>();
const alertListeners = new Set<Listener>();

function emitSet(set: Set<Listener> | undefined): void {
  if (!set) return;
  for (const fn of set) fn();
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function syncActiveBooksList(): void {
  // The exchanges' books are their coins' own: the list is of the IDX stocks a feed streams.
  const next = [...orderbooks.values()].filter(b => !isCryptoVenue(b.source)).map(b => b.code).sort();
  if (!sameStringList(activeOrderbooksList, next)) {
    activeOrderbooksList = next;
    emitSet(bookListListeners);
  }
}

function appendTicks(incoming: readonly LiveTick[]): void {
  const touched = new Set<string>();
  for (const t of incoming) {
    const prev = ticksByCode.get(t.code);
    const next = prev ? [...prev, t] : [t];
    if (next.length > MAX_TICKS_PER_CODE) next.splice(0, next.length - MAX_TICKS_PER_CODE);
    ticksByCode.set(t.code, next);
    touched.add(t.code);
  }
  for (const code of touched) emitSet(tickListeners.get(code));
}

function prependAlerts(incoming: readonly LiveRadarAlert[]): void {
  let added = false;
  const fresh: LiveRadarAlert[] = [];
  for (const a of incoming) {
    if (alertIds.has(a.id)) continue;
    alertIds.add(a.id);
    fresh.push(a);
    added = true;
  }
  if (!added) return;
  // Incoming alerts arrive oldest-to-newest within a batch; reverse so newest is at index 0.
  fresh.reverse();
  const next = [...fresh, ...radarAlerts];
  if (next.length > MAX_ALERTS) {
    const dropped = next.splice(MAX_ALERTS);
    for (const d of dropped) alertIds.delete(d.id);
  }
  radarAlerts = next;
  emitSet(alertListeners);
}

function applySnapshot(snap: LiveBridgeSnapshot): void {
  view = snap.view;
  orderbooks.clear();
  for (const b of snap.orderbooks) orderbooks.set(b.code, b);
  quotes.clear();
  for (const q of snap.quotes) quotes.set(q.code, q);
  ticksByCode.clear();
  if (snap.recentTicks) {
    for (const [code, list] of Object.entries(snap.recentTicks)) {
      ticksByCode.set(code, list.slice(-MAX_TICKS_PER_CODE));
    }
  }
  alertIds.clear();
  const list = Array.isArray(snap.alerts) ? snap.alerts.slice(0, MAX_ALERTS) : [];
  for (const a of list) alertIds.add(a.id);
  radarAlerts = list;

  if (snap.crypto !== undefined) crypto = snap.crypto;

  emitSet(viewListeners);
  emitSet(cryptoListeners);
  syncActiveBooksList();
  emitSet(alertListeners);
  for (const [code, set] of bookListeners) if (orderbooks.has(code)) emitSet(set);
  for (const [code, set] of quoteListeners) if (quotes.has(code)) emitSet(set);
  for (const [code, set] of tickListeners) if (ticksByCode.has(code)) emitSet(set);
}

function applyUpdate(u: LiveBridgeUpdate): void {
  if (u.view !== undefined) {
    view = u.view;
    emitSet(viewListeners);
  }
  if (u.crypto !== undefined) {
    crypto = u.crypto;
    emitSet(cryptoListeners);
  }

  let listChanged = false;
  if (u.removedBooks) {
    for (const code of u.removedBooks) {
      if (orderbooks.delete(code)) {
        listChanged = true;
        emitSet(bookListeners.get(code));
      }
    }
  }
  if (u.orderbooks) {
    for (const b of u.orderbooks) {
      if (!orderbooks.has(b.code)) listChanged = true;
      orderbooks.set(b.code, b);
      emitSet(bookListeners.get(b.code));
    }
  }
  if (listChanged) syncActiveBooksList();

  if (u.quotes) {
    for (const q of u.quotes) {
      quotes.set(q.code, q);
      emitSet(quoteListeners.get(q.code));
    }
  }
  if (u.removedQuotes) {
    for (const code of u.removedQuotes) {
      if (quotes.delete(code)) emitSet(quoteListeners.get(code));
    }
  }
  if (u.resetTicks) {
    for (const code of u.resetTicks) {
      if (ticksByCode.delete(code)) emitSet(tickListeners.get(code));
    }
  }
  if (u.ticks && u.ticks.length > 0) appendTicks(u.ticks);
  if (u.alerts && u.alerts.length > 0) prependAlerts(u.alerts);
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  if (!api || typeof api.onLiveBridge !== 'function' || typeof api.getLiveBridge !== 'function') return;
  api.onLiveBridge(applyUpdate);
  api.getLiveBridge().then(applySnapshot, () => {});
}

export async function updateLiveBridgeSettings(patch: { enabled?: boolean; port?: number; regenerateToken?: boolean }): Promise<LiveBridgeView> {
  ensureStarted();
  const next = await api.setLiveBridge(patch);
  view = next;
  emitSet(viewListeners);
  return next;
}

export function clearLiveRadarAlerts(): void {
  if (radarAlerts.length === 0) return;
  radarAlerts = EMPTY_ALERTS;
  emitSet(alertListeners);
}

export function useLiveBridgeView(): LiveBridgeView | null {
  ensureStarted();
  return useSyncExternalStore(
    cb => {
      viewListeners.add(cb);
      return () => { viewListeners.delete(cb); };
    },
    () => view,
  );
}

/** Which exchange streams each crypto coin, and what is wrong with those that have none. */
export function useCryptoLive(): CryptoLiveState {
  ensureStarted();
  return useSyncExternalStore(
    cb => {
      cryptoListeners.add(cb);
      return () => { cryptoListeners.delete(cb); };
    },
    () => crypto,
  );
}

export function useLiveOrderbookList(): readonly string[] {
  ensureStarted();
  return useSyncExternalStore(
    cb => {
      bookListListeners.add(cb);
      return () => { bookListListeners.delete(cb); };
    },
    () => activeOrderbooksList,
  );
}

export function useLiveOrderbook(code: string): LiveOrderbook | null {
  ensureStarted();
  const norm = code === '' ? '' : bareCode(code).toUpperCase();
  return useSyncExternalStore(
    cb => {
      if (norm === '') return () => {};
      let set = bookListeners.get(norm);
      if (!set) { set = new Set(); bookListeners.set(norm, set); }
      set.add(cb);
      return () => {
        set?.delete(cb);
        if (set && set.size === 0) bookListeners.delete(norm);
      };
    },
    () => (norm === '' ? null : orderbooks.get(norm) ?? null),
  );
}

export function useLiveTicks(code: string): readonly LiveTick[] {
  ensureStarted();
  const norm = code === '' ? '' : bareCode(code).toUpperCase();
  return useSyncExternalStore(
    cb => {
      if (norm === '') return () => {};
      let set = tickListeners.get(norm);
      if (!set) { set = new Set(); tickListeners.set(norm, set); }
      set.add(cb);
      return () => {
        set?.delete(cb);
        if (set && set.size === 0) tickListeners.delete(norm);
      };
    },
    () => (norm === '' ? EMPTY_TICKS : ticksByCode.get(norm) ?? EMPTY_TICKS),
  );
}

export function useLiveRadarAlerts(): readonly LiveRadarAlert[] {
  ensureStarted();
  return useSyncExternalStore(
    cb => {
      alertListeners.add(cb);
      return () => { alertListeners.delete(cb); };
    },
    () => radarAlerts,
  );
}

/** Subscribes to the newest incoming Radar alert for a single ticker code without re-rendering on other tickers' alerts. */
export function useLatestLiveAlert(code: string): LiveRadarAlert | null {
  ensureStarted();
  const norm = code === '' ? '' : bareCode(code).toUpperCase();
  const ref = useRef<LiveRadarAlert | null>(null);
  return useSyncExternalStore(
    cb => {
      if (norm === '') return () => {};
      alertListeners.add(cb);
      return () => { alertListeners.delete(cb); };
    },
    () => {
      if (norm === '') return null;
      let found: LiveRadarAlert | null = null;
      for (let i = 0; i < radarAlerts.length; i++) {
        if (radarAlerts[i].code === norm) { found = radarAlerts[i]; break; }
      }
      if (ref.current?.id === found?.id) return ref.current;
      ref.current = found;
      return found;
    },
  );
}

const EMPTY: Readonly<Record<string, never>> = Object.freeze({});

/**
 * Subscribes ONLY to what `held` has for the given ticker codes, returning a referentially stable map that changes only when
 * one of those codes does. `listeners`: who to tell when a code's entry changes.
 */
export function useHeldForCodes<T>(
  held: ReadonlyMap<string, T>, listeners: Map<string, Set<Listener>>, codes: readonly string[],
): Readonly<Record<string, T>> {
  const key = codes.map(c => bareCode(c).toUpperCase()).join(',');
  const cacheRef = useRef<{ key: string; map: Readonly<Record<string, T>> }>({ key: '', map: EMPTY });

  const getSnapshot = (): Readonly<Record<string, T>> => {
    const list = key === '' ? [] : key.split(',');
    const prev = cacheRef.current;
    let same = prev.key === key;
    if (same) {
      let count = 0;
      for (const c of list) {
        const cur = held.get(c);
        if (prev.map[c] !== cur) { same = false; break; }
        if (cur !== undefined) count++;
      }
      if (same && count === Object.keys(prev.map).length) return prev.map;
    }
    const next: Record<string, T> = {};
    let any = false;
    for (const c of list) {
      const v = held.get(c);
      if (v !== undefined) { next[c] = v; any = true; }
    }
    const frozen = any ? next : EMPTY;
    cacheRef.current = { key, map: frozen };
    return frozen;
  };

  useEffect(() => {
    getSnapshot();
  }, [key]);

  return useSyncExternalStore(
    cb => {
      const list = key === '' ? [] : [...new Set(key.split(','))];
      for (const c of list) {
        let set = listeners.get(c);
        if (!set) { set = new Set(); listeners.set(c, set); }
        set.add(cb);
      }
      return () => {
        for (const c of list) {
          const set = listeners.get(c);
          if (!set) continue;
          set.delete(cb);
          if (set.size === 0) listeners.delete(c);
        }
      };
    },
    getSnapshot,
  );
}

/** The real-time quote of a single code, without allocating an array per render. */
export function useLiveQuote(code: string): LiveTickerQuote | undefined {
  ensureStarted();
  const norm = code === '' ? '' : bareCode(code).toUpperCase();
  const snap = () => (norm === '' ? undefined : quotes.get(norm));
  return useSyncExternalStore(
    cb => {
      if (norm === '') return () => {};
      let set = quoteListeners.get(norm);
      if (!set) { set = new Set(); quoteListeners.set(norm, set); }
      set.add(cb);
      return () => {
        const s = quoteListeners.get(norm);
        if (!s) return;
        s.delete(cb);
        if (s.size === 0) quoteListeners.delete(norm);
      };
    },
    snap,
    snap,
  );
}

/** The real-time quotes of these codes, by code. */
export function useLiveQuotesForCodes(codes: readonly string[]): Readonly<Record<string, LiveTickerQuote>> {
  ensureStarted();
  return useHeldForCodes(quotes, quoteListeners, codes);
}

/** The order books of these codes, by code. */
export function useLiveBooksForCodes(codes: readonly string[]): Readonly<Record<string, LiveOrderbook>> {
  ensureStarted();
  return useHeldForCodes(orderbooks, bookListeners, codes);
}
