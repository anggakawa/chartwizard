// The chart tab's state: the chart panes (a ticker and timeframe each), the pattern filter and each pane's selected pattern.
// Pure: no DOM, no window.idx.
import { INDEX_CODE } from '../../shared/data-types';
import type { PatternKind } from '../../engine/index';
import { isIntradayTf } from '../../shared/intraday';
import { isChartTf, type AppStatus, type ChartPayload, type ChartRequest, type ChartTf } from '../../shared/ipc';
import type { ChartFilter } from './overlays';

/**
 * A scanner hit to select once its chart has loaded. The scanner knows it by name and dates, not by bar index, plus its
 * points' `pointOffsets`, which tell apart hits that share a name and both dates. A backtest signal has null offsets: it stores
 * no points, so it is matched by name and start date alone.
 */
export type PendingHit = { name: string; startDate: number; endDate: number; offsets: number[] | null };
/** A pending hit, and the number of the last chart load started before it was opened (loads are numbered from 1). */
export type PendingOpen = { hit: PendingHit; afterLoad: number };
/** A payload and the number of the load that produced it. */
export type LoadedChart = { payload: ChartPayload; load: number };
/** How many charts the tab shows: the first 1, 2 or 4 panes. */
export type Layout = 1 | 2 | 4;
export const LAYOUTS: readonly Layout[] = [1, 2, 4];
/**
 * One chart pane: its ticker and timeframe, and what is selected on it. `missed` is true once an intraday Scanner hit (the
 * pattern moved on since the scan) or a backtest signal on any timeframe (the pattern changed after the signal day) opened on it
 * was not among the chart's own hits, until another chart, timeframe or pattern is chosen; it is not saved. A daily or weekly
 * Scanner hit never sets it, so on such a pane it always comes from a backtest open.
 */
export type PaneState = { code: string; tf: ChartTf; selectedKey: string | null; pending: PendingOpen | null; missed: boolean };
/** There are always four panes; the layout decides how many are shown, and the ones beyond it keep their tickers. */
export type Panes = [PaneState, PaneState, PaneState, PaneState];
/** The price basis and the pattern filter are shared by all panes. */
export type ChartState = { layout: Layout; active: number; panes: Panes; adjusted: boolean; filter: ChartFilter };
/** The part of the state that is kept between runs. */
export type SavedLayout = Pick<ChartState, 'layout' | 'active' | 'panes'>;
export type ChartAction =
  | { type: 'open'; code: string; tf?: ChartTf; pending?: PendingOpen; syncAll?: boolean }
  | { type: 'setTf'; tf: ChartTf; syncAll?: boolean }
  | { type: 'toggleAdjusted' }
  | { type: 'toggleKind'; kind: PatternKind } | { type: 'setMinScore'; value: number } | { type: 'toggleReversal' }
  | { type: 'select'; key: string | null } | { type: 'resolvePending'; pane: number; key: string | null }
  | { type: 'activate'; pane: number } | { type: 'setLayout'; layout: Layout };

const newPane = (code: string, tf: ChartTf = 'D'): PaneState => ({ code, tf, selectedKey: null, pending: null, missed: false });
const DEFAULT_PANES: Panes = [newPane(INDEX_CODE), newPane('BBCA'), newPane('BBRI'), newPane('BMRI')];

export const initialChartState: ChartState = {
  layout: 1, active: 0, panes: DEFAULT_PANES, adjusted: true,
  filter: { kinds: { classic: true, level: true, candle: true, divergence: true }, minScore: 0, reversalConfirmed: false },
};

/** The pane being worked on: the one the search, the timeframe and the pattern list act on. */
export function activePane(s: ChartState): PaneState {
  return s.panes[s.active];
}

/** `s` with pane `i` replaced by `f` of it; the other panes keep their objects, so they do not re-render. */
function withPane(s: ChartState, i: number, f: (p: PaneState) => PaneState): ChartState {
  return { ...s, panes: s.panes.map((p, j) => (j === i ? f(p) : p)) as Panes };
}

