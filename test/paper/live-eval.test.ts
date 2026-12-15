// The live evaluation as a chart drives it: a delayed provider's bars with the real-time quote laid over them.
import { describe, expect, it } from 'vitest';
import { minuteKey } from '../../src/shared/bar-time';
import type { ChartPayload } from '../../src/shared/ipc';
import { applyLiveQuoteToPayload, type LiveTickerQuote } from '../../src/shared/live-feed';
import { parseEvaluateBarsRequest, type PaperState } from '../../src/shared/paper';
import { createEmptyPaperState, modifyPendingOrder, placeOrder, updateBrackets } from '../../src/shared/paper-engine';
import { evaluateBars, planLiveEvaluation, seenKey, type LiveView, type OhlcBar } from '../../src/shared/paper-eval';

const DAY = 20261215;
const key = (hhmm: number) => DAY * 10000 + hhmm;
/** Unix seconds of a WIB minute on 2026-12-15. */
const sec = (hhmm: number) => Date.UTC(2026, 11, 15, Math.floor(hhmm / 100) - 7, hhmm % 100) / 1000;
const bar = (hhmm: number, o: number, h: number, l: number, c: number) => ({ t: key(hhmm), o, h, l, c, v: 100 });

function long(over: Partial<Parameters<typeof placeOrder>[1]> = {}): PaperState {
  return placeOrder(createEmptyPaperState(1000), {
    code: 'BUAT', side: 'buy', orderType: 'market', qty: 67_500, price: 148, currentPrice: 148,
    barTime: key(905), seenAt: key(908), sl: 146, tp: 154, ...over,
  });
}

/** What the main process does with the plan, the trip over IPC included. */
function run(state: PaperState, view: LiveView, nowMs: number) {
  const req = planLiveEvaluation(state, view, nowMs);
  if (req === null) return { state, events: [], asked: false };
  const { code, bars, ...opts } = parseEvaluateBarsRequest(structuredClone(req));
  return { ...evaluateBars(state, code, bars, opts), asked: true };
}

const realtime = (bars: OhlcBar[], hhmm: number, loadedTo?: number): LiveView =>
  ({ code: 'BUAT', bars, loadedTo, live: { asOf: sec(hhmm), source: 'realtime' } });

