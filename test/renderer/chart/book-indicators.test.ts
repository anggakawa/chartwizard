import { describe, expect, it } from 'vitest';
import type { Bar } from '../../../src/engine/index';
import { BOOK_NOTES, withLiveBook } from '../../../src/renderer/chart/book-indicators';
import { defaultParams, indicatorDef, instanceLabel, lineTemplates, parseSaved } from '../../../src/renderer/chart/indicators';
import { levelRows } from '../../../src/renderer/chart/LevelsPrimitive';
import { ADDON_ATTRIBUTION } from '../../../src/shared/arthara-addon';
import type { ChartBook } from '../../../src/shared/book-pressure';
import type { ChartPayload } from '../../../src/shared/ipc';
import type { LiveOrderbook } from '../../../src/shared/live-feed';

type Ok = Extract<ChartBook, { state: 'ok' }>;
const bars: Bar[] = [900, 905, 910].map(m => ({ t: 202612150000 + m, o: 145, h: 146, l: 144, c: 145, v: 100 }));
const ok = (over: Partial<Ok> = {}): Ok => ({ state: 'ok', barSec: 300, minutes: [], arthara: false, ...over });
const run = (id: string, book: ChartBook | undefined, list = bars) => {
  const def = indicatorDef(id)!;
  return def.compute(list, defaultParams(def), { flow: { state: 'off' }, ...(book === undefined ? {} : { book }) });
};
const lots = (from: number, step: number, xs: number[]) => xs.map((lot, i) => ({ price: from + i * step, lot, freq: 1, pct: null }));
const WALLED = { bids: lots(145, -1, [100, 100, 900]), offers: lots(146, 1, [100, 100, 100]) };

describe('Book Pressure', () => {
  it('draws one value a bar, green for buyers and red for sellers, crediting Arthara for its minutes', () => {
    const out = run('bookPressure', ok({ minutes: [{ t: 202612150901, p: 40, s: 60 }, { t: 202612150911, p: -20, s: 30 }], arthara: true }));
    expect(out.lines[0].values).toEqual([40, NaN, -20]);
    expect(out.lines[0].colors![0]).not.toBe(out.lines[0].colors![2]);
    expect(out.info).toBe('Data: Arthara');
    expect(out.note).toBeUndefined();
  });
  it('says why it is empty', () => {
    expect(run('bookPressure', undefined).note).toBe(BOOK_NOTES.noData);
    expect(run('bookPressure', { state: 'notIdx' }).note).toBe(BOOK_NOTES.notIdx);
    expect(BOOK_NOTES.notIdx).toBe('Order book data is for IDX stocks and crypto.');
    expect(run('bookPressure', ok({ barSec: null })).note).toBe(BOOK_NOTES.notIntraday);
    expect(run('bookPressure', ok()).note).toBe(BOOK_NOTES.noMinutes);
  });
});

describe('Book Walls', () => {
  it('draws a labelled line at each wall of the live book', () => {
    const out = run('bookWalls', ok({ live: WALLED }));
    expect(levelRows(out).map(r => [r.line.label, r.price])).toEqual([['Bid wall 900 lots', 143]]);
    expect(out.note).toBeUndefined();
  });
  it('keeps six places whatever it finds, so each keeps the style it was given', () => {
    const def = indicatorDef('bookWalls')!;
    expect(lineTemplates(def, defaultParams(def)).map(l => l.label)).toEqual(['Bid wall 1', 'Bid wall 2', 'Bid wall 3', 'Offer wall 1', 'Offer wall 2', 'Offer wall 3']);
    expect(run('bookWalls', ok({ live: WALLED })).lines).toHaveLength(6);
  });
  it('says why there is none', () => {
    expect(run('bookWalls', ok()).note).toBe(BOOK_NOTES.noLive);
    expect(run('bookWalls', ok({ live: { bids: WALLED.offers, offers: WALLED.offers } })).note).toBe(BOOK_NOTES.noWalls);
    expect(run('bookWalls', { state: 'notIdx' }).note).toBe(BOOK_NOTES.notIdx);
  });
  it('labels a crypto wall in coins, keeping four significant digits below 1', () => {
    const walled = run('bookWalls', ok({ crypto: true, live: WALLED }));
    expect(levelRows(walled).map(r => [r.line.label, r.price])).toEqual([['Bid wall 900 coins', 143]]);
    const one = { bids: lots(145, -1, [0.01, 0.01, 0.01, 0.01, 1.25, 0.01]), offers: lots(146, 1, [0.01, 0.01, 0.01, 0.01, 0.01, 0.01]) };
    expect(run('bookWalls', ok({ crypto: true, live: one })).lines.map(l => l.label)).toContain('Bid wall 1.25 coins');
    const tiny = { bids: lots(145, -1, [0.01, 0.01, 0.01, 0.01, 0.123456, 0.01]), offers: lots(146, 1, [0.01, 0.01, 0.01, 0.01, 0.01, 0.01]) };
    expect(run('bookWalls', ok({ crypto: true, live: tiny })).lines.map(l => l.label)).toContain('Bid wall 0.1235 coins');
  });
});

