import { describe, expect, it, vi } from 'vitest';
import { createCryptoProvider } from '../../../src/main/providers/crypto';
import type { FetchFn } from '../../../src/main/providers/types';

/** A provider whose fetch records every URL and answers with `respond`. */
function make(respond: (u: URL) => Response) {
  const urls: URL[] = [];
  const fetch: FetchFn = vi.fn(async (url: string) => {
    const u = new URL(url);
    urls.push(u);
    return respond(u);
  });
  const p = createCryptoProvider({ fetch, sleep: async () => {} });
  return { p, urls };
}

const DAY = Date.UTC(2026, 9, 8);
/** One Binance kline row: [openTime, o, h, l, c, baseVol, closeTime, quoteVol, …]. */
const kline = (openMs: number, close: number, quoteVol = 123_456): (string | number)[] => [
  openMs, String(close - 1), String(close + 1), String(close - 2), String(close), '10.5', openMs + 86_400_000 - 1, String(quoteVol),
  42, '5', '999', '0',
];

describe('createCryptoProvider', () => {
  it('has the crypto id and the pacing it promises', async () => {
    const { p } = make(() => Response.json({}));
    expect([p.id, p.concurrency, p.liveBatchSize]).toEqual(['crypto', 2, 50]);
    expect(p.callsUsed).toBe(0);
    expect(await p.listSymbols()).toEqual([]);
    expect(await p.bulkDay(20261008)).toBeNull();
    expect(await p.corpActions(20261008)).toEqual([]);
  });

  it('lists every USDT pair trading now on either exchange, as CC codes, once each', async () => {
    const { p, urls } = make((u) => {
      if (u.pathname === '/api/v3/exchangeInfo') {
        return Response.json({
          symbols: [
            { symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT' },
            { symbol: 'ETHUSDT', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'USDT' },
            { symbol: 'XRPBTC', status: 'TRADING', baseAsset: 'XRP', quoteAsset: 'BTC' },
            { symbol: 'LUNATUSDT', status: 'BREAK', baseAsset: 'LUNA', quoteAsset: 'USDT' },
          ],
        });
      }
      if (u.pathname === '/api/v5/public/instruments') {
        return Response.json({
          code: '0',
          data: [
            { instId: 'ETH-USDT', baseCcy: 'ETH', quoteCcy: 'USDT', state: 'live' },
            { instId: 'TON-USDT', baseCcy: 'TON', quoteCcy: 'USDT', state: 'live' },
            { instId: 'ABC-USDT', baseCcy: 'ABC', quoteCcy: 'USDT', state: 'suspend' },
            { instId: 'ABC-USDC', baseCcy: 'ABC', quoteCcy: 'USDC', state: 'live' },
          ],
        });
      }
      return Response.json({});
    });
    expect(await p.listMarketSymbols!('CC')).toEqual([
      { code: 'BTC-USD.CC', name: 'BTC-USD', type: 'Currency', isin: null },
      { code: 'ETH-USD.CC', name: 'ETH-USD', type: 'Currency', isin: null },
      { code: 'TON-USD.CC', name: 'TON-USD', type: 'Currency', isin: null },
    ]);
    expect(urls.map((u) => u.pathname)).toEqual(['/api/v3/exchangeInfo', '/api/v5/public/instruments']);
    expect(urls[1].searchParams.get('instType')).toBe('SPOT');
    expect(await p.listMarketSymbols!('US')).toEqual([]);
  });

  it('keeps the other exchange\'s pairs when one fails, and throws when both do', async () => {
    const okx = Response.json({ code: '0', data: [{ instId: 'TON-USDT', baseCcy: 'TON', quoteCcy: 'USDT', state: 'live' }] });
    const down = () => new Response('down', { status: 500 });
    const onlyOkx = make((u) => (u.pathname === '/api/v3/exchangeInfo' ? down() : okx));
    expect((await onlyOkx.p.listMarketSymbols!('CC')).map((s) => s.code)).toEqual(['TON-USD.CC']);
    const neither = make(() => down());
    await expect(neither.p.listMarketSymbols!('CC')).rejects.toMatchObject({ kind: 'http' });
  });

  it('maps Binance daily klines: date from the close time (UTC), adjClose = close, volume = quote volume', async () => {
    const { p, urls } = make(() => Response.json([kline(DAY, 100), kline(DAY + 86_400_000, 102, 5_555)]));
    expect(await p.history('BTC-USD.CC')).toEqual([
      { code: 'BTC-USD.CC', date: 20261008, open: 99, high: 101, low: 98, close: 100, adjClose: 100, volume: 123_456 },
      { code: 'BTC-USD.CC', date: 20261009, open: 101, high: 103, low: 100, close: 102, adjClose: 102, volume: 5_555 },
    ]);
    const q = urls[0].searchParams;
    expect(urls[0].pathname).toBe('/api/v3/klines');
    expect([q.get('symbol'), q.get('interval'), q.get('limit'), q.has('startTime')]).toEqual(['BTCUSDT', '1d', '1000', false]);
  });

  it('pages a history asked from a date with startTime, 1000 bars a call', async () => {
    const start = Date.UTC(2026, 9, 1);
    const { p, urls } = make((u) => {
      const from = Number(u.searchParams.get('startTime'));
      const n = from <= start ? 1000 : 1;
      return Response.json(Array.from({ length: n }, (_, i) => kline(from + i * 86_400_000, 100)));
    });
    const bars = await p.history('BTC-USD.CC', 20261001);
    expect(bars).toHaveLength(1001);
    expect(bars[0].date).toBe(20261001);
    expect(urls.map((u) => u.searchParams.get('startTime'))).toEqual([String(start), String(start + 1000 * 86_400_000)]);
  });

  it('falls back to OKX when Binance refuses the pair, reading its candles (quote volume in volCcy)', async () => {
    const { p, urls } = make((u) => {
      if (u.pathname === '/api/v3/klines') return new Response(JSON.stringify({ code: -1121, msg: 'Invalid symbol.' }), { status: 400 });
      return Response.json({
        code: '0',
        data: [
          [String(DAY), '100', '105', '95', '104', '10', '1040', '1040', '1'],
          [String(DAY - 86_400_000), '95', '101', '94', '100', '10', '1000', '1000', '1'],
        ],
      });
    });
    expect(await p.history('ABC-USD.CC')).toEqual([
      { code: 'ABC-USD.CC', date: 20261007, open: 95, high: 101, low: 94, close: 100, adjClose: 100, volume: 1000 },
      { code: 'ABC-USD.CC', date: 20261008, open: 100, high: 105, low: 95, close: 104, adjClose: 104, volume: 1040 },
    ]);
    expect(urls.map((u) => u.pathname)).toEqual(['/api/v3/klines', '/api/v5/market/history-candles']);
    const q = urls[1].searchParams;
    expect([q.get('instId'), q.get('bar'), q.get('limit')]).toEqual(['ABC-USDT', '1Dutc', '100']);
  });

  it('reads EODHD\'s numbered aliases (TON11419, UNI7083) as their coin', async () => {
    const { p, urls } = make(() => Response.json([]));
    await p.history('TON11419-USD.CC');
    expect(urls[0].searchParams.get('symbol')).toBe('TONUSDT');
    await p.liveQuotes!(['UNI7083-USD.CC']);
    expect(JSON.parse(urls.at(-1)!.searchParams.get('symbols')!)).toEqual(['UNIUSDT']);
  });

  it('keeps the digits that are part of a coin\'s own name (C98, API3)', async () => {
    const { p, urls } = make(() => Response.json([]));
    await p.history('C98-USD.CC');
    await p.history('API3-USD.CC');
    expect(urls.map((u) => u.searchParams.get('symbol'))).toEqual(['C98USDT', 'API3USDT']);
  });

  it('maps Binance 24h tickers: quote volume as volume, timestamp from closeTime, unknown rows dropped', async () => {
    const close = 1_760_000_000_000;
    const { p, urls } = make(() => Response.json([
      { symbol: 'BTCUSDT', openPrice: '100', highPrice: '110', lowPrice: '90', lastPrice: '105', volume: '5', quoteVolume: '525', closeTime: close },
      { symbol: 'OTHUSDT', openPrice: '1', highPrice: '1', lowPrice: '1', lastPrice: '1', closeTime: close },
    ]));
    expect(await p.liveQuotes!(['BTC-USD.CC'])).toEqual([
      { code: 'BTC-USD.CC', timestamp: close / 1000, open: 100, high: 110, low: 90, close: 105, volume: 525 },
    ]);
    expect(urls[0].pathname).toBe('/api/v3/ticker/24hr');
    expect(JSON.parse(urls[0].searchParams.get('symbols')!)).toEqual(['BTCUSDT']);
  });

  it('takes OKX SPOT tickers when Binance fails, in one call for the whole book', async () => {
    const { p, urls } = make((u) => {
      if (u.pathname === '/api/v3/ticker/24hr') return new Response('bad', { status: 400 });
      return Response.json({
        code: '0',
        data: [
          { instId: 'BTC-USDT', ts: '1760000000000', open24h: '100', high24h: '110', low24h: '90', last: '105', vol24h: '5', volCcy24h: '525' },
          { instId: 'ETH-USDT', ts: '1760000000000', open24h: '10', high24h: '11', low24h: '9', last: '10.5', vol24h: '50', volCcy24h: '520' },
        ],
      });
    });
    expect(await p.liveQuotes!(['BTC-USD.CC'])).toEqual([
      { code: 'BTC-USD.CC', timestamp: 1_760_000_000, open: 100, high: 110, low: 90, close: 105, volume: 525 },
    ]);
    expect(urls.map((u) => u.pathname)).toEqual(['/api/v3/ticker/24hr', '/api/v5/market/tickers']);
    expect(urls[1].searchParams.get('instType')).toBe('SPOT');
  });

  it('refuses a code that is not a CC pair', async () => {
    const { p } = make(() => Response.json([]));
    await expect(p.history('AAPL.US')).rejects.toMatchObject({ kind: 'format' });
    await expect(p.history('BBCA')).rejects.toMatchObject({ kind: 'format' });
    await expect(p.liveQuotes!(['AAPL.US'])).rejects.toMatchObject({ kind: 'format' });
  });
});
