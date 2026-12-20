// Binance's and OKX's stream frames as the app's books, trades and bars, and the topics that bring them. Pure.
import type { CryptoBarTf, LiveCryptoBar } from '../../shared/crypto-live';
import { utcDay } from '../../shared/crypto-live';
import { INTRADAY_TFS, type IntradayTf } from '../../shared/intraday';
import type { LiveTick, OrderbookLevel } from '../../shared/live-feed';
import { BINANCE_INTERVAL, cryptoBar, isRow, num, OKX_BAR } from '../providers/crypto';
import type { TopicProtocol } from './socket';

/** What a frame says of one pair; `pair` as the exchange names it. */
export type LiveEvent = { pair: string } & (
  | { kind: 'book'; bids: OrderbookLevel[]; offers: OrderbookLevel[] }
  | { kind: 'trade'; trades: Omit<LiveTick, 'code'>[] }
  | { kind: 'bar'; tf: CryptoBarTf; bar: LiveCryptoBar });

export const BINANCE_URLS = ['wss://data-stream.binance.vision/stream', 'wss://stream.binance.com/stream'] as const;
export const OKX_PUBLIC_URLS = ['wss://ws.okx.com/ws/v5/public', 'wss://ws.okx.com:8443/ws/v5/public'] as const;
/** OKX streams its candles from an address of their own. */
export const OKX_BUSINESS_URLS = ['wss://ws.okx.com/ws/v5/business', 'wss://ws.okx.com:8443/ws/v5/business'] as const;

const binanceOp = (method: string) => (topics: readonly string[]): string => JSON.stringify({ method, params: topics, id: 1 });
export const BINANCE_PROTOCOL: TopicProtocol = {
  subscribe: binanceOp('SUBSCRIBE'), unsubscribe: binanceOp('UNSUBSCRIBE'), ping: JSON.stringify({ method: 'LIST_SUBSCRIPTIONS', id: 2 }),
};

/** An OKX topic is held as `channel:instId`. */
const okxOp = (op: string) => (topics: readonly string[]): string =>
  JSON.stringify({ op, args: topics.map((t) => ({ channel: t.slice(0, t.indexOf(':')), instId: t.slice(t.indexOf(':') + 1) })) });
export const OKX_PROTOCOL: TopicProtocol = { subscribe: okxOp('subscribe'), unsubscribe: okxOp('unsubscribe'), ping: 'ping' };

const binanceInterval = (tf: CryptoBarTf): string => (tf === 'D' ? '1d' : BINANCE_INTERVAL[tf]);
const okxCandle = (tf: CryptoBarTf): string => `candle${tf === 'D' ? '1Dutc' : OKX_BAR[tf]}`;
const TFS: readonly CryptoBarTf[] = ['D', ...INTRADAY_TFS];
const BINANCE_TF = new Map(TFS.map((tf) => [binanceInterval(tf), tf]));
const OKX_TF = new Map(TFS.map((tf) => [okxCandle(tf), tf]));

/** The topics of a pair: its book and the bars of `tfs`, and its trades when a chart shows it. */
export function binanceTopics(pair: string, tfs: Iterable<CryptoBarTf>, trades: boolean): string[] {
  const s = pair.toLowerCase();
  return [`${s}@depth20@1000ms`, ...[...tfs].map((tf) => `${s}@kline_${binanceInterval(tf)}`), ...(trades ? [`${s}@aggTrade`] : [])];
}
export const okxPublicTopics = (pair: string, trades: boolean): string[] => [`books5:${pair}`, ...(trades ? [`trades:${pair}`] : [])];
export const okxCandleTopics = (pair: string, tfs: Iterable<CryptoBarTf>): string[] => [...tfs].map((tf) => `${okxCandle(tf)}:${pair}`);

/** More than either exchange sends in a frame; whatever a frame holds beyond it is not read. */
const MAX_LEVELS = 50;
const MAX_ROWS = 100;
/** A price, an amount or a time that can be used. */
const usable = (x: number): boolean => Number.isFinite(x) && x > 0;

