import { describe, expect, it } from 'vitest';
import { createBook, placeOrder } from '../../src/shared/trading/engine';
import { planLiveEvaluation, seenKey, type LiveView } from '../../src/shared/trading/live';
import { getFeeSchedule } from '../../src/shared/trading/rulebook';
import type { TradingBook } from '../../src/shared/trading/types';
import type { OhlcBar } from '../../src/shared/trading/types';

let seq = 0;
const idGen = () => `id-${++seq}`;

function book(): TradingBook {
  return createBook({
    id: 'b', name: 'Paper IDR', currency: 'IDR', startingCashMinor: 100_000_000,
    settlementPolicy: 'day-trade', allowShort: false, feeSchedule: getFeeSchedule('none'), createdAt: 1,
  }, { nowMs: 1 });
}

const bar = (t: number, o: number, h: number, l: number, c: number): OhlcBar => ({ t, o, h, l, c });

describe('v2 live evaluation planning', () => {
  it('returns null when no open position or order watches the ticker', () => {
    const view: LiveView = { code: 'BBCA', bars: [bar(202612150900, 9000, 9050, 8950, 9000)], loadedTo: 202612150900, live: null };
    expect(planLiveEvaluation(book(), view, 1000)).toBeNull();
  });

  it('plans a request when a quote triggers a stop but not when only the mark price moves', () => {
    const b = placeOrder(book(), {
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000,
      barTime: 202612150900, sl: 8900, tp: null,
    }, { idGen, nowMs: 1 }).book;
    const quiet: LiveView = {
      code: 'BBCA',
      bars: [bar(202612150900, 9000, 9050, 8950, 9000), bar(202612150910, 9000, 9020, 8950, 9010)],
      loadedTo: 202612150900, live: null,
    };
    expect(planLiveEvaluation(b, quiet, 2)).toBeNull();

    const stopView: LiveView = {
      code: 'BBCA',
      bars: [bar(202612150900, 9000, 9050, 8950, 9000), bar(202612150910, 9000, 9020, 8880, 8890)],
      loadedTo: 202612150900, live: null,
    };
    const req = planLiveEvaluation(b, stopView, 3);
    expect(req).not.toBeNull();
    expect(req?.code).toBe('BBCA');
    expect(req?.bars.at(-1)?.l).toBe(8880);
  });

  it('seenKey uses quote time for IDX live quotes and the bar time otherwise', () => {
    const now = Date.UTC(2026, 11, 15, 2, 15); // 09:15 WIB
    expect(seenKey('BBCA', 202612150900, { asOf: Date.UTC(2026, 11, 15, 2, 10) / 1000, source: 'realtime' }, now)).toBe(202612150915);
    expect(seenKey('BBCA', 202612150900, { asOf: Date.UTC(2026, 11, 15, 2, 10) / 1000, source: 'provider' }, now)).toBe(202612150910);
    expect(seenKey('AAPL.US', 202612150900, { asOf: 1, source: 'realtime' }, now)).toBe(202612150900);
    expect(seenKey('BBCA', 202612150900, null, now)).toBe(202612150900);
  });
});
