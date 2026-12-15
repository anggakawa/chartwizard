import { beforeEach, expect, it, vi } from 'vitest';
import type { ArtharaFeed, ArtharaFrame } from '../../../src/main/arthara-addon/map';
import type { AddonEnd, AddonStream, Sub } from '../../../src/main/arthara-addon/stream';
import { createAddonStreamController } from '../../../src/main/arthara-addon/stream-controller';

type Opened = { wants: Sub[][]; closed: boolean; onFrame: (f: ArtharaFrame) => void; onEnd: (c: AddonEnd) => void; onOpen?: () => void };
let opened: Opened[];
let serves: boolean;
let kept: string[][];
let keptBooks: (readonly string[] | undefined)[];
let cleared: (string[] | undefined)[];
let calls: string[];
let feed: ArtharaFeed;
let up: boolean;

beforeEach(() => {
  opened = [];
  serves = true;
  kept = [];
  keptBooks = [];
  cleared = [];
  calls = [];
  up = true;
  feed = {
    frame: vi.fn(),
    keep: (list, books) => { keptBooks.push(books); const before = kept.at(-1) ?? []; kept.push([...list]); return before.filter(t => !list.includes(t)); },
    reset: () => { calls.push('reset'); },
  };
});

const make = () => createAddonStreamController({
  serves: () => serves,
  open: h => {
    const o: Opened = { wants: [], closed: false, ...h };
    opened.push(o);
    const s: AddonStream = { want: subs => { o.wants.push(subs); }, close: () => { o.closed = true; }, connected: () => !o.closed && up };
    return s;
  },
  feed,
  clearStore: codes => { cleared.push(codes); },
  beforeStop: () => { calls.push('flush'); },
  onEnded: () => { calls.push('ended'); },
});

it('wants the focus first, then the extra subscriptions, and keeps only the focus in the feed', () => {
  const c = make();
  c.setFocus({ code: 'BBCA', tf: 'D', bookCode: null });
  c.sync();
  c.setExtra([{ channel: 'done', ticker: 'TLKM' }]);
  const last = opened[0].wants.at(-1) ?? [];
  expect(last[0]).toEqual({ channel: 'quote', ticker: 'BBCA' });
  expect(last.at(-1)).toEqual({ channel: 'done', ticker: 'TLKM' });
  expect(kept.at(-1)).toEqual(['BBCA', 'BBCA', 'BBCA', 'BBCA', 'BBCA', 'BBCA']);
  c.setExtra([]);
  expect(opened[0].wants.at(-1)?.some(s => s.ticker === 'TLKM')).toBe(false);
  expect(opened[0].wants.at(-1)?.some(s => s.channel === 'done' && s.ticker === 'BBCA')).toBe(true);
});

it('streams the quote and 1m bars of the watched tickers after the focus, and keeps them in the feed', () => {
  const c = make();
  c.setWatch(['BBCA', 'BUAT']);
  c.sync();
  expect(opened[0].wants.at(-1)).toEqual([
    { channel: 'quote', ticker: 'BBCA' }, { channel: 'bars', ticker: 'BBCA', timeframe: '1m' },
    { channel: 'quote', ticker: 'BUAT' }, { channel: 'bars', ticker: 'BUAT', timeframe: '1m' },
  ]);
  // The open chart's own ticker streams what its timeframe needs: 1m bars beside its 5m ones would mix in its minutes.
  c.setFocus({ code: 'BBCA', tf: '5m', bookCode: null });
  const subs = opened[0].wants.at(-1) ?? [];
  expect(subs[0]).toEqual({ channel: 'quote', ticker: 'BBCA' });
  expect(subs.filter(s => s.ticker === 'BBCA' && s.channel === 'bars')).toEqual([{ channel: 'bars', ticker: 'BBCA', timeframe: '5m' }]);
  expect(subs.some(s => s.ticker === 'BUAT' && s.channel === 'quote')).toBe(true);
  // Leaving the chart keeps the watched ticker's data; ending the watch drops it.
  cleared = [];
  c.setFocus({ code: 'TLKM', tf: '5m', bookCode: null });
  expect(kept.at(-1)).toEqual(expect.arrayContaining(['TLKM', 'BBCA', 'BUAT']));
  expect(cleared).toEqual([]);
  c.setWatch(['BUAT']);
  expect(new Set(cleared.flat())).toEqual(new Set(['BBCA']));
});

