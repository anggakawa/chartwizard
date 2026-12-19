// The window's store of order book pressure: main's readings by stock, and the minutes seen since the window opened.
import { useSyncExternalStore } from 'react';
import { mergeMinutes, type BookEntry, type BookReading } from '../shared/book-pressure';
import { bareCode } from '../shared/markets';
import { api } from './api';
import { useHeldForCodes } from './live-feed';

/** More than the minutes of one session. */
const MAX_MINUTES = 420;

let started = false;
const entries = new Map<string, BookEntry>();
const listeners = new Map<string, Set<() => void>>();
let anyPressure = false;
const anyListeners = new Set<() => void>();

function apply(readings: readonly BookReading[]): void {
  for (const r of readings) {
    const minutes = mergeMinutes(entries.get(r.code)?.minutes ?? [], r.minutes).slice(-MAX_MINUTES);
    entries.set(r.code, { pressure: r.pressure, minutes });
  }
  for (const r of readings) for (const l of [...(listeners.get(r.code) ?? [])]) l();
  const any = [...entries.values()].some(e => e.pressure !== null);
  if (any === anyPressure) return;
  anyPressure = any;
  for (const l of [...anyListeners]) l();
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  if (typeof api?.onBook !== 'function' || typeof api.getBookReadings !== 'function') return;
  api.onBook(apply);
  // A push that came first is newer than this answer.
  api.getBookReadings().then(all => apply(all.filter(r => !entries.has(r.code))), () => {});
}

/** The stock's pressure now, null without a book. */
export function pressureOf(code: string): number | null {
  return entries.get(bareCode(code).toUpperCase())?.pressure ?? null;
}

/** The order book reading of a single code, without allocating an array per render. */
export function useBookReading(code: string): BookEntry | undefined {
  ensureStarted();
  const norm = code === '' ? '' : bareCode(code).toUpperCase();
  const snap = () => (norm === '' ? undefined : entries.get(norm));
  return useSyncExternalStore(
    cb => {
      if (norm === '') return () => {};
      let set = listeners.get(norm);
      if (!set) { set = new Set(); listeners.set(norm, set); }
      set.add(cb);
      return () => {
        const s = listeners.get(norm);
        if (!s) return;
        s.delete(cb);
        if (s.size === 0) listeners.delete(norm);
      };
    },
    snap,
    snap,
  );
}

/** What the window holds for these codes, by code; changes only when one of them does. */
export function useBookReadings(codes: readonly string[]): Readonly<Record<string, BookEntry>> {
  ensureStarted();
  return useHeldForCodes(entries, listeners, codes);
}

/** Whether any stock has a pressure now: the watchlist then makes room for it. */
export function useAnyBookPressure(): boolean {
  ensureStarted();
  return useSyncExternalStore(cb => { anyListeners.add(cb); return () => { anyListeners.delete(cb); }; }, () => anyPressure);
}
