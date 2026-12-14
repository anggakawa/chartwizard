import { expect, it } from 'vitest';
import type { FlowView } from '../../../src/shared/foreign-flow';
import type { ChartPayload } from '../../../src/shared/ipc';
import {
  chartKey, chartReducer, consumesResetSeq, dataVersion, defaultRange, initChartState, initialChartState, isResetShortcut, parseSavedLayout, payloadMatches,
  pendingPayload, resetsRange, serializeLayout, type ChartState, type PaneState,
} from '../../../src/renderer/chart/state';

const at = (s: ChartState, i: number) => s.panes[i];
const onPane2 = (s: ChartState) => chartReducer(chartReducer(s, { type: 'setLayout', layout: 4 }), { type: 'activate', pane: 2 });
/** `s` with `f` applied to its active pane, to set up a pane state that no single action reaches. */
const withActive = (s: ChartState, f: Partial<PaneState>): ChartState =>
  ({ ...s, panes: s.panes.map((p, i) => (i === s.active ? { ...p, ...f } : p)) as ChartState['panes'] });

it('opening a ticker clears the selection and may carry a pending scanner hit', () => {
  const s1 = chartReducer(withActive(initialChartState, { selectedKey: 'k' }), { type: 'open', code: 'bbca' });
  expect(at(s1, 0)).toMatchObject({ code: 'BBCA', tf: 'D', selectedKey: null, pending: null });
  const p = { hit: { name: 'double_bottom', startDate: 20200326, endDate: 20200520, offsets: [0, 10, 20] }, afterLoad: 3 };
  expect(at(chartReducer(s1, { type: 'open', code: 'REGB', tf: 'W', pending: p }), 0)).toMatchObject({ code: 'REGB', tf: 'W', pending: p });
  // scanner hits are computed on adjusted bars, so a scanner click switches the raw view back to adjusted
  expect(chartReducer({ ...s1, adjusted: false }, { type: 'open', code: 'REGB', pending: p }).adjusted).toBe(true);
  expect(chartReducer({ ...s1, adjusted: false }, { type: 'open', code: 'REGB' }).adjusted).toBe(false);
});

it('payloadMatches accepts only the payload of the current code, timeframe and price basis', () => {
  const req = { code: 'BBCA', tf: 'D' as const, adjusted: true };
  const p = { code: 'BBCA', tf: 'D', adjusted: true } as ChartPayload;
  expect(payloadMatches(req, p)).toBe(true);
  expect([{ ...req, code: 'TLKM' }, { ...req, tf: 'W' as const }, { ...req, adjusted: false }].map(x => payloadMatches(x, p))).toEqual([false, false, false]);
});

it('timeframe or price-basis changes drop the selection; select toggles; resolvePending selects', () => {
  const s = withActive(initialChartState, { selectedKey: 'k', pending: { hit: { name: 'x', startDate: 1, endDate: 2, offsets: [0] }, afterLoad: 0 } });
  expect(at(chartReducer(s, { type: 'setTf', tf: 'W' }), 0)).toMatchObject({ tf: 'W', selectedKey: null, pending: null });
  expect(chartReducer(s, { type: 'toggleAdjusted' }).adjusted).toBe(false);
  expect(at(chartReducer(s, { type: 'toggleAdjusted' }), 0).selectedKey).toBeNull();
  expect(at(chartReducer(s, { type: 'select', key: 'k' }), 0).selectedKey).toBeNull();
  expect(at(chartReducer(s, { type: 'select', key: 'j' }), 0).selectedKey).toBe('j');
  expect(at(chartReducer(s, { type: 'resolvePending', pane: 0, key: 'm' }), 0)).toMatchObject({ selectedKey: 'm', pending: null });
});

it('a pending hit resolves only against the asked-for chart from a load started after it was opened', () => {
  const hit = { name: 'double_bottom', startDate: 20200326, endDate: 20200520, offsets: [0, 10, 20] };
  const s = chartReducer(initialChartState, { type: 'open', code: 'REGB', pending: { hit, afterLoad: 4 } });
  const pending = at(s, 0).pending;
  const req = { code: 'REGB', tf: 'D' as const, adjusted: true };
  const payload = { code: 'REGB', tf: 'D', adjusted: true } as ChartPayload;
  expect(pendingPayload(pending, req, { payload, load: 4 })).toBeNull();          // shown already when the scanner opened the hit
  expect(pendingPayload(pending, req, { payload, load: 5 })).toBe(payload);
  expect(pendingPayload(pending, req, { payload: { ...payload, code: 'BBCA' }, load: 5 })).toBeNull();
  expect(pendingPayload(pending, req, null)).toBeNull();
  expect(pendingPayload(at(chartReducer(s, { type: 'resolvePending', pane: 0, key: null }), 0).pending, req, { payload, load: 5 })).toBeNull();
});