it('streams the quote and the order book of the watchlist last, keeping them in the feed until they leave it', () => {
  const c = make();
  c.setBooks(['TLKM', 'JKSE.INDX']);
  c.setWatch(['BUAT']);
  c.sync();
  expect(opened[0].wants.at(-1)).toEqual([
    { channel: 'quote', ticker: 'BUAT' }, { channel: 'bars', ticker: 'BUAT', timeframe: '1m' },
    { channel: 'quote', ticker: 'TLKM' }, { channel: 'book', ticker: 'TLKM' },
  ]);
  // Leaving its chart keeps a watchlist stock's data.
  c.setFocus({ code: 'TLKM', tf: 'D', bookCode: null });
  cleared = [];
  c.setFocus({ code: 'BBCA', tf: 'D', bookCode: null });
  expect(cleared.flat()).not.toContain('TLKM');
  c.setBooks([]);
  expect(cleared.flat()).toContain('TLKM');
});

it('tells the feed whose books stream: not those of a paper position once neither a chart nor the watchlist shows it', () => {
  const c = make();
  c.setWatch(['BUAT']);
  c.sync();
  c.setFocus({ code: 'BUAT', tf: 'D', bookCode: null });
  expect(keptBooks.at(-1)).toEqual(['BUAT']);
  c.setFocus({ code: 'BBCA', tf: 'D', bookCode: null });
  expect(kept.at(-1)).toContain('BUAT');
  expect(keptBooks.at(-1)).toEqual(['BBCA']);
});

it('gives every frame to the feed and to each listener until it unsubscribes', () => {
  const c = make();
  c.sync();
  const got: ArtharaFrame[] = [];
  const off = c.onFrames(f => { got.push(f); });
  c.onFrames(() => { throw new Error('a listener failing harms no other'); });
  const f: ArtharaFrame = { type: 'done', ticker: 'TLKM', full: true, rows: [] };
  opened[0].onFrame(f);
  expect(feed.frame).toHaveBeenCalledWith(f);
  expect(got).toEqual([f]);
  off();
  opened[0].onFrame(f);
  expect(got).toEqual([f]);
});

it('stops when the add-on no longer serves, flushing first, and stays off after the relay ended it', () => {
  const c = make();
  c.sync();
  expect(c.running()).toBe(true);
  serves = false;
  c.sync();
  expect(c.running()).toBe(false);
  expect(opened[0].closed).toBe(true);
  expect(calls).toEqual(['flush', 'reset']);
  expect(cleared).toEqual([undefined]);
  serves = true;
  c.sync();
  opened[1].onEnd('plan_ended');
  expect(c.running()).toBe(false);
  expect(calls.at(-1)).toBe('ended');
  c.sync();
  expect(opened).toHaveLength(2);
});

it('is connected only while its stream is', () => {
  const c = make();
  expect(c.connected()).toBe(false);
  c.sync();
  expect(c.connected()).toBe(true);
  up = false;
  expect(c.connected()).toBe(false);
});

it('asks the live order flow to expect a replay when the focus adds a ticker back, and when the stream (re)opens', () => {
  const replays: (readonly string[] | undefined)[] = [];
  const c = createAddonStreamController({
    serves: () => serves,
    open: h => {
      const o: Opened = { wants: [], closed: false, ...h };
      opened.push(o);
      return { want: subs => { o.wants.push(subs); }, close: () => { o.closed = true; }, connected: () => !o.closed };
    },
    feed, clearStore: () => {}, beforeStop: () => {}, onEnded: () => {},
    replay: codes => { replays.push(codes); },
  });
  c.sync();
  c.setFocus({ code: 'BBCA', tf: 'D', bookCode: null });
  c.setFocus({ code: 'TLKM', tf: 'D', bookCode: null });
  c.setFocus({ code: 'BBCA', tf: '5m', bookCode: 'TLKM' });
  // Unchanged trades tickers ask nothing.
  c.setFocus({ code: 'BBCA', tf: '15m', bookCode: 'TLKM' });
  expect(replays).toEqual([['BBCA'], ['TLKM'], ['BBCA']]);
  opened[0].onOpen?.();
  expect(replays.at(-1)).toBeUndefined();
  expect(replays).toHaveLength(4);
});

it("knows which tickers' done the open chart already subscribes", () => {
  const c = make();
  c.setFocus({ code: 'BBCA', tf: '5m', bookCode: 'TLKM' });
  expect(c.focusDone('BBCA')).toBe(true);
  expect(c.focusDone('bbca')).toBe(true);
  expect(c.focusDone('TLKM')).toBe(false);   // the book ticker carries no done
  c.setExtra([{ channel: 'done', ticker: 'ASII' }]);
  expect(c.focusDone('ASII')).toBe(false);
});
