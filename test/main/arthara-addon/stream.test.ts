import { beforeEach, describe, expect, it } from 'vitest';
import { addonStreamUrl, createAddonStream, focusSubs, type AddonEnd, type Sub } from '../../../src/main/arthara-addon/stream';
import type { ArtharaFrame } from '../../../src/main/arthara-addon/map';

/** A stand-in for the global WebSocket: it records what is sent and lets the test play the relay. Nothing touches a network. */
class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  closedWith: number | undefined | null = null;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(s: string) {
    this.sent.push(JSON.parse(s) as Record<string, unknown>);
  }
  close(code?: number) {
    this.closedWith = code;
    this.readyState = 3;
  }
  // The relay's side.
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  frame(f: object) {
    this.onmessage?.({ data: JSON.stringify(f) });
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

let timers: { fn: () => void; ms: number; done: boolean }[];
let token: string | null;
let frames: ArtharaFrame[];
let ends: AddonEnd[];
let clock: number;

beforeEach(() => {
  FakeSocket.all = [];
  timers = [];
  token = 'licence-token';
  frames = [];
  ends = [];
  clock = Date.UTC(2026, 11, 4, 2, 0, 0);
});

const setTimer = ((fn: () => void, ms: number) => {
  timers.push({ fn, ms, done: false });
  return timers.length as unknown as ReturnType<typeof setTimeout>;
}) as unknown as typeof setTimeout;

/** Runs the timers that are due, oldest first; returns their delays. */
function runTimers(): number[] {
  const due = timers.filter(t => !t.done);
  for (const t of due) {
    t.done = true;
    t.fn();
  }
  return due.map(t => t.ms);
}

function make() {
  return createAddonStream({
    url: 'wss://relay.test/stream',
    token: () => token,
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    setTimer,
    now: () => clock,
    onFrame: f => frames.push(f),
    onEnd: c => ends.push(c),
  });
}

const last = () => FakeSocket.all[FakeSocket.all.length - 1];
const ops = (s: FakeSocket) => s.sent.filter(m => m.op !== 'auth');
const sub = (channel: Sub['channel'], ticker: string, timeframe?: Sub['timeframe']): Sub => ({ channel, ticker, ...(timeframe ? { timeframe } : {}) });

describe('the add-on stream', () => {
  it('the stream URL is the relay URL over ws with /stream', () => {
    expect(addonStreamUrl('https://live.codewizard.id')).toBe('wss://live.codewizard.id/stream');
    expect(addonStreamUrl('http://127.0.0.1:8790/')).toBe('ws://127.0.0.1:8790/stream');
  });

  it('is connected only while a socket is open: not while it connects or reconnects, nor after close', () => {
    const s = make();
    expect(s.connected()).toBe(false);
    last().open();
    expect(s.connected()).toBe(true);
    last().drop(1006);
    expect(s.connected()).toBe(false);
    runTimers();
    expect(s.connected()).toBe(false);
    last().open();
    expect(s.connected()).toBe(true);
    s.close();
    expect(s.connected()).toBe(false);
  });

  it('auth is the first message', () => {
    const s = make();
    s.want([sub('quote', 'BBCA')]);
    expect(FakeSocket.all).toHaveLength(1);
    expect(last().url).toBe('wss://relay.test/stream');
    expect(last().sent).toEqual([]);
    last().open();
    expect(last().sent[0]).toEqual({ op: 'auth', token: 'licence-token' });
    expect(last().sent.slice(1)).toEqual([{ op: 'subscribe', channel: 'quote', tickers: ['BBCA'] }]);
  });

  it('want sends only the diff', () => {
    const s = make();
    last().open();
    s.want([sub('quote', 'BBCA'), sub('book', 'BBCA'), sub('bars', 'BBCA', '5m')]);
    last().sent = [];
    s.want([sub('quote', 'BBCA'), sub('book', 'BBCA'), sub('book', 'BBRI'), sub('bars', 'BBCA', '15m')]);
    expect(last().sent).toEqual([
      { op: 'unsubscribe', channel: 'bars', tickers: ['BBCA'], timeframe: '5m' },
      { op: 'subscribe', channel: 'book', tickers: ['BBRI'] },
      { op: 'subscribe', channel: 'bars', tickers: ['BBCA'], timeframe: '15m' },
    ]);
    last().sent = [];
    s.want([sub('book', 'BBRI'), sub('quote', 'BBCA'), sub('book', 'BBCA'), sub('bars', 'BBCA', '15m')]);
    expect(last().sent).toEqual([]);
  });

  it('focus change unsubscribes the old ticker', () => {
    const s = make();
    last().open();
    s.want(focusSubs({ code: 'BBCA', tf: '5m', bookCode: null }));
    last().sent = [];
    s.want(focusSubs({ code: 'BBRI', tf: '5m', bookCode: null }));
    const unsubs = last().sent.filter(m => m.op === 'unsubscribe');
    const subs = last().sent.filter(m => m.op === 'subscribe');
    expect(unsubs.map(m => `${m.channel}:${String(m.tickers)}`).sort()).toEqual(['bars:BBCA', 'book:BBCA', 'done:BBCA', 'quote:BBCA', 'trades:BBCA']);
    expect(subs.map(m => `${m.channel}:${String(m.tickers)}`).sort()).toEqual(['bars:BBRI', 'book:BBRI', 'done:BBRI', 'quote:BBRI', 'trades:BBRI']);
    // Unsubscribes go first, so the relay's per-channel cap is never crossed on the way.
    const kinds = last().sent.map(m => m.op);
    expect(kinds.indexOf('subscribe')).toBeGreaterThan(kinds.lastIndexOf('unsubscribe'));
    last().sent = [];
    s.want(focusSubs({ code: null, tf: '5m', bookCode: null }));
    expect(last().sent.every(m => m.op === 'unsubscribe')).toBe(true);
    expect(last().sent).toHaveLength(5);
  });

  it('plan_ended stops reconnecting', () => {
    const s = make();
    s.want([sub('quote', 'BBCA')]);
    last().open();
    last().frame({ type: 'plan_ended' });
    last().drop(4008);
    expect(ends).toEqual(['plan_ended']);
    expect(runTimers()).toEqual([]);
    expect(FakeSocket.all).toHaveLength(1);
    // Nothing brings it back: a later want opens no socket.
    s.want([sub('quote', 'BBRI')]);
    expect(runTimers()).toEqual([]);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('a 4008 close alone ends the plan too', () => {
    make();
    last().open();
    last().drop(4008);
    expect(ends).toEqual(['plan_ended']);
    expect(runTimers()).toEqual([]);
  });

  it('an account Arthara refused (suspended, not linked) ends the stream; a 4403 close alone does too', () => {
    for (const code of ['account_suspended', 'partner_user_not_linked'] as const) {
      ends.length = 0;
      make();
      last().open();
      last().frame({ type: 'relay_error', code });
      last().drop(4403);
      expect(ends).toEqual([code]);
      expect(runTimers()).toEqual([]);
    }
    ends.length = 0;
    make();
    last().open();
    last().drop(4403);
    expect(ends).toEqual(['account_ended']);
    expect(runTimers()).toEqual([]);
  });

  it('device_limit and licence_required end the stream', () => {
    make();
    last().open();
    last().frame({ type: 'relay_error', code: 'device_limit' });
    last().drop(4409);
    expect(ends).toEqual(['device_limit']);
    expect(runTimers()).toEqual([]);

    make();
    last().open();
    last().frame({ type: 'relay_error', code: 'licence_required' });
    expect(ends).toEqual(['device_limit', 'licence_required']);
    expect(last().closedWith).not.toBeNull();
    last().drop(1000);
    expect(ends).toHaveLength(2);
    expect(runTimers()).toEqual([]);
  });

  it('reconnects with backoff 1 s, 2 s, 5 s, then every 30 s, re-sending auth and the wanted set', () => {
    const s = make();
    s.want([sub('quote', 'BBCA'), sub('bars', 'BBCA', '1d')]);
    const delays: number[] = [];
    for (let i = 0; i < 5; i++) {
      last().drop(1006);
      delays.push(...runTimers());
    }
    expect(delays).toEqual([1000, 2000, 5000, 30_000, 30_000]);
    expect(FakeSocket.all).toHaveLength(6);
    last().open();
    expect(last().sent).toEqual([
      { op: 'auth', token: 'licence-token' },
      { op: 'subscribe', channel: 'quote', tickers: ['BBCA'] },
      { op: 'subscribe', channel: 'bars', tickers: ['BBCA'], timeframe: '1d' },
    ]);
  });

  it('tells its owner each time a socket opens and subscribes anew', () => {
    let opens = 0;
    createAddonStream({
      url: 'wss://relay.test/stream', token: () => token, WebSocketImpl: FakeSocket as unknown as typeof WebSocket, setTimer, now: () => clock,
      onFrame: () => {}, onEnd: () => {}, onOpen: () => { opens++; },
    });
    expect(opens).toBe(0);
    last().open();
    expect(opens).toBe(1);
    last().drop(1006);
    runTimers();
    last().open();
    expect(opens).toBe(2);
  });

  it('the backoff starts over after a connection that stayed open 30 s', () => {
    make();
    last().drop(1006);
    expect(runTimers()).toEqual([1000]);
    last().drop(1006);
    expect(runTimers()).toEqual([2000]);
    last().open();
    clock += 30_000;
    last().drop(1001);
    expect(runTimers()).toEqual([1000]);
  });

  it('a connection that drops soon after a replay frame still escalates the backoff', () => {
    // Another instance on the same licence takes the device's place: each socket gets the hub's book replay, then a bare 4409.
    make();
    const delays: number[] = [];
    for (let i = 0; i < 4; i++) {
      last().open();
      last().frame({ type: 'book', ticker: 'BBCA', bids: [], offers: [] });
      last().frame({ type: 'ready', channels: ['quote'] });
      clock += 29_999;
      last().drop(4409);
      delays.push(...runTimers());
    }
    expect(delays).toEqual([1000, 2000, 5000, 30_000]);
    expect(ends).toEqual([]);
  });

  it('an unauthorized or unavailable answer from the relay is retried, not ended', () => {
    make();
    last().open();
    last().frame({ type: 'relay_error', code: 'relay_unavailable' });
    last().drop(4401);
    expect(ends).toEqual([]);
    expect(runTimers()).toEqual([1000]);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('without a licence token it opens nothing and tries again later', () => {
    token = null;
    make();
    expect(FakeSocket.all).toHaveLength(0);
    token = 'later';
    expect(runTimers()).toEqual([1000]);
    expect(FakeSocket.all).toHaveLength(1);
    last().open();
    expect(last().sent[0]).toEqual({ op: 'auth', token: 'later' });
  });

  it('frames reach onFrame; a closed stream delivers nothing and never reconnects', () => {
    const s = make();
    last().open();
    last().frame({ type: 'quote', ticker: 'BBCA', last: 6050 });
    expect(frames).toEqual([{ type: 'quote', ticker: 'BBCA', last: 6050 }]);
    const sock = last();
    s.close();
    expect(sock.closedWith).toBe(1000);
    sock.frame({ type: 'quote', ticker: 'BBCA', last: 6075 });
    sock.drop(1006);
    expect(frames).toHaveLength(1);
    expect(runTimers()).toEqual([]);
    expect(ends).toEqual([]);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('never sends "*" and keeps at most 200 tickers per channel', () => {
    const s = make();
    last().open();
    const many = Array.from({ length: 250 }, (_, i) => sub('quote', `T${i}`));
    s.want([sub('book', '*'), sub('trades', '*'), sub('done', '*'), ...many]);
    const sent = ops(last());
    expect(sent.some(m => (m.tickers as string[]).includes('*'))).toBe(false);
    expect(sent.flatMap(m => m.tickers as string[])).toHaveLength(200);
  });
});

describe('focusSubs', () => {
  const keys = (subs: Sub[]) => subs.map(s => `${s.channel}:${s.ticker}${s.timeframe ? `:${s.timeframe}` : ''}`).sort();

  it('the daily chart subscribes bars 1d and 1m', () => {
    expect(keys(focusSubs({ code: 'BBCA', tf: 'D', bookCode: null }))).toEqual([
      'bars:BBCA:1d', 'bars:BBCA:1m', 'book:BBCA', 'done:BBCA', 'quote:BBCA', 'trades:BBCA',
    ]);
  });

  it('maps each chart timeframe onto the stream set', () => {
    const bars = (tf: Parameters<typeof focusSubs>[0]['tf']) =>
      focusSubs({ code: 'BBCA', tf, bookCode: null }).filter(s => s.channel === 'bars').map(s => s.timeframe).sort();
    expect(bars('1m')).toEqual(['1m']);
    expect(bars('5m')).toEqual(['5m']);
    expect(bars('15m')).toEqual(['15m']);
    expect(bars('30m')).toEqual(['15m']);
    expect(bars('1h')).toEqual(['1h']);
    expect(bars('4h')).toEqual(['1h']);
    expect(bars('W')).toEqual(['1d']);
  });

  it('a pinned book ticker adds book and trades', () => {
    expect(keys(focusSubs({ code: 'BBCA', tf: '1h', bookCode: 'BBRI' }))).toEqual([
      'bars:BBCA:1h', 'book:BBCA', 'book:BBRI', 'done:BBCA', 'quote:BBCA', 'trades:BBCA', 'trades:BBRI',
    ]);
    expect(keys(focusSubs({ code: null, tf: 'D', bookCode: 'bbri' }))).toEqual(['book:BBRI', 'trades:BBRI']);
  });

  it('nothing for no chart, an index, a foreign code or a wildcard', () => {
    expect(focusSubs({ code: null, tf: 'D', bookCode: null })).toEqual([]);
    expect(focusSubs({ code: 'JKSE.INDX', tf: 'D', bookCode: null })).toEqual([]);
    expect(focusSubs({ code: 'AAPL.US', tf: 'D', bookCode: null })).toEqual([]);
    expect(focusSubs({ code: '*', tf: 'D', bookCode: '*' })).toEqual([]);
  });
});
