import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBookWatch, type BookRow, type BookWatch } from '../../../src/main/book/book-watch';
import type { BookReading } from '../../../src/shared/book-pressure';
import type { LiveOrderbook } from '../../../src/shared/live-feed';

const wib = (iso: string) => Date.parse(`${iso}+07:00`);
let now: number, list: string[], wants: string[][], saved: BookRow[], pushed: BookReading[][], connected: boolean, warns: string[];
let tick: (() => void) | null;
let w: BookWatch;

const book = (bid: number, offer: number, over: Partial<LiveOrderbook> = {}): LiveOrderbook => ({
  code: 'BUAT', ts: now, source: 'arthara', bids: [{ price: 145, lot: bid, freq: 1, pct: null }], offers: [{ price: 146, lot: offer, freq: 1, pct: null }], ...over,
} as LiveOrderbook);
/** Lets `sec` seconds pass, the timer firing each second. */
const pass = (sec: number) => { for (let i = 0; i < sec; i++) { now += 1000; tick?.(); } };

beforeEach(() => {
  now = wib('2026-12-15T09:10:00');
  list = ['BUAT', 'TLKM'];
  wants = []; saved = []; pushed = []; warns = [];
  connected = true;
  tick = null;
  w = createBookWatch({
    watchlist: () => list, want: c => { wants.push(c); }, save: rows => { saved.push(...rows); }, push: r => { pushed.push(r); },
    connected: () => connected, now: () => now, warn: m => { warns.push(m); },
    every: run => { tick = run; return () => { tick = null; }; },
  });
});

it('asks for the watchlist\'s IDX stocks, again only when they change', () => {
  list = ['BUAT', 'AAPL.US', 'BTC-USD.CC', 'TLKM'];
  w.changed();
  w.changed();
  expect(wants).toEqual([['BUAT', 'TLKM']]);
  list = ['TLKM'];
  w.changed();
  expect(wants.at(-1)).toEqual(['TLKM']);
});

it('a watchlist that cannot be read is logged and keeps what was asked for', () => {
  w.changed();
  list = null as unknown as string[];
  w.changed();
  expect(wants).toHaveLength(1);
  expect(warns).toHaveLength(1);
});

describe('the reading', () => {
  it('averages the last minute by how long each book stood, so a short flash hardly moves it', () => {
    w.books([book(100, 100)]);
    pass(57);
    w.books([book(1000, 0)]);
    pass(3);
    expect(w.readings()[0]).toMatchObject({ code: 'BUAT', pressure: 5 });
  });
  it('pushes only when a reading changes or a minute is finished', () => {
    w.books([book(300, 100)]);
    pass(5);
    expect(pushed).toHaveLength(1);
    expect(pushed[0][0]).toMatchObject({ code: 'BUAT', pressure: 50 });
    pass(60);
    expect(pushed).toHaveLength(2);
    expect(pushed[1][0].minutes[0]).toEqual({ t: 202612150910, p: 50, s: 60, micro: 17.18 });
  });
  it('an add-on book stands while the stream is connected, and is dropped when it is not', () => {
    w.books([book(300, 100)]);
    pass(300);
    expect(w.readings()[0].pressure).toBe(50);
    connected = false;
    pass(61);
    expect(w.readings()).toEqual([]);
    expect(pushed.at(-1)).toEqual([{ code: 'BUAT', pressure: null, minutes: expect.any(Array) }]);
    expect(tick).toBeNull();
  });
  it('a local feed\'s book stands 30 seconds', () => {
    w.books([book(300, 100, { source: undefined })]);
    pass(95);
    expect(w.readings()).toEqual([]);
    expect(saved.reduce((s, r) => s + r.s, 0)).toBe(30);
  });
  it('a removed book ends at once, and an empty one counts as none', () => {
    w.books([book(300, 100)]);
    pass(10);
    w.removed(['BUAT']);
    pass(60);
    expect(w.readings()).toEqual([]);
    expect(saved).toEqual([{ code: 'BUAT', t: 202612150910, p: 50, s: 10, addon: true, micro: 17.18 }]);
    w.books([book(0, 0)]);
    expect(w.readings()).toEqual([]);
  });
});