export function chartReducer(s: ChartState, a: ChartAction): ChartState {
  switch (a.type) {
    case 'open': {
      // Scanner hits are computed on adjusted bars; on raw bars `findMatchingHit` would miss them.
      const code = a.code.toUpperCase();
      if (a.syncAll && s.layout > 1) {
        return {
          ...s,
          panes: s.panes.map((p, i) => (i < s.layout
            ? { ...p, code, tf: i === s.active ? (a.tf ?? p.tf) : p.tf, selectedKey: null, pending: i === s.active ? (a.pending ?? null) : null, missed: false }
            : p)) as Panes,
          adjusted: a.pending ? true : s.adjusted,
        };
      }
      return {
        ...withPane(s, s.active, p => ({ ...p, code, tf: a.tf ?? p.tf, selectedKey: null, pending: a.pending ?? null, missed: false })),
        adjusted: a.pending ? true : s.adjusted,
      };
    }
    case 'setTf':
      if (a.syncAll && s.layout > 1) {
        return {
          ...s,
          panes: s.panes.map((p, i) => (i < s.layout && p.tf !== a.tf
            ? { ...p, tf: a.tf, selectedKey: null, pending: null, missed: false }
            : p)) as Panes,
        };
      }
      // Clicking the timeframe already shown changes nothing, so it keeps the selection.
      return a.tf === activePane(s).tf ? s : withPane(s, s.active, p => ({ ...p, tf: a.tf, selectedKey: null, pending: null, missed: false }));
    case 'toggleAdjusted':
      // Every pane's bars change, so no pane keeps a selection or a hit waiting for the old bars.
      return { ...s, adjusted: !s.adjusted, panes: s.panes.map(p => ({ ...p, selectedKey: null, pending: null })) as Panes };
    case 'toggleKind':
      return { ...s, filter: { ...s.filter, kinds: { ...s.filter.kinds, [a.kind]: !s.filter.kinds[a.kind] } } };
    case 'setMinScore':
      return { ...s, filter: { ...s.filter, minScore: Math.min(1, Math.max(0, a.value)) } };
    case 'toggleReversal':
      return { ...s, filter: { ...s.filter, reversalConfirmed: !s.filter.reversalConfirmed } };
    case 'select':
      return withPane(s, s.active, p => ({ ...p, selectedKey: p.selectedKey === a.key ? null : a.key, missed: false }));
    case 'resolvePending':
      // Arrives after a load, when another pane may have become the active one. A hit the chart no longer has is said when it
      // came from an intraday list (which can be hours old) or from the backtest (null offsets: its pattern may have changed
      // after the signal day); a daily or weekly Scanner hit is not.
      return withPane(s, a.pane, p => ({
        ...p, selectedKey: a.key, pending: null, missed: a.key === null && (isIntradayTf(p.tf) || p.pending?.hit.offsets === null),
      }));
    case 'activate':
      // Only a shown pane can be active.
      return a.pane === s.active || !Number.isInteger(a.pane) || a.pane < 0 || a.pane >= s.layout ? s : { ...s, active: a.pane };
    case 'setLayout':
      return a.layout === s.layout ? s : { ...s, layout: a.layout, active: s.active >= a.layout ? 0 : s.active };
  }
}

/** The chart pane `pane` asks for: its code and timeframe, on the shared price basis. */
export function paneRequest(s: ChartState, pane: number): ChartRequest {
  const { code, tf } = s.panes[pane];
  return { code, tf, adjusted: s.adjusted };
}

/** Whether `p` is the chart `req` asks for: a response for an earlier code, timeframe or price basis is not. */
export function payloadMatches(req: ChartRequest, p: ChartPayload): boolean {
  return chartKey(req) === chartKey(p);
}

/**
 * The payload to resolve a pane's `pending` hit against, or null to wait: the asked-for chart's (`req`), from a load started
 * after the hit was opened. Never the payload already shown when the scanner opened it, which may predate the rescan that
 * stored the hit.
 */
export function pendingPayload(pending: PendingOpen | null, req: ChartRequest, loaded: LoadedChart | null): ChartPayload | null {
  if (pending === null || loaded === null || loaded.load <= pending.afterLoad || !payloadMatches(req, loaded.payload)) return null;
  return loaded.payload;
}

/** A saved pane, or null if it is not an object with a non-empty code and a timeframe of D or W. */
function parsePane(raw: unknown): PaneState | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { code, tf } = raw as Record<string, unknown>;
  if (typeof code !== 'string' || code.trim() === '' || !isChartTf(tf)) return null;
  return newPane(code.trim().toUpperCase(), tf);
}

/**
 * The layout saved by `serializeLayout`, field by field: anything missing or invalid takes its default, so one bad pane does
 * not cost the others, and unreadable text costs only the defaults.
 */
