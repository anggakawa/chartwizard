// Orders that carry a plan: a condition, a cancel level, an expiry and staged targets, on synthetic daily and minute bars.
import { describe, expect, it } from 'vitest';
import { applyCorporateAction } from '../../src/shared/trading/corporate-actions';
import { createBook, evaluateBars, modifyOrder, placeOrder, updateBrackets } from '../../src/shared/trading/engine';
import type { OhlcBar, OrderPlan, TradingBook, TradingOrderInput } from '../../src/shared/trading/types';

const book = (): TradingBook => createBook({
  id: 'b', name: 'Test', currency: 'IDR', startingCashMinor: 100_000_000, settlementPolicy: 'cash-t2',
}, { nowMs: 1000 });
const bar = (t: number, o: number, h: number, l: number, c: number): OhlcBar => ({ t, o, h, l, c });
/** Late enough that every bar below is final. */
const LATER = Date.parse('2027-06-01T12:00:00Z');

const RAJA: TradingOrderInput = {
  code: 'RAJA', side: 'buy', orderType: 'limit', qty: 10_800, price: 436, currentPrice: 462, barTime: 20261222, seenAt: 20261224, sl: 390,
  targets: [{ price: 535, qty: 5_400 }, { price: 585, qty: 5_400 }], stopToEntry: true,
};
const AKRA: TradingOrderInput = {
  code: 'AKRA', side: 'buy', orderType: 'limit', qty: 10_000, price: 1185, currentPrice: 1175, barTime: 20261222, seenAt: 20261224, sl: 1135, tp: 1300,
  trigger: { kind: 'reversal-up' }, cancelIfCloseBelow: 1155, expiresOn: 20270108,
};
const place = (req: TradingOrderInput): TradingBook => placeOrder(book(), req).book;
const run = (b: TradingBook, bars: OhlcBar[], opts: { nowMs?: number; settledBefore?: number; seenAt?: number } = { nowMs: LATER }): TradingBook =>
  evaluateBars(b, b.orders[0].code, bars, opts).book;
const code = (fn: () => unknown): string => {
  try { fn(); } catch (e) { return (e as { code: string }).code; }
  return 'accepted';
};

describe('an order that waits for a condition', () => {
  const before = [bar(20261222, 1195, 1200, 1165, 1175), bar(20261223, 1175, 1180, 1160, 1165), bar(20261224, 1165, 1200, 1160, 1190)];

  it('is accepted above the market price, which a plain buy limit is not', () => {
    expect(place(AKRA).orders[0]).toMatchObject({ status: 'open', checkedThrough: 20261224 });
    const { trigger: _t, cancelIfCloseBelow: _c, ...plain } = AKRA;
    expect(code(() => place(plain))).toBe('INVALID_PRICE');
  });

  it('ignores a signal on or before the day it was made, and fills only from the day after the signal', () => {
    const signal = bar(20261228, 1170, 1200, 1165, 1195);
    let b = run(place(AKRA), [...before, signal]);
    expect(b.orders[0]).toMatchObject({ status: 'open', armedAt: 20261228 });
    expect(b.positions).toEqual([]);
    b = run(b, [...before, signal, bar(20261229, 1195, 1210, 1180, 1200)]);
    expect(b.orders[0]).toMatchObject({ status: 'filled', filledAt: 20261229, avgFillPrice: 1185 });
    expect(b.positions[0]).toMatchObject({ sl: 1135, tp: 1300 });
  });

  it('needs a close above both the open and the previous close', () => {
    const b = run(place(AKRA), [...before, bar(20261228, 1170, 1200, 1165, 1185), bar(20261229, 1190, 1195, 1170, 1188)]);
    expect(b.orders[0].armedAt).toBeUndefined();
  });

  it('does not take a day that is still trading as the signal', () => {
    const bars = [...before, bar(20261228, 1170, 1200, 1165, 1195)];
    expect(run(place(AKRA), bars, { nowMs: Date.parse('2026-12-28T04:00:00Z') }).orders[0].armedAt).toBeUndefined(); // 11:00 WIB
    expect(run(place(AKRA), bars, { nowMs: Date.parse('2026-12-28T10:00:00Z') }).orders[0].armedAt).toBe(20261228); // 17:00 WIB
  });

  it('minutes seen while it waits do not hide the day that later fills it', () => {
    const minutes = [bar(202612291000, 1195, 1200, 1180, 1190), bar(202612291001, 1190, 1195, 1188, 1190)];
    let b = run(place(AKRA), minutes, { settledBefore: 202612291001, seenAt: 202612291001, nowMs: Date.parse('2026-12-29T03:01:00Z') });
    b = run(b, [...before, bar(20261228, 1170, 1200, 1165, 1195), bar(20261229, 1195, 1210, 1180, 1200)]);
    expect(b.orders[0]).toMatchObject({ status: 'filled', filledAt: 20261229 });
  });

  it('is cancelled by a close below its cancel level, and expires after its last session', () => {
    expect(run(place(AKRA), [...before, bar(20261228, 1165, 1170, 1140, 1150)]).orders[0]).toMatchObject({ status: 'cancelled', rejectReason: 'CLOSE_BELOW' });
    const b = run(place(AKRA), [...before, bar(20270108, 1190, 1190, 1160, 1165), bar(20270111, 1165, 1200, 1160, 1195)]);
    expect(b.orders[0]).toMatchObject({ status: 'expired', rejectReason: 'EXPIRED' });
  });

  it('close-above and close-below compare the close with their price', () => {
    const next = bar(20261228, 1200, 1210, 1190, 1195);
    const armed = (trigger: OrderPlan['trigger']) => run(place({ ...AKRA, trigger, cancelIfCloseBelow: undefined }), [...before, next]).orders[0].armedAt;
    expect(armed({ kind: 'close-above', price: 1190 })).toBe(20261228);
    expect(armed({ kind: 'close-above', price: 1195 })).toBeUndefined();
    expect(armed({ kind: 'close-below', price: 1200 })).toBe(20261228);
  });
});