describe('the microprice premium and OFI of a minute', () => {
  /** A book at 1450/1451: its levels sit inside the OFI band of the mid (15 bps), which the 145/146 one does not. */
  const tight = (bidLot: number, offerLot: number): LiveOrderbook => ({
    code: 'BUAT', ts: now, source: 'arthara',
    bids: [{ price: 1450, lot: bidLot, freq: 1, pct: null }], offers: [{ price: 1451, lot: offerLot, freq: 1, pct: null }],
  } as LiveOrderbook);

  it('averages each over the minute by the time its books stood, skipping the books that cannot give one', () => {
    w.books([tight(300, 100)]);
    pass(30);
    w.books([tight(400, 100)]);
    pass(30);
    expect(saved).toEqual([{ code: 'BUAT', t: 202612150910, p: 55, s: 60, addon: true, micro: 1.9, ofi: 100 }]);
  });

  it('has no OFI for the first book, and none again after the book was dropped', () => {
    w.books([tight(300, 100)]);
    pass(5);
    w.removed(['BUAT']);
    w.books([tight(300, 100)]);
    pass(55);
    w.stop();
    expect(saved).toEqual([{ code: 'BUAT', t: 202612150910, p: 50, s: 60, addon: true, micro: 1.72 }]);
  });

  it('leaves out the field of a book whose best level holds no lots', () => {
    w.books([book(0, 100)]);
    pass(60);
    const row = saved[0];
    expect(row).toEqual({ code: 'BUAT', t: 202612150910, p: -100, s: 60, addon: true });
    expect('micro' in row).toBe(false);
    expect('ofi' in row).toBe(false);
  });
});

describe('the stored minutes', () => {
  it('splits at the minute and saves each once it is over', () => {
    now += 30_000;
    w.books([book(300, 100)]);
    pass(40);
    expect(saved).toEqual([{ code: 'BUAT', t: 202612150910, p: 50, s: 30, addon: true, micro: 17.18 }]);
    w.books([book(0, 100)]);
    pass(50);
    expect(saved[1]).toEqual({ code: 'BUAT', t: 202612150911, p: -75, s: 60, addon: true, micro: 17.18, ofi: 0 });
  });
  it('stores the minute in progress when it stops', () => {
    w.books([book(300, 100)]);
    pass(12);
    w.stop();
    expect(saved).toEqual([{ code: 'BUAT', t: 202612150910, p: 50, s: 12, addon: true, micro: 17.18 }]);
    expect(tick).toBeNull();
  });
  it('counts nothing outside continuous trading, nor a book of another day', () => {
    now = wib('2026-12-15T12:10:00');
    w.books([book(300, 100)]);
    pass(120);
    expect(saved).toEqual([]);
    expect(w.readings()).toEqual([]);
    w.books([book(300, 100, { code: 'TLKM', ts: now - 86_400_000 })]);
    now = wib('2026-12-15T13:30:00') - 1000;
    pass(1);
    w.stop();
    expect(saved).toEqual([]);
  });
  it('does not count the time the computer slept', () => {
    w.books([book(300, 100)]);
    pass(10);
    now += 1800_000;
    pass(5);
    w.stop();
    expect(saved.map(r => [r.t, r.s])).toEqual([[202612150910, 10], [202612150940, 4]]);
  });
  it('a save that fails is logged once and loses nothing else', () => {
    const save = vi.fn(() => { throw new Error('disk full'); });
    const x = createBookWatch({
      watchlist: () => [], want: () => {}, save, push: r => { pushed.push(r); }, connected: () => true, now: () => now, warn: m => { warns.push(m); },
      every: run => { tick = run; return () => {}; },
    });
    x.books([book(300, 100)]);
    pass(130);
    expect(save).toHaveBeenCalledTimes(2);
    expect(warns).toHaveLength(1);
    expect(x.readings()[0].pressure).toBe(50);
  });
});