export function parseSavedLayout(raw: string | null): SavedLayout {
  let data: unknown = null;
  try {
    data = raw === null ? null : JSON.parse(raw);
  } catch {
    // not JSON: all defaults
  }
  const saved = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const layout = LAYOUTS.find(l => l === saved.layout) ?? 1;
  const active = typeof saved.active === 'number' && Number.isInteger(saved.active) && saved.active >= 0 && saved.active < layout ? saved.active : 0;
  const list: unknown[] = Array.isArray(saved.panes) ? saved.panes : [];
  const panes = DEFAULT_PANES.map((d, i) => parsePane(list[i]) ?? d) as Panes;
  return { layout, active, panes };
}

/** The part of the state to keep: the layout, the active pane and each pane's ticker and timeframe, not what is selected. */
export function serializeLayout(s: ChartState): string {
  return JSON.stringify({ layout: s.layout, active: s.active, panes: s.panes.map(({ code, tf }) => ({ code, tf })) });
}

/** The initial state: the defaults with the saved layout (the raw stored text, or null) on top. */
export function initChartState(raw: string | null): ChartState {
  return { ...initialChartState, ...parseSavedLayout(raw) };
}

/** Which chart a payload or request is: code, timeframe and price basis. */
export function chartKey(c: ChartRequest): string {
  return `${c.code}:${c.tf}:${c.adjusted ? 'adj' : 'raw'}`;
}

/** The chart on screen: its `chartKey` and how many bars it has. */
export type ShownBars = { key: string; bars: number };

/**
 * Whether showing `next` after `prev` resets the view to the latest bars: a new code, timeframe or price basis does, and so do
 * bars where there were none. A reload of the same chart (a new day's bar, new engine thresholds) keeps the user's range.
 */
export function resetsRange(prev: ShownBars | null, next: ShownBars): boolean {
  return next.bars > 0 && (prev === null || prev.key !== next.key || prev.bars === 0);
}

/**
 * Whether an explicit symbol-open / recenter signal (`resetSeq`) should be applied now for `shown`:
 * only once bars are loaded, `resetSeq` has advanced past `consumedSeq`, and `shown` matches `expectedKey`
 * (so opening a different ticker waits for that ticker's bars instead of resetting the previous ticker's view).
 */
export function consumesResetSeq(
  resetSeq: number,
  consumedSeq: number,
  shown: ShownBars | null,
  expectedKey: string | null,
): boolean {
  return resetSeq !== consumedSeq && shown !== null && shown.bars > 0 && (expectedKey === null || shown.key === expectedKey);
}

/** How many of the latest bars a chart opens on, and the empty bars it leaves after the last one. */
export const DEFAULT_VIEW_BARS = 180;
export const DEFAULT_VIEW_RIGHT = 8;

/** The view a chart of `bars` bars opens on, and that Reset chart view goes back to: the latest bars and a little room after them. */
export function defaultRange(bars: number): { from: number; to: number } {
  return { from: bars - DEFAULT_VIEW_BARS, to: bars + DEFAULT_VIEW_RIGHT };
}

/** Alt+R, TradingView's shortcut for Reset chart view; any other modifier makes it a different shortcut. */
export function isResetShortcut(e: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): boolean {
  return e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'r';
}

/**
 * What the shown bars depend on in the status: the final data date, the live bars' quote time and foreign flow's switch, stored
 * days and last attempt. The chart reloads when it changes, so a live refresh, the final bars replacing the live ones, a pruned
 * live day, foreign flow switched on or off, or a flow step that finished after the bars were stored all show up on the open chart.
 */
export function dataVersion(
  s: (Pick<AppStatus, 'latestDate' | 'live'> & {
    flow?: AppStatus['flow']; arthara?: Pick<AppStatus['arthara'], 'flowVersion'>; orderflow?: Pick<AppStatus['orderflow'], 'version'>;
  }) | null,
  /** `AppStatus.orderflowLive`: only the chart passes it, so the tabs' status does not change with it. */
  orderflowLive = 0,
): string {
  const f = s?.flow;
  return `${s?.latestDate ?? 'none'}:${s?.live?.date ?? 0}:${s?.live?.asOf ?? 0}:${f?.enabled ? 1 : 0}:${f?.stored ?? 0}:${f?.lastAttempt?.at ?? 0}`
    + `:${s?.arthara?.flowVersion ?? 0}${s?.orderflow?.version ? `:${s.orderflow.version}` : ''}${orderflowLive ? `:live${orderflowLive}` : ''}`;
}
