// Open paper positions and orders checked against the live quotes of tickers no chart shows.
import { beforeEach, expect, it, vi } from 'vitest';
import { openDb, type Db } from '../../../src/main/db/open';
import { createPaperWatch, type PaperWatch } from '../../../src/main/paper/live-watch';
import { evaluatePaperTicker, getActivePaperBook, getPaperSnapshot, placePaperOrder, updatePaperBrackets, type PaperEvalResponse } from '../../../src/main/paper/service';
import type { LiveMinuteBar, LiveTickerQuote } from '../../../src/shared/live-feed';

const DAY = 20261215;
const key = (hhmm: number) => DAY * 10000 + hhmm;
/** Epoch milliseconds of a WIB minute on Tuesday 2026-12-15. */
const ms = (hhmm: number) => Date.UTC(2026, 11, 15, Math.floor(hhmm / 100) - 7, hhmm % 100);
const bar = (hhmm: number, o: number, h: number, l: number, c: number): LiveMinuteBar => ({ t: key(hhmm), o, h, l, c, v: 100 });

let db: Db;
let nowMs: number;
let pushed: PaperEvalResponse[];
let wanted: string[][];
let reads: number;
let evaluations: number;
let watch: PaperWatch;

beforeEach(() => {
  db = openDb(':memory:');
  nowMs = ms(910);
  pushed = [];
  wanted = [];
  reads = 0;
  evaluations = 0;
  watch = createPaperWatch({
    read: () => { reads++; return getActivePaperBook(db, 'IDR', nowMs); },
    evaluate: req => { evaluations++; return evaluatePaperTicker(db, req, nowMs); },
    want: codes => { wanted.push(codes); },
    push: r => { pushed.push(r); },
    now: () => nowMs,
    warn: vi.fn(),
  });
});

function quote(hhmm: number, lastPrice: number, over: Partial<LiveTickerQuote> = {}): LiveTickerQuote {
  return {
    code: 'BUAT', date: DAY, asOf: ms(hhmm) / 1000, lastPrice, open: 146, high: 153, low: 141, volumeShares: 1, hasSessionVolume: true,
    prevClose: 147, changePct: null, lastSide: null, minutes: [], ...over,
  };
}
function buy(over: Partial<Parameters<typeof placePaperOrder>[1]> = {}): void {
  placePaperOrder(db, {
    code: 'BUAT', side: 'buy', orderType: 'market', qty: 67_500, price: 148, currentPrice: 148, barTime: key(905), seenAt: key(908), sl: 146, tp: 154, ...over,
  }, nowMs);
  watch.changed();
}

it('wants the IDX tickers with an open position or order, and says so only when they change', () => {
  watch.changed();
  expect(wanted).toEqual([]);
  buy();
  // A US position is valid in the USD book but never added to the IDX live stream watch.
  placePaperOrder(db, { code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 5, price: 148, currentPrice: 148, barTime: key(905) }, nowMs);
  watch.changed();
  placePaperOrder(db, { code: 'TLKM', side: 'buy', orderType: 'limit', qty: 100, price: 2900, currentPrice: 3000, barTime: key(905) }, nowMs);
  watch.changed();
  watch.changed();
  expect(wanted).toEqual([['BUAT'], ['BUAT', 'TLKM']]);
});

it('stops a position out on its quote, stores the trade, and tells the window', () => {
  buy();
  watch.quotes([quote(910, 147)]);
  expect(pushed).toEqual([]);
  watch.quotes([quote(912, 145.5)]);
  expect(pushed).toHaveLength(1);
  expect(pushed[0].events).toMatchObject([{ kind: 'sl', code: 'BUAT', price: 145.5 }]);
  expect(getPaperSnapshot(db, nowMs).state).toMatchObject({ positions: [], trades: [{ code: 'BUAT', exitReason: 'sl', exitPrice: 145.5 }] });
  expect(wanted.at(-1)).toEqual([]);
  // Closed once: the next quote finds nothing.
  watch.quotes([quote(913, 140)]);
  expect(pushed).toHaveLength(1);
});

it('catches a dip between two quotes in the minute bars, but not one from before the entry', () => {
  buy();
  watch.quotes([quote(909, 148, { minutes: [bar(907, 148, 148, 141, 147), bar(908, 147, 148, 144, 148), bar(909, 148, 148, 147, 148)] })]);
  expect(pushed).toEqual([]);
  watch.quotes([quote(911, 148, { minutes: [bar(909, 148, 148, 147, 148), bar(910, 148, 148, 145, 147), bar(911, 147, 148, 147, 148)] })]);
  expect(pushed[0].events).toMatchObject([{ kind: 'sl', price: 146, barTime: key(910) }]);
});