describe('live paper evaluation', () => {
  it('stops out on the real-time quote while the loaded bars are still minutes behind it', () => {
    // As seen on BUAT: the provider's 1m bars end at 09:07, the add-on's quote is already at 145 at 09:17.
    const loaded: ChartPayload = {
      code: 'BUAT', name: 'BUAT', tf: '1m', adjusted: true, rsiPeriod: 14, hits: [], detectorErrors: [], notice: null, flow: { state: 'off' }, orderflow: { state: 'off', fetching: false },
      bars: [bar(905, 150, 151, 148, 148), bar(906, 148, 149, 148, 149), bar(907, 149, 149, 147, 147)],
      live: { date: DAY, asOf: sec(907) },
    };
    const quote: LiveTickerQuote = {
      code: 'BUAT', date: DAY, asOf: sec(917), lastPrice: 145, open: 146, high: 153, low: 141, volumeShares: 1, hasSessionVolume: true,
      prevClose: 147, changePct: null, lastSide: null, source: 'arthara',
      minutes: [bar(916, 147, 147, 146.5, 146.5), bar(917, 146.5, 146.5, 145, 145)],
    };
    const nowMs = sec(917) * 1000;
    const shown = applyLiveQuoteToPayload(loaded, quote, nowMs);
    const res = run(long(), { code: 'BUAT', bars: shown.bars, loadedTo: loaded.bars.at(-1)!.t, live: shown.live }, nowMs);
    expect(res.events).toMatchObject([{ kind: 'sl', price: 146, barTime: key(917), netPnl: -135_000 }]);
    expect(res.state.positions).toHaveLength(0);
    expect(res.state.accounts.IDR.balance).toBe(100_000_000 - 135_000);
  });

  it('stops out inside the entry bar on the latest price, not on that bar\'s low from before the entry', () => {
    const s = long({ barTime: key(908) });
    const before = run(s, realtime([bar(908, 141, 149, 141, 147)], 908), sec(908) * 1000);
    expect(before.asked).toBe(false);
    const after = run(s, realtime([bar(908, 141, 149, 141, 145)], 908), sec(908) * 1000);
    expect(after.events).toMatchObject([{ kind: 'sl', price: 145, barTime: key(908) }]);
  });

  it('ignores 1m bars from before an entry made on a coarser chart', () => {
    // Bought at 09:08 on the 5m chart, whose bar opened 09:05; then the 1m chart shows the dip of 09:06.
    const bars = [bar(906, 148, 148, 141, 147), bar(907, 147, 148, 147, 148), bar(908, 148, 148, 148, 148), bar(909, 148, 149, 147, 148)];
    const res = run(long(), realtime(bars, 909), sec(909) * 1000);
    expect(res.events).toEqual([]);
    expect(res.state.positions).toHaveLength(1);
  });

  it('does not trigger a stop on what the price did before the stop was set', () => {
    const bars = [bar(909, 148, 148, 144, 148)];
    let s = long({ sl: null });
    s = updateBrackets(s, { code: 'BUAT', sl: 146, tp: 154, seenAt: key(909) }, 148);
    expect(run(s, realtime(bars, 909), sec(909) * 1000).asked).toBe(false);
    const next = run(s, realtime([...bars, bar(910, 148, 148, 146, 147)], 910), sec(910) * 1000);
    expect(next.events).toMatchObject([{ kind: 'sl', price: 146, barTime: key(910) }]);
  });

  it('still checks bars a delayed provider delivers behind the live quote', () => {
    const gap = run(long(), realtime([bar(908, 148, 148, 148, 148), bar(916, 148, 148, 147, 147), bar(917, 147, 148, 147, 148)], 917, key(908)), sec(917) * 1000);
    expect(gap.events).toEqual([]);
    const filled = run(gap.state, realtime([bar(908, 148, 148, 148, 148), bar(912, 147, 147, 145, 147), bar(917, 147, 148, 147, 148)], 917, key(912)), sec(917) * 1000);
    expect(filled.events).toMatchObject([{ kind: 'sl', price: 146, barTime: key(912) }]);
  });

  it('takes no price older than the entry as the latest one', () => {
    const s = long({ barTime: key(917), seenAt: key(917) });
    expect(run(s, { code: 'BUAT', bars: [bar(907, 145, 145, 145, 145)], loadedTo: key(907), live: { asOf: sec(907) } }, sec(917) * 1000).asked).toBe(false);
    expect(run(s, { code: 'BUAT', bars: [{ t: 20261214, o: 140, h: 140, l: 140, c: 140 }], loadedTo: 20261214, live: null }, sec(917) * 1000).asked).toBe(false);
  });

  it('asks for nothing while a quote changes nothing, and settles loaded bars once', () => {
    const view = realtime([bar(908, 148, 148, 148, 148), bar(909, 148, 149, 147, 148), bar(910, 148, 148, 147, 147)], 910, key(910));
    const first = run(long(), view, sec(910) * 1000);
    expect(first.asked).toBe(true);
    expect(first.state.positions[0].lastEvalBarTime).toBe(key(909));
    expect(run(first.state, view, sec(910) * 1000).asked).toBe(false);
    expect(run(createEmptyPaperState(1000), view, sec(910) * 1000).asked).toBe(false);
  });

  it('fills a pending order on the latest price and holds its stop from that moment', () => {
    let s = placeOrder(createEmptyPaperState(1000), {
      code: 'BUAT', side: 'buy', orderType: 'limit', qty: 100, price: 145, currentPrice: 148, barTime: key(905), seenAt: key(906), sl: 143,
    });
    s = modifyPendingOrder(s, { id: s.orders[0].id, price: 146, seenAt: key(907) }, 148);
    expect(s.orders[0].lastEvalBarTime).toBe(key(907));
    const res = run(s, realtime([bar(905, 148, 149, 141, 146)], 908), sec(908) * 1000);
    expect(res.events).toMatchObject([{ kind: 'limit', price: 146 }]);
    expect(res.state.positions[0]).toMatchObject({ sl: 143, lastEvalBarTime: key(908) });
  });

  it('dates a price by its quote: now for a real-time one, its own time for a delayed one, the bar without one', () => {
    const now = sec(917) * 1000;
    expect(seenKey('BUAT', key(905), { asOf: sec(905), source: 'realtime' }, now)).toBe(key(917));
    expect(seenKey('BUAT', DAY, { asOf: sec(907) }, now)).toBe(key(907));
    expect(seenKey('BUAT', key(905), null, now)).toBe(key(905));
    expect(seenKey('AAPL.US', DAY, { asOf: sec(907) }, now)).toBe(DAY);
    expect(minuteKey(sec(917), 7 * 3600)).toBe(key(917));
  });
});