it('open, setTf and select change only the active pane', () => {
  const s = onPane2(initialChartState);
  const opened = chartReducer(s, { type: 'open', code: 'tlkm' });
  expect(at(opened, 2).code).toBe('TLKM');
  for (const i of [0, 1, 3]) expect(at(opened, i)).toBe(at(s, i));          // same objects: those panes do not re-render
  const w = chartReducer(opened, { type: 'setTf', tf: 'W' });
  expect([at(w, 2).tf, at(w, 0).tf]).toEqual(['W', 'D']);
  expect(at(chartReducer(w, { type: 'select', key: 'k' }), 2).selectedKey).toBe('k');
  expect(at(chartReducer(w, { type: 'select', key: 'k' }), 0).selectedKey).toBeNull();
});

it('syncAll updates symbol or timeframe across every visible pane in multi-chart layouts', () => {
  const two = chartReducer(initialChartState, { type: 'setLayout', layout: 2 });
  const symSynced = chartReducer(two, { type: 'open', code: 'tlkm', syncAll: true });
  expect([at(symSynced, 0).code, at(symSynced, 1).code, at(symSynced, 2).code]).toEqual(['TLKM', 'TLKM', 'BBRI']);
  const tfSynced = chartReducer(symSynced, { type: 'setTf', tf: 'W', syncAll: true });
  expect([at(tfSynced, 0).tf, at(tfSynced, 1).tf, at(tfSynced, 2).tf]).toEqual(['W', 'W', 'D']);
});

it('resolvePending targets the named pane, whichever pane is active', () => {
  const hit = { name: 'double_bottom', startDate: 20200326, endDate: 20200520, offsets: [0, 10, 20] };
  const s = chartReducer(onPane2(initialChartState), { type: 'open', code: 'REGB', pending: { hit, afterLoad: 1 } });
  const moved = chartReducer(s, { type: 'activate', pane: 0 });
  const r = chartReducer(moved, { type: 'resolvePending', pane: 2, key: 'm' });
  expect(at(r, 2)).toMatchObject({ selectedKey: 'm', pending: null });
  expect(at(r, 0).selectedKey).toBeNull();
});

it('an intraday hit the chart no longer finds marks the pane missed until another chart, timeframe or pattern is chosen', () => {
  const hit = { name: 'double_bottom', startDate: 1_762_750_800, endDate: 1_762_772_400, offsets: [0, 10, 20] };
  const s = chartReducer(initialChartState, { type: 'open', code: 'REGB', tf: '1h', pending: { hit, afterLoad: 1 } });
  expect(at(s, 0).missed).toBe(false);
  const lost = chartReducer(s, { type: 'resolvePending', pane: 0, key: null });
  expect(at(lost, 0)).toMatchObject({ missed: true, pending: null, selectedKey: null });
  expect(at(chartReducer(s, { type: 'resolvePending', pane: 0, key: 'm' }), 0)).toMatchObject({ missed: false, selectedKey: 'm' });
  expect(at(chartReducer(lost, { type: 'resolvePending', pane: 0, key: 'm' }), 0).missed).toBe(false);
  // the message belongs to the hit opened, so another ticker, timeframe or pattern clears it
  expect(at(chartReducer(lost, { type: 'open', code: 'BBCA' }), 0).missed).toBe(false);
  expect(at(chartReducer(lost, { type: 'setTf', tf: '4h' }), 0).missed).toBe(false);
  expect(at(chartReducer(lost, { type: 'select', key: 'k' }), 0).missed).toBe(false);
  // it is not kept between runs
  expect(serializeLayout(lost)).not.toContain('missed');
  expect(parseSavedLayout(serializeLayout(lost)).panes[0].missed).toBe(false);
});

it('a daily or weekly hit the chart does not find is not marked missed', () => {
  const hit = { name: 'double_bottom', startDate: 20200326, endDate: 20200520, offsets: [0, 10, 20] };
  for (const tf of ['D', 'W'] as const) {
    const s = chartReducer(initialChartState, { type: 'open', code: 'REGB', tf, pending: { hit, afterLoad: 1 } });
    expect(at(chartReducer(s, { type: 'resolvePending', pane: 0, key: null }), 0)).toMatchObject({ missed: false, pending: null });
  }
});