describe('Microprice Premium', () => {
  it('draws the minute premium per bar, green above zero and red below', () => {
    const out = run('bookMicroprice', ok({ minutes: [{ t: 202612150901, p: 40, s: 60, micro: 3 }, { t: 202612150911, p: -20, s: 30, micro: -1.5 }] }));
    expect(out.lines[0].values).toEqual([3, NaN, -1.5]);
    expect(out.levels).toEqual([0]);
    expect(out.lines[0].colors![0]).not.toBe(out.lines[0].colors![2]);
    expect(out.note).toBeUndefined();
  });
  it('says why it is empty', () => {
    expect(run('bookMicroprice', undefined).note).toBe(BOOK_NOTES.noData);
    expect(run('bookMicroprice', { state: 'notIdx' }).note).toBe(BOOK_NOTES.notIdx);
    expect(run('bookMicroprice', ok({ barSec: null })).note).toBe(BOOK_NOTES.notIntraday);
    expect(run('bookMicroprice', ok()).note).toBe(BOOK_NOTES.noMinutes);
  });
});

describe('Book OFI', () => {
  it('draws the minute imbalance per bar', () => {
    const out = run('bookOfi', ok({ minutes: [{ t: 202612150901, p: 40, s: 60, ofi: 120 }, { t: 202612150911, p: -20, s: 30, ofi: -30 }] }));
    expect(out.lines[0].values).toEqual([120, NaN, -30]);
    expect(out.levels).toEqual([0]);
    expect(out.lines[0].colors![0]).not.toBe(out.lines[0].colors![2]);
  });
  it('adds up the minutes of a bar, however long each was seen', () => {
    const out = run('bookOfi', ok({ minutes: [{ t: 202612150900, p: 0, s: 60, ofi: 120 }, { t: 202612150901, p: 0, s: 6, ofi: 80 }, { t: 202612150902, p: 0, s: 60 }] }));
    expect(out.lines[0].values[0]).toBe(200);
  });
  it('says why it is empty when no minute has an OFI sample', () => {
    expect(run('bookOfi', ok({ minutes: [{ t: 202612150901, p: 40, s: 60 }] })).note).toBe(BOOK_NOTES.noMinutes);
  });
});

