// The indicators the user added: kept in this window's local storage, so they stay across tickers and restarts, with
// RSI added once for profiles from before it was an indicator.
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  addonIndicatorDefsVersion, adoptEnginePeriod, availableInstances, defaultParams, distinctStyles, indicatorDef, migrateRsi,
  parseSaved, subscribeAddonIndicators, withPreview, type IndicatorInstance, type IndicatorPreview,
} from './indicators';
import { moveAmongShown } from './reorder';

export const INDICATORS_KEY = 'idx-chart.indicators.v1';
/**
 * Set once the RSI migration has run, so a user who removes the RSI does not get it back: `done`, or `pending:<uid>` while
 * the added RSI waits for the first chart to tell it the engine's RSI period.
 */
const RSI_MIGRATED_KEY = 'idx-chart.rsi-indicator.v1';
const PENDING = 'pending:';

export const newUid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** The saved list with the RSI migration applied, and the uid of an added RSI that still needs the engine's period. */
type Loaded = { list: IndicatorInstance[]; pending: string | null };

function loadIndicators(): Loaded {
  let saved: string | null = null, flag: string | null = null;
  try {
    saved = localStorage.getItem(INDICATORS_KEY);
    flag = localStorage.getItem(RSI_MIGRATED_KEY);
  } catch {
    // storage unavailable: start from none, with the RSI
  }
  if (flag?.startsWith(PENDING)) return { list: parseSaved(saved), pending: flag.slice(PENDING.length) };
  // Pure: StrictMode runs a state initializer twice, so the flag is written with the list, in the save effect.
  const parsed = parseSaved(saved);
  const list = migrateRsi(parsed, flag === 'done', newUid());
  return { list, pending: list === parsed ? null : list[0].uid };
}

export type Indicators = {
  /** The saved instances whose indicator is available (an add-on's may not be); `shown` is what the charts draw. */
  saved: IndicatorInstance[]; shown: IndicatorInstance[];
  /** Adds a default copy of indicator `id` and returns its uid, or null for an unknown id. */
  add(id: string): string | null;
  update(uid: string, f: (i: IndicatorInstance) => IndicatorInstance): void;
  remove(uid: string): void; toggle(uid: string): void;
  /** Moves indicator `uid` to index `to` of the list: its legend row, and its pane among the indicator panes. */
  move(uid: string, to: number): void;
  /** Shows a settings dialog's values on the charts without saving them; null puts the saved ones back. */
  setPreview(p: IndicatorPreview | null): void;
  /** The engine's RSI period, from a loaded chart: the RSI the migration added takes it, once, if still untouched. */
  adoptRsiPeriod(rsiPeriod: number): void;
};

export function useIndicators(): Indicators {
  const [loaded] = useState(loadIndicators);
  // Every saved instance, an unavailable add-on's too, so that it is still there when the add-on comes back.
  const [all, setAll] = useState<IndicatorInstance[]>(loaded.list);
  const defsRev = useSyncExternalStore(subscribeAddonIndicators, addonIndicatorDefsVersion);
  const saved = useMemo(() => availableInstances(all), [all, defsRev]);
  const [pending, setPending] = useState<string | null>(loaded.pending);
  // Never saved: only OK, through `update`, writes the dialog's values.
  const [preview, setPreview] = useState<IndicatorPreview | null>(null);
  const shown = useMemo(() => withPreview(saved, preview), [saved, preview]);

  useEffect(() => {
    try {
      localStorage.setItem(INDICATORS_KEY, JSON.stringify(all));
      localStorage.setItem(RSI_MIGRATED_KEY, pending === null ? 'done' : `${PENDING}${pending}`);
    } catch {
      // not saved: the indicators still apply until the app closes, and the migration adds nothing to a list with an RSI
    }
  }, [all, pending]);

  const add = useCallback((id: string) => {
    const def = indicatorDef(id);
    if (!def) return null;
    const uid = newUid();
    // A second copy of an indicator takes colours the copies already on the chart do not use.
    setAll(list => {
      const params = defaultParams(def);
      return [...list, { uid, id, params, hidden: false, styles: distinctStyles(def, params, list) }];
    });
    return uid;
  }, []);
  const update = useCallback((uid: string, f: (i: IndicatorInstance) => IndicatorInstance) =>
    setAll(list => list.map(i => (i.uid === uid ? f(i) : i))), []);
  const remove = useCallback((uid: string) => setAll(list => list.filter(i => i.uid !== uid)), []);
  const toggle = useCallback((uid: string) => update(uid, i => ({ ...i, hidden: !i.hidden })), [update]);
  const move = useCallback((uid: string, to: number) => setAll(list => moveAmongShown(list, availableInstances(list), uid, to)), []);
  const adoptRsiPeriod = useCallback((rsiPeriod: number) => {
    if (pending === null) return;
    setAll(list => adoptEnginePeriod(list, pending, rsiPeriod));
    setPending(null);
  }, [pending]);

  return { saved, shown, add, update, remove, toggle, move, setPreview, adoptRsiPeriod };
}
