import { describe, expect, it } from 'vitest';
import type { Bar } from '../../../src/engine/index';
import { BOOK_NOTES, withLiveBook } from '../../../src/renderer/chart/book-indicators';
import { defaultParams, indicatorDef, lineTemplates } from '../../../src/renderer/chart/indicators';
import { levelRows } from '../../../src/renderer/chart/LevelsPrimitive';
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