it('a backtest signal (null offsets) the chart does not find marks a daily or weekly pane missed until a pattern is chosen', () => {
  const hit = { name: 'double_bottom', startDate: 20200326, endDate: 20200520, offsets: null };
  for (const tf of ['D', 'W'] as const) {
    const s = chartReducer(initialChartState, { type: 'open', code: 'REGB', tf, pending: { hit, afterLoad: 1 } });
    const lost = chartReducer(s, { type: 'resolvePending', pane: 0, key: null });
    expect(at(lost, 0)).toMatchObject({ missed: true, pending: null, selectedKey: null });
    expect(at(chartReducer(s, { type: 'resolvePending', pane: 0, key: 'm' }), 0)).toMatchObject({ missed: false, selectedKey: 'm' });
    expect(at(chartReducer(lost, { type: 'select', key: 'k' }), 0).missed).toBe(false);
    expect(at(chartReducer(lost, { type: 'open', code: 'BBCA' }), 0).missed).toBe(false);
  }
  // an intraday pane is marked as before, whatever the offsets
  const intraday = chartReducer(initialChartState, { type: 'open', code: 'REGB', tf: '1h', pending: { hit, afterLoad: 1 } });
  expect(at(chartReducer(intraday, { type: 'resolvePending', pane: 0, key: null }), 0).missed).toBe(true);
});

it('activate clears nothing and ignores panes not shown', () => {
  const s = chartReducer(onPane2(initialChartState), { type: 'select', key: 'k' });
  const back = chartReducer(chartReducer(s, { type: 'activate', pane: 0 }), { type: 'activate', pane: 2 });
  expect(at(back, 2).selectedKey).toBe('k');
  const one = chartReducer(initialChartState, { type: 'activate', pane: 3 });   // layout 1: only pane 0 is shown
  expect(one).toBe(initialChartState);
  expect(chartReducer(s, { type: 'activate', pane: 2 })).toBe(s);               // already active
});

it('shrinking the layout past the active pane activates pane 0; growing again shows the same tickers', () => {
  const s = chartReducer(onPane2(initialChartState), { type: 'open', code: 'TLKM' });
  const small = chartReducer(s, { type: 'setLayout', layout: 2 });
  expect(small.active).toBe(0);
  const big = chartReducer(small, { type: 'setLayout', layout: 4 });
  expect(big.panes.map(p => p.code)).toEqual(['JKSE.INDX', 'BBCA', 'TLKM', 'BMRI']);
  expect(chartReducer(big, { type: 'setLayout', layout: 4 })).toBe(big);
});

it('toggleAdjusted clears every pane\'s selection and pending hit', () => {
  const hit = { name: 'x', startDate: 1, endDate: 2, offsets: [0] };
  let s = chartReducer(onPane2(initialChartState), { type: 'open', code: 'REGB', pending: { hit, afterLoad: 0 } });
  s = chartReducer(chartReducer(s, { type: 'activate', pane: 1 }), { type: 'select', key: 'k' });
  const t = chartReducer(s, { type: 'toggleAdjusted' });
  expect(t.panes.every(p => p.selectedKey === null && p.pending === null)).toBe(true);
});

it('pendingPayload resolves per pane request', () => {
  const hit = { name: 'double_bottom', startDate: 20200326, endDate: 20200520, offsets: [0, 10, 20] };
  const pending = { hit, afterLoad: 4 };
  const req = { code: 'REGB', tf: 'D' as const, adjusted: true };
  const payload = { code: 'REGB', tf: 'D', adjusted: true } as ChartPayload;
  expect(pendingPayload(pending, req, { payload, load: 4 })).toBeNull();
  expect(pendingPayload(pending, req, { payload, load: 5 })).toBe(payload);
  expect(pendingPayload(pending, { ...req, code: 'BBCA' }, { payload, load: 5 })).toBeNull();
  expect(pendingPayload(null, req, { payload, load: 5 })).toBeNull();
});

const pane = (code: string, tf: 'D' | 'W' = 'D') => ({ code, tf, selectedKey: null, pending: null, missed: false });
const DEFAULTS = [pane('JKSE.INDX'), pane('BBCA'), pane('BBRI'), pane('BMRI')];