/** Price rows, `[price, amount, …, orders]`, as levels; unusable ones are left out. */
function levels(rows: unknown, orders?: number): OrderbookLevel[] {
  if (!Array.isArray(rows)) return [];
  return rows.slice(0, MAX_LEVELS).flatMap((r: unknown) => {
    if (!Array.isArray(r)) return [];
    const price = num(r[0]), lot = num(r[1]);
    const freq = orders === undefined ? 0 : num(r[orders]);
    return usable(price) && usable(lot) ? [{ price, lot, freq: usable(freq) ? freq : 0, pct: null }] : [];
  });
}

function trade(price: number, lot: number, side: 'BUY' | 'SELL', ts: number): Omit<LiveTick, 'code'>[] {
  return usable(price) && usable(lot) && usable(ts) ? [{ price, lot, value: price * lot, side, ts }] : [];
}

/** A candle as the bar its timeframe's chart shows: a day is keyed by its UTC date, as the stored daily bars are. */
function barOf(tf: CryptoBarTf, openMs: unknown, o: unknown, h: unknown, l: unknown, c: unknown, quoteVol: unknown, buy?: unknown): LiveCryptoBar | null {
  const bar = cryptoBar(openMs, o, h, l, c, quoteVol);
  if (bar === null || !usable(num(openMs)) || ![bar.o, bar.h, bar.l, bar.c].every(usable) || bar.v < 0) return null;
  const bought = num(buy);
  return { ...bar, t: tf === 'D' ? utcDay(num(openMs)) : bar.t, ...(Number.isFinite(bought) && bought >= 0 ? { buy: bought, sell: Math.max(0, bar.v - bought) } : {}) };
}

/** A frame of Binance's combined stream, `{stream, data}`; null for an answer to a request and anything unknown. */
export function binanceEvent(m: unknown): LiveEvent | null {
  if (!isRow(m) || typeof m.stream !== 'string' || !isRow(m.data)) return null;
  const pair = m.stream.slice(0, m.stream.indexOf('@')).toUpperCase(), x = m.data;
  if (m.stream.includes('@depth')) return { pair, kind: 'book', bids: levels(x.bids), offers: levels(x.asks) };
  // `m`: the buyer's order was already waiting, so a seller started the trade.
  if (m.stream.endsWith('@aggTrade')) return { pair, kind: 'trade', trades: trade(num(x.p), num(x.q), x.m === true ? 'SELL' : 'BUY', num(x.T)) };
  const k = x.k;
  const tf = isRow(k) ? BINANCE_TF.get(String(k.i)) : undefined;
  if (!isRow(k) || tf === undefined) return null;
  const bar = barOf(tf, k.t, k.o, k.h, k.l, k.c, k.q, k.Q);
  return bar === null ? null : { pair, kind: 'bar', tf, bar };
}

/** A frame of either OKX stream, `{arg: {channel, instId}, data}`; null for an answer to a request and anything unknown. */
export function okxEvents(m: unknown): LiveEvent[] {
  if (!isRow(m) || !isRow(m.arg) || !Array.isArray(m.data)) return [];
  const pair = String(m.arg.instId), channel = String(m.arg.channel), data: unknown[] = m.data.slice(-MAX_ROWS);
  if (channel === 'books5') {
    const x = data.at(-1);
    return isRow(x) ? [{ pair, kind: 'book', bids: levels(x.bids, 3), offers: levels(x.asks, 3) }] : [];
  }
  if (channel === 'trades') {
    return [{ pair, kind: 'trade', trades: data.flatMap((x) => (isRow(x) ? trade(num(x.px), num(x.sz), x.side === 'sell' ? 'SELL' : 'BUY', num(x.ts)) : [])) }];
  }
  const tf = OKX_TF.get(channel);
  if (tf === undefined) return [];
  return data.flatMap((r): LiveEvent[] => {
    const bar = Array.isArray(r) ? barOf(tf, r[0], r[1], r[2], r[3], r[4], r[7]) : null;
    return bar === null ? [] : [{ pair, kind: 'bar', tf, bar }];
  });
}

/** The intraday timeframe or the day a chart of `tf` is built from. */
export const barTfOf = (tf: IntradayTf | 'D' | 'W'): CryptoBarTf => (tf === 'W' ? 'D' : tf);