describe('staged targets', () => {
  const start = [bar(20261222, 464, 496, 460, 462), bar(20261228, 450, 455, 430, 440)];
  const filled = () => run(place(RAJA), start);

  it('open with the first target, sell half there and move the stop to the entry', () => {
    let b = filled();
    expect(b.positions[0]).toMatchObject({ qty: 10_800, avgEntry: 436, sl: 390, tp: 535 });
    b = run(b, [...start, bar(20261229, 500, 540, 495, 530)]);
    expect(b.positions[0]).toMatchObject({ qty: 5_400, sl: 436, tp: 585 });
    expect(b.positions[0].targets).toBeUndefined();
    b = run(b, [...start, bar(20261229, 500, 540, 495, 530), bar(20261230, 500, 505, 430, 440)]);
    expect(b.positions).toEqual([]);
    expect(b.trades[0]).toMatchObject({ status: 'closed', closedQty: 10_800, exitReason: 'sl' });
    expect(b.fills.map(f => [f.kind, f.qty, f.price])).toEqual([['entry', 10_800, 436], ['exit-tp', 5_400, 535], ['exit-sl', 5_400, 436]]);
  });

  it('a day past both targets fills both, a gap at the open price', () => {
    const b = run(filled(), [...start, bar(20261229, 550, 600, 545, 590)]);
    expect(b.positions).toEqual([]);
    expect(b.fills.slice(1).map(f => [f.qty, f.price])).toEqual([[5_400, 550], [5_400, 585]]);
  });

  it('a day at both the stop and a target counts as the stop, for the whole position', () => {
    const b = run(filled(), [...start, bar(20261229, 450, 540, 385, 400)]);
    expect(b.fills.slice(1).map(f => [f.kind, f.qty, f.price])).toEqual([['exit-sl', 10_800, 390]]);
  });

  it('are refused when they do not rise, do not add up, or are not lots', () => {
    const t = (targets: OrderPlan['targets']) => code(() => place({ ...RAJA, targets }));
    expect(t([{ price: 585, qty: 5_400 }, { price: 535, qty: 5_400 }])).toBe('INVALID_PLAN');
    expect(t([{ price: 535, qty: 5_400 }, { price: 585, qty: 5_300 }])).toBe('INVALID_PLAN');
    expect(t([{ price: 535, qty: 5_450 }, { price: 585, qty: 5_350 }])).toBe('INVALID_PLAN');
    expect(t([{ price: 535, qty: 10_800 }])).toBe('INVALID_PLAN');
  });

  it('a new target replaces them, a new stop keeps them', () => {
    const b = filled();
    expect(updateBrackets(b, { code: 'RAJA', sl: 400, tp: 535 }).book.positions[0].targets).toHaveLength(2);
    expect(updateBrackets(b, { code: 'RAJA', sl: 400, tp: 550 }).book.positions[0].targets).toBeUndefined();
    const waiting = place(RAJA);
    expect(code(() => modifyOrder(waiting, { id: waiting.orders[0].id, qty: 5_000 }))).toBe('INVALID_PLAN');
  });

  it('a split moves the remaining targets with the price', () => {
    const { book: b } = applyCorporateAction(filled(), { type: 'split', id: 's', code: 'RAJA', exDate: 20270104, ratio: 2 } as never);
    expect(b.positions[0]).toMatchObject({ qty: 21_600, sl: 195, tp: 267.5 });
    expect(b.positions[0].targets).toEqual([{ price: 267.5, qty: 10_800 }, { price: 292.5, qty: 10_800 }]);
  });
});

it('an agent order that opens below its stop is cancelled, never left open without a stop', () => {
  const bars = [bar(20261222, 464, 496, 460, 462), bar(20261228, 380, 400, 370, 390)];
  const b = run(place({ ...RAJA, origin: 'agent' }), bars);
  expect(b.positions).toEqual([]);
  expect(b.orders[0]).toMatchObject({ status: 'cancelled', rejectReason: 'GAP_PAST_BRACKETS' });
});

it('a market order takes no condition, and a stored book without plan fields still evaluates', () => {
  expect(code(() => place({ ...AKRA, orderType: 'market' }))).toBe('INVALID_PLAN');
  const { trigger: _t, cancelIfCloseBelow: _c, expiresOn: _e, ...plain } = AKRA;
  const b = place({ ...plain, price: 1170 });
  expect(Object.keys(b.orders[0])).not.toContain('trigger');
  expect(run(b, [bar(20261228, 1172, 1180, 1165, 1175)]).positions[0]).toMatchObject({ avgEntry: 1170 });
});

it('today\'s ARA/ARB band binds a plain order, not one that runs into later sessions', () => {
  const far = { ...RAJA, previousClose: 470 };
  expect(code(() => place(far))).toBe('PRICE_LIMIT');
  expect(code(() => place({ ...far, expiresOn: 20270108 }))).toBe('accepted');
});