it('a saved layout round-trips; codes are uppercased', () => {
  const s = chartReducer(chartReducer(onPane2(initialChartState), { type: 'open', code: 'tlkm' }), { type: 'setTf', tf: 'W' });
  expect(parseSavedLayout(serializeLayout(s))).toEqual({ layout: 4, active: 2, panes: [DEFAULTS[0], DEFAULTS[1], pane('TLKM', 'W'), DEFAULTS[3]] });
  expect(parseSavedLayout('{"layout":2,"active":1,"panes":[{"code":"asii","tf":"W"}]}').panes[0]).toEqual(pane('ASII', 'W'));
  expect(initChartState(serializeLayout(s))).toEqual({ ...initialChartState, layout: 4, active: 2, panes: s.panes });
});

it('a bad saved layout falls back field by field', () => {
  expect(parseSavedLayout(null)).toEqual({ layout: 1, active: 0, panes: DEFAULTS });
  expect(parseSavedLayout('not json')).toEqual({ layout: 1, active: 0, panes: DEFAULTS });
  expect(parseSavedLayout('{"layout":3,"active":0,"panes":[]}').layout).toBe(1);
  expect(parseSavedLayout('{"layout":2,"active":2,"panes":[]}').active).toBe(0);      // pane 2 is not shown in layout 2
  expect(parseSavedLayout('{"layout":4,"active":1.5,"panes":[]}').active).toBe(0);
  const mixed = parseSavedLayout('{"layout":4,"active":0,"panes":[{"code":"","tf":"D"},{"code":"TLKM","tf":"M"},{"code":"ASII","tf":"W"},7,{"code":"X"}]}');
  expect(mixed.panes).toEqual([DEFAULTS[0], DEFAULTS[1], pane('ASII', 'W'), DEFAULTS[3]]);   // the fifth pane is ignored
});

it('the view resets to the latest bars for a new code, timeframe or price basis, or bars where there were none', () => {
  const key = (code: string, tf: 'D' | 'W', adjusted: boolean) => chartKey({ code, tf, adjusted });
  const a = { key: key('BBCA', 'D', true), bars: 300 };
  expect(resetsRange(null, a)).toBe(true);
  expect(resetsRange(a, { ...a, bars: 301 })).toBe(false);             // a new bar or new thresholds: the user's range stays
  expect(resetsRange(a, a)).toBe(false);
  expect([key('TLKM', 'D', true), key('BBCA', 'W', true), key('BBCA', 'D', false)].map(k => resetsRange(a, { key: k, bars: 300 })))
    .toEqual([true, true, true]);
  expect(resetsRange({ ...a, bars: 0 }, a)).toBe(true);
  expect(resetsRange(a, { ...a, bars: 0 })).toBe(false);               // nothing to show
});

it('consumesResetSeq fires once the requested chart has loaded bars, including re-clicks on the same ticker', () => {
  const bbca = { key: chartKey({ code: 'BBCA', tf: 'D', adjusted: true }), bars: 300 };
  const ppgl = { key: chartKey({ code: 'PPGL', tf: 'D', adjusted: true }), bars: 220 };
  // Same sequence already consumed: a live bar or status reload does not reset.
  expect(consumesResetSeq(1, 1, bbca, bbca.key)).toBe(false);
  // Re-clicking the already-open ticker consumes the new reset sequence immediately.
  expect(consumesResetSeq(2, 1, bbca, bbca.key)).toBe(true);
  // Clicking a different ticker does not consume while the old ticker's bars are still on screen.
  expect(consumesResetSeq(2, 1, bbca, ppgl.key)).toBe(false);
  // Once the new ticker's bars arrive, it consumes cleanly.
  expect(consumesResetSeq(2, 1, ppgl, ppgl.key)).toBe(true);
  // Empty or missing payload never consumes the reset.
  expect(consumesResetSeq(2, 1, null, ppgl.key)).toBe(false);
  expect(consumesResetSeq(2, 1, { ...ppgl, bars: 0 }, ppgl.key)).toBe(false);
});

it('clicking the timeframe already shown keeps the selection', () => {
  const s = withActive(initialChartState, { selectedKey: 'k' });
  expect(chartReducer(s, { type: 'setTf', tf: 'D' })).toBe(s);
});

