// Manages overlaid comparison symbols on the active chart pane, caching loaded bar payloads by (code, tf, adjusted, version).
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Bar } from '../../engine/index';
import type { ChartTf, TickerItem } from '../../shared/ipc';
import { api } from '../api';
import { errorText } from '../format';
import { COMPARE_COLORS, MAX_COMPARE, type CompareBarSeries } from './compare';

export const NO_COMPARE: readonly CompareBarSeries[] = [];

type Entry = { code: string; color: string };
type LoadedMap = Record<string, { key: string; name: string; bars: readonly Bar[]; error: string | null }>;

const MAX_COMPARE_CACHE = 16;
const compareCache = new Map<string, { name: string; bars: readonly Bar[] }>();

function cacheGet(key: string): { name: string; bars: readonly Bar[] } | undefined {
  const hit = compareCache.get(key);
  if (!hit) return undefined;
  compareCache.delete(key);
  compareCache.set(key, hit);
  return hit;
}

function cacheSet(key: string, val: { name: string; bars: readonly Bar[] }): void {
  if (compareCache.has(key)) compareCache.delete(key);
  else if (compareCache.size >= MAX_COMPARE_CACHE) {
    const oldest = compareCache.keys().next().value;
    if (oldest !== undefined) compareCache.delete(oldest);
  }
  compareCache.set(key, val);
}

export type CompareController = {
  codes: readonly string[];
  series: readonly CompareBarSeries[];
  add(code: string): void;
  remove(code: string): void;
  clear(): void;
};

export function useCompareSymbols(
  tf: ChartTf,
  adjusted: boolean,
  version: string,
  tickers: readonly TickerItem[],
): CompareController {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loaded, setLoaded] = useState<LoadedMap>({});

  const names = useMemo(() => new Map(tickers.map(t => [t.code.toUpperCase(), t.name])), [tickers]);

  const add = useCallback((rawCode: string) => {
    const code = rawCode.trim().toUpperCase();
    if (!code) return;
    setEntries(prev => {
      if (prev.some(e => e.code === code) || prev.length >= MAX_COMPARE) return prev;
      const used = new Set(prev.map(e => e.color));
      const color = COMPARE_COLORS.find(c => !used.has(c)) ?? COMPARE_COLORS[prev.length % COMPARE_COLORS.length];
      return [...prev, { code, color }];
    });
  }, []);

  const remove = useCallback((code: string) => {
    const up = code.toUpperCase();
    setEntries(prev => prev.filter(e => e.code !== up));
  }, []);

  const clear = useCallback(() => setEntries([]), []);

  const joinedCodes = entries.map(e => e.code).join(',');
  useEffect(() => {
    if (entries.length === 0) return;
    let alive = true;
    for (const { code } of entries) {
      const reqKey = `${code}:${tf}:${adjusted ? 'adj' : 'raw'}|${version}`;
      const hit = cacheGet(reqKey);
      if (hit) {
        setLoaded(prev => (prev[code]?.key === reqKey ? prev : { ...prev, [code]: { key: reqKey, ...hit, error: null } }));
        continue;
      }
      api.loadChart({ code, tf, adjusted, skipPatterns: true }).then(
        payload => {
          if (!alive) return;
          const val = { name: payload.name || code, bars: payload.bars };
          if (payload.bars.length > 0 && payload.notice === null) cacheSet(reqKey, val);
          setLoaded(prev => ({ ...prev, [code]: { key: reqKey, ...val, error: payload.notice } }));
        },
        err => {
          if (!alive) return;
          setLoaded(prev => ({ ...prev, [code]: { key: reqKey, name: names.get(code) ?? code, bars: [], error: errorText(err) } }));
        },
      );
    }
    return () => { alive = false; };
  }, [joinedCodes, tf, adjusted, version]);

  const codes = useMemo(() => entries.map(e => e.code), [entries]);
  const series = useMemo<readonly CompareBarSeries[]>(() => {
    if (entries.length === 0) return NO_COMPARE;
    return entries.map(({ code, color }) => {
      const reqKey = `${code}:${tf}:${adjusted ? 'adj' : 'raw'}|${version}`;
      const cur = loaded[code];
      const fresh = cur !== undefined && cur.key === reqKey;
      return {
        code,
        name: fresh ? cur.name : (names.get(code) ?? code),
        color,
        bars: fresh ? cur.bars : [],
        loading: !fresh,
        error: fresh ? cur.error : null,
      };
    });
  }, [entries, loaded, tf, adjusted, version, names]);

  return { codes, series, add, remove, clear };
}