it('checks the whole session of a position held from an earlier day', () => {
  // The app opens at 09:10 with the price recovered: the session's low went through the stop this morning.
  buy({ barTime: 202612141500, seenAt: 202612141500 });
  watch.quotes([quote(910, 148, { open: 147 })]);
  expect(pushed[0].events).toMatchObject([{ kind: 'sl', price: 146, barTime: DAY }]);
});

it('dates the exit of a position held from an earlier day at the minute that reached the level', () => {
  buy({ barTime: 202612141500, seenAt: 202612141500 });
  watch.quotes([quote(916, 154, { open: 149, high: 154, low: 148, minutes: [bar(914, 149, 150, 148, 150), bar(915, 150, 153, 150, 153)] })]);
  expect(pushed[0].events).toMatchObject([{ kind: 'tp', price: 154, barTime: key(916) }]);
  expect(getPaperSnapshot(db, nowMs).state.trades).toMatchObject([{ exitReason: 'tp', exitPrice: 154, exitTime: key(916) }]);
});

it('dates the fill of an order placed on an earlier day at the minute that reached its price', () => {
  placePaperOrder(db, { code: 'BUAT', side: 'buy', orderType: 'limit', qty: 100, price: 145, currentPrice: 148, barTime: 202612141500 }, nowMs);
  watch.changed();
  watch.quotes([quote(916, 147, { open: 149, high: 149, low: 145, minutes: [bar(914, 149, 149, 147, 147), bar(915, 147, 147, 145, 146)] })]);
  expect(pushed[0].events).toMatchObject([{ kind: 'limit', price: 145, barTime: key(915) }]);
});

it('fills a pending order and then watches the position it opened', () => {
  placePaperOrder(db, { code: 'TLKM', side: 'buy', orderType: 'limit', qty: 100, price: 2900, currentPrice: 3000, barTime: key(908), seenAt: key(908), sl: 2800 }, nowMs);
  watch.changed();
  const q = (hhmm: number, p: number) => quote(hhmm, p, { code: 'TLKM', open: 3000, high: 3050, low: 2700 });
  watch.quotes([q(910, 2895)]);
  expect(pushed[0].events).toMatchObject([{ kind: 'limit', price: 2895 }]);
  watch.quotes([q(911, 2790)]);
  expect(pushed[1].events).toMatchObject([{ kind: 'sl', price: 2790 }]);
});

it('takes no quote of a day already gone, of a replayed session, or from outside the session', () => {
  buy();
  watch.quotes([quote(910, 140, { date: 20261214 })]);
  watch.quotes([quote(910, 140, { date: 20261214, asOf: ms(910) / 1000 - 86_400 })]);
  nowMs = ms(855);
  watch.quotes([quote(855, 140)]);
  expect(pushed).toEqual([]);
});

it('reads the stored portfolio only when it may have changed, whatever quotes come', () => {
  buy();
  reads = 0;
  for (let i = 0; i < 20; i++) watch.quotes([quote(910, 147 + (i % 2)), quote(910, 1, { code: 'BBCA' })]);
  expect([reads, evaluations]).toEqual([0, 0]);
});

it('dates a level set while the ticker streams at now, so what the price did before it does not trigger it', () => {
  expect(watch.seenAt('BUAT')).toBeUndefined();
  buy({ sl: null, tp: null });
  nowMs = ms(920);
  const minutes = [bar(912, 148, 148, 141, 147), bar(920, 148, 148, 148, 148)];
  watch.quotes([quote(920, 148, { minutes })]);
  expect(watch.seenAt('BUAT')).toBe(key(920));
  updatePaperBrackets(db, { code: 'BUAT', sl: 146, tp: null, seenAt: watch.seenAt('BUAT') }, 148, nowMs);
  watch.changed();
  watch.quotes([quote(920, 148, { minutes })]);
  expect(pushed).toEqual([]);
  nowMs = ms(921);
  watch.quotes([quote(921, 146, { minutes })]);
  expect(pushed[0].events).toMatchObject([{ kind: 'sl', price: 146 }]);
});

it('keeps going when an evaluation fails', () => {
  const warn = vi.fn();
  const broken = createPaperWatch({
    read: () => getActivePaperBook(db, 'IDR', nowMs), evaluate: () => { throw new Error('locked'); }, want: () => {}, push: r => { pushed.push(r); }, now: () => nowMs, warn,
  });
  buy();
  broken.changed();
  expect(() => broken.quotes([quote(910, 140)])).not.toThrow();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('locked'));
});