describe('Book Impact', () => {
  const def = indicatorDef('bookImpact')!;
  const at = (notional: number, book: ChartBook | undefined) => def.compute(bars, { ...defaultParams(def), notional }, { flow: { state: 'off' }, ...(book === undefined ? {} : { book }) });
  it('draws the VWAP buy and sell prices of the live book on the last bars', () => {
    const out = at(1_000_000, ok({ live: WALLED }));
    expect(out.lines.map(l => [l.label, l.kind])).toEqual([['Buy', 'level'], ['Sell', 'level']]);
    expect(out.lines.map(l => l.values.length)).toEqual([3, 3]);
    expect(out.lines[0].values[2]).toBeCloseTo(146, 6);
    expect(out.lines[1].values[2]).toBeCloseTo(145, 6);
    expect(out.note).toBeUndefined();
  });
  it('says why it cannot draw', () => {
    expect(at(10_000_000, ok()).note).toBe(BOOK_NOTES.noLive);
    expect(at(10_000_000, ok({ live: { bids: lots(145, -1, [1]), offers: lots(146, 1, [1]) } })).note).toBe(BOOK_NOTES.noDepth);
    expect(at(1_000_000, { state: 'notIdx' }).note).toBe(BOOK_NOTES.notIdx);
  });
  it('trades the crypto dollar notional one coin a lot', () => {
    const level = (price: number, lot: number) => ({ price, lot, freq: 1, pct: null });
    const live = { bids: [level(100, 1), level(95, 1)], offers: [level(110, 1), level(120, 1)] };
    const crypto = ok({ crypto: true, live });
    // $150 buys one coin at 110 and $40 at 120; selling it fills one at 100 and $50 at 95.
    const out = def.compute(bars, { ...defaultParams(def), notionalUsd: 150, notional: 1_000_000 }, { flow: { state: 'off' }, book: crypto });
    expect(out.lines[0].values[2]).toBeCloseTo(150 / (1 + 40 / 120), 9);
    expect(out.lines[1].values[2]).toBeCloseTo(150 / (1 + 50 / 95), 9);
    expect(out.note).toBeUndefined();
  });
  it('prices its IDX and crypto notionals separately, and keeps old saved instances on the defaults', () => {
    expect(def.params.map(p => [p.key, p.label, p.kind === 'number' ? p.default : null])).toEqual([
      ['notional', 'Notional for IDX (Rp)', 10_000_000],
      ['notionalUsd', 'Notional for crypto ($)', 10_000],
    ]);
    expect(instanceLabel(def, defaultParams(def))).toBe('Book impact');   // the info names the amount in use
    const deep = ok({ live: { bids: lots(100, -1, [100_000]), offers: lots(110, 1, [100_000]) } });
    expect(at(10_000_000, deep).info).toBe('For Rp10 m.');
    expect(at(10_000_000, { ...deep, crypto: true } as ChartBook).info).toBe('For $10 K.');
    expect(at(10_000_000, { ...deep, arthara: true } as ChartBook).info).toBe(`For Rp10 m. ${ADDON_ATTRIBUTION}`);
    const [saved] = parseSaved(JSON.stringify([{ uid: 'a', id: 'bookImpact', params: { notional: 500_000 } }]));
    expect(saved.params).toEqual({ notional: 500_000, notionalUsd: 10_000 });
    const wide = ok({ crypto: true, live: { bids: lots(100, -1, [1000, 1000]), offers: lots(110, 1, [1000, 1000]) } });
    const out = def.compute(bars, { notional: 1_000_000 }, { flow: { state: 'off' }, book: wide });
    expect(out.lines[0].values[2]).toBeCloseTo(110, 9);
    expect(out.note).toBeUndefined();
  });
});

describe('withLiveBook', () => {
  const payload = (book?: ChartBook) => ({ code: 'BUAT', bars, ...(book ? { book } : {}) }) as unknown as ChartPayload;
  const live = { code: 'BUAT', ts: 0, source: 'arthara', ...WALLED } as unknown as LiveOrderbook;
  const m = (t: number, p: number, s: number) => ({ t, p, s });
  it('adds the minutes seen since the load and the standing book', () => {
    const got = withLiveBook(payload(ok({ minutes: [m(1, 5, 60)] })), { pressure: 10, minutes: [m(2, 8, 12)] }, live).book;
    expect(got).toEqual(ok({ minutes: [m(1, 5, 60), m(2, 8, 12)], arthara: true, live: { bids: live.bids, offers: live.offers } }));
  });
  it('drops the book once the stock has no pressure, and keeps the minutes', () => {
    const got = withLiveBook(payload(ok()), { pressure: null, minutes: [m(2, 8, 12)] }, live).book as Ok;
    expect(got.live).toBeUndefined();
    expect(got.minutes).toHaveLength(1);
  });
  it('leaves a chart alone that has no reading or no book', () => {
    const p = payload(ok());
    expect(withLiveBook(p, undefined, live)).toBe(p);
    const bare = payload();
    expect(withLiveBook(bare, { pressure: 1, minutes: [] }, live)).toBe(bare);
  });
});
