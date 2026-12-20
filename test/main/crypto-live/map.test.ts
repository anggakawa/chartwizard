// The exchanges' frames as books, trades and bars, and what is dropped: a frame is whatever the other end chose to send.
import { describe, expect, it } from 'vitest';
import { binanceEvent, binanceTopics, BINANCE_PROTOCOL, BINANCE_URLS, okxCandleTopics, okxEvents, OKX_BUSINESS_URLS, OKX_PROTOCOL, OKX_PUBLIC_URLS, okxPublicTopics } from '../../../src/main/crypto-live/map';

const bn = (stream: string, data: unknown) => binanceEvent({ stream, data });
const okx = (channel: string, data: unknown) => okxEvents({ arg: { channel, instId: 'TON-USDT' }, data });
const T = Date.UTC(2026, 11, 19, 16);   // 23:00 WIB

it('connects only to the two exchanges, encrypted', () => {
  for (const u of [...BINANCE_URLS, ...OKX_PUBLIC_URLS, ...OKX_BUSINESS_URLS]) expect(u).toMatch(/^wss:\/\/(data-stream\.binance\.vision|stream\.binance\.com|ws\.okx\.com(:8443)?)\//);
});

it('names the topics as each exchange does', () => {
  expect(binanceTopics('BTCUSDT', ['D', '1h'], true)).toEqual(['btcusdt@depth20@1000ms', 'btcusdt@kline_1d', 'btcusdt@kline_1h', 'btcusdt@aggTrade']);
  expect(binanceTopics('BTCUSDT', ['D'], false)).toEqual(['btcusdt@depth20@1000ms', 'btcusdt@kline_1d']);
  expect([...okxPublicTopics('TON-USDT', true), ...okxCandleTopics('TON-USDT', ['D', '4h'])])
    .toEqual(['books5:TON-USDT', 'trades:TON-USDT', 'candle1Dutc:TON-USDT', 'candle4H:TON-USDT']);
  expect(JSON.parse(BINANCE_PROTOCOL.subscribe(['a@b']))).toMatchObject({ method: 'SUBSCRIBE', params: ['a@b'] });
  expect(JSON.parse(OKX_PROTOCOL.unsubscribe(['trades:TON-USDT']))).toEqual({ op: 'unsubscribe', args: [{ channel: 'trades', instId: 'TON-USDT' }] });
});

describe('Binance', () => {
  it('reads a book, whose amounts are coins', () => {
    expect(bn('btcusdt@depth20@1000ms', { bids: [['100.5', '0.25']], asks: [['100.6', '2']] })).toEqual({
      pair: 'BTCUSDT', kind: 'book', bids: [{ price: 100.5, lot: 0.25, freq: 0, pct: null }], offers: [{ price: 100.6, lot: 2, freq: 0, pct: null }],
    });
  });

  it('calls a trade a sale when the buyer was the one waiting', () => {
    const side = (m: boolean) => (bn('btcusdt@aggTrade', { p: '100', q: '0.5', T, m }) as { trades: unknown[] }).trades;
    expect(side(true)).toEqual([{ price: 100, lot: 0.5, value: 50, side: 'SELL', ts: T }]);
    expect(side(false)).toEqual([{ price: 100, lot: 0.5, value: 50, side: 'BUY', ts: T }]);
  });

  it('keys a day bar by its UTC date and an intraday bar by the WIB clock, in dollars by side', () => {
    const k = { t: T, o: '1', h: '3', l: '1', c: '2', q: '100', Q: '70' };
    expect(bn('btcusdt@kline_4h', { k: { ...k, i: '4h' } })).toEqual({ pair: 'BTCUSDT', kind: 'bar', tf: '4h', bar: { t: 202612192300, o: 1, h: 3, l: 1, c: 2, v: 100, buy: 70, sell: 30 } });
    expect(bn('btcusdt@kline_1d', { k: { ...k, t: Date.UTC(2026, 11, 20), i: '1d' } })).toMatchObject({ tf: 'D', bar: { t: 20261220 } });
  });
});

describe('OKX', () => {
  it('reads a book with its order counts, trades, and candles without sides', () => {
    expect(okx('books5', [{ bids: [['5', '10', '0', '3']], asks: [] }])).toEqual([{ pair: 'TON-USDT', kind: 'book', bids: [{ price: 5, lot: 10, freq: 3, pct: null }], offers: [] }]);
    expect(okx('trades', [{ px: '5', sz: '2', side: 'sell', ts: String(T) }])).toEqual([{ pair: 'TON-USDT', kind: 'trade', trades: [{ price: 5, lot: 2, value: 10, side: 'SELL', ts: T }] }]);
    expect(okx('candle4H', [[String(T), '1', '3', '1', '2', '50', '100', '100', '0']])).toEqual([{ pair: 'TON-USDT', kind: 'bar', tf: '4h', bar: { t: 202612192300, o: 1, h: 3, l: 1, c: 2, v: 100 } }]);
  });
});

it('drops what it cannot use, and never throws', () => {
  const junk: unknown[] = [null, undefined, 1, 'x', [], {}, { stream: 5, data: {} }, { stream: 'btcusdt@depth20', data: null }, { stream: 'btcusdt@kline_1h', data: { k: null } },
    { stream: 'btcusdt@kline_9h', data: { k: { i: '9h' } } }, { arg: null, data: [] }, { arg: { channel: 'books5', instId: 'X' }, data: [null] }, { arg: { channel: 'candle4H', instId: 'X' }, data: [5, [], null] },
    { arg: { channel: '__proto__', instId: 'X' }, data: [{}] }, { result: null, id: 1 }];
  for (const j of junk) {
    expect(binanceEvent(j)?.kind === 'bar').toBe(false);
    expect(okxEvents(j).filter(e => e.kind !== 'book')).toEqual([]);
  }
  const rows = [['-1', '5'], ['5', '-1'], ['0', '1'], ['1e999', '1'], ['x', '1'], [{}, []], null, ['7', '1']];
  expect(bn('btcusdt@depth20@1000ms', { bids: rows, asks: 'no' })).toMatchObject({ bids: [{ price: 7, lot: 1 }], offers: [] });
  for (const bad of [{ p: '-1', q: '1' }, { p: '1', q: 'Infinity' }, { p: '1', q: '1', T: 'soon' }]) expect(bn('btcusdt@aggTrade', { T, ...bad })).toMatchObject({ trades: [] });
  const k = { i: '1h', t: T, o: '1', h: '1', l: '1', c: '1', q: '1' };
  for (const bad of [{ l: '-1' }, { o: '0' }, { t: -5 }, { q: '-3' }]) expect(bn('btcusdt@kline_1h', { k: { ...k, ...bad } })).toBeNull();
});

it('reads no more of a huge frame than an exchange would send', () => {
  const huge = Array.from({ length: 100_000 }, (_, i) => [String(i + 1), '1']);
  expect((bn('btcusdt@depth20@1000ms', { bids: huge, asks: huge }) as { bids: unknown[] }).bids).toHaveLength(50);
  expect((okx('trades', huge.map(() => ({ px: '1', sz: '1', side: 'buy', ts: T })))[0] as { trades: unknown[] }).trades).toHaveLength(100);
});