it('filters: kind toggles, score clamped to 0..1, reversal toggle', () => {
  const s = chartReducer(initialChartState, { type: 'toggleKind', kind: 'candle' });
  expect(s.filter.kinds).toEqual({ classic: true, level: true, candle: false, divergence: true });
  expect(chartReducer(s, { type: 'setMinScore', value: 1.4 }).filter.minScore).toBe(1);
  expect(chartReducer(s, { type: 'setMinScore', value: -1 }).filter.minScore).toBe(0);
  expect(chartReducer(s, { type: 'toggleReversal' }).filter.reversalConfirmed).toBe(true);
});

it('the default view is the latest 180 bars with 8 empty bars after them', () => {
  expect(defaultRange(300)).toEqual({ from: 120, to: 308 });
  expect(defaultRange(50)).toEqual({ from: -130, to: 58 });     // a short history: the whole of it, room on the left
});

it('Alt+R is the reset shortcut, without other modifiers, in either case', () => {
  const k = (key: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) =>
    isResetShortcut({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });
  expect([k('r', { altKey: true }), k('R', { altKey: true })]).toEqual([true, true]);
  expect([k('r'), k('r', { altKey: true, ctrlKey: true }), k('r', { altKey: true, shiftKey: true }), k('t', { altKey: true })])
    .toEqual([false, false, false, false]);
});

it('dataVersion changes with new final bars, a live refresh and a pruned live day', () => {
  const live = (asOf: number) => ({ date: 20261012, asOf, count: 905 });
  const v = (latestDate: number | null, l: ReturnType<typeof live> | null) => dataVersion({ latestDate, live: l });
  expect(v(20261009, live(1000))).toBe(v(20261009, live(1000)));
  expect(v(20261009, live(2000))).not.toBe(v(20261009, live(1000)));
  expect(v(20261009, null)).not.toBe(v(20261009, live(1000)));
  expect(v(20261012, null)).not.toBe(v(20261009, null));
  expect(dataVersion(null)).toBe(v(null, null));
});
it('dataVersion changes when foreign flow is switched or a flow step finishes, and not otherwise', () => {
  const attempt = (at: number) => ({ at, outcome: 'ok' as const, stored: 3, message: 'stored 3 days' });
  const flow = (o: Partial<FlowView> = {}): FlowView => ({ enabled: true, stored: 3, wanted: 60, through: 20261009, lastAttempt: attempt(1000), ...o });
  const v = (f: FlowView) => dataVersion({ latestDate: 20261009, live: null, flow: f });
  expect(v(flow())).toBe(v(flow()));
  expect(v(flow({ enabled: false }))).not.toBe(v(flow()));
  expect(v(flow({ stored: 4 }))).not.toBe(v(flow()));
  expect(v(flow({ lastAttempt: attempt(2000) }))).not.toBe(v(flow()));
  expect(v(flow({ lastAttempt: null }))).not.toBe(v(flow()));
  // What the chart does not draw from: the wanted count, the through date and the rest of the attempt.
  expect(v(flow({ wanted: 61, through: 20261012, lastAttempt: { at: 1000, outcome: 'failed', stored: 9, message: 'x' } }))).toBe(v(flow()));
});

it('dataVersion changes with the live order-flow counter given beside the status, and not with anything else of it', () => {
  const s = { latestDate: 20261009, live: null, orderflow: { version: 3 } };
  expect(dataVersion(s, 1)).not.toBe(dataVersion(s));
  expect(dataVersion(s, 2)).not.toBe(dataVersion(s, 1));
  expect(dataVersion(s, 0)).toBe(dataVersion(s));
  expect(dataVersion({ ...s, orderflow: { version: 4 } }, 1)).not.toBe(dataVersion(s, 1));
});

it('the data version changes with the flow version, and a status without it reads as 0', () => {
  const arthara = (flowVersion: number) => ({ running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion });
  const v = (flowVersion?: number) => dataVersion({ latestDate: 20261009, live: null, ...(flowVersion === undefined ? {} : { arthara: arthara(flowVersion) }) });
  expect(v(1)).toBe(v(1));
  expect(v(2)).not.toBe(v(1));
  expect(v()).toBe(v(0));
});

it('restores a pane on any chart timeframe and rejects the rest', () => {
  const raw = JSON.stringify({ layout: 2, active: 0, panes: [{ code: 'bbca', tf: '15m' }, { code: 'TLKM', tf: '2m' }] });
  const { panes } = parseSavedLayout(raw);
  expect([panes[0].code, panes[0].tf]).toEqual(['BBCA', '15m']);
  expect(panes[1]).toEqual(parseSavedLayout(null).panes[1]);
});
