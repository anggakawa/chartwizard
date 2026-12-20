// The crypto pair's intraday bars and taker volume: Binance first, OKX behind it, and what is said when neither has the coin.
import { describe, expect, it } from 'vitest';
import { createCryptoProvider } from '../../../src/main/providers/crypto';

const NOW = Date.UTC(2026, 11, 20, 2, 7, 30);
const MIN = 60_000;

/** A Binance kline: $100 traded, $70 of it started by buyers. */
const kline = (openMs: number, close = 10) => [openMs, '9', '12', '8', String(close), '1', openMs + 1, '100', 5, '0.7', '70', '0'];
/** An OKX candle: [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]. */
const candle = (openMs: number, close = 20) => [String(openMs), '19', '22', '18', String(close), '3', '60', '60', '1'];

function make(respond: (u: URL) => Response | Promise<Response>) {
  const urls: URL[] = [];
  const p = createCryptoProvider({
    fetch: async (url) => { const u = new URL(url); urls.push(u); return respond(u); }, sleep: async () => {}, now: () => NOW,
  });
  return { p, urls };
}
const isBinance = (u: URL) => u.host === 'api.binance.com';
const noSymbol = () => Response.json({ code: -1121, msg: 'Invalid symbol.' }, { status: 400 });
const noInstrument = () => Response.json({ code: '51001', msg: "Instrument ID doesn't exist", data: [] });

describe('intraday', () => {
  it('reads three pages of klines that meet, the forming bar in the last, keyed on the WIB clock', async () => {
    const { p, urls } = make((u) => Response.json([kline(Number(u.searchParams.get('endTime')) + 1 - 5 * MIN)]));
    const r = await p.intraday!('BTC-USD.CC', '5m');
    expect(urls.map(u => u.searchParams.get('interval'))).toEqual(['5m', '5m', '5m']);
    const spans = urls.map(u => [Number(u.searchParams.get('startTime')), Number(u.searchParams.get('endTime'))]).sort((a, b) => a[0] - b[0]);
    expect(spans[0][1] + 1).toBe(spans[1][0]);
    expect(spans[1][1] + 1).toBe(spans[2][0]);
    expect(spans[2][1] + 1).toBe(Date.UTC(2026, 11, 20, 2, 10));
    expect(r.venue).toBe('binance');
  });

  it('keys bars in WIB, counts volume in dollars, and splits it by who started the trade', async () => {
    const last = Date.UTC(2026, 11, 20, 2, 5);
    const { p } = make((u) => Response.json(Number(u.searchParams.get('endTime')) > last ? [kline(last - 5 * MIN), kline(last, 11)] : []));
    const r = await p.intraday!('BTC-USD.CC', '5m');
    expect(r.bars).toEqual([{ t: 202612200900, o: 9, h: 12, l: 8, c: 10, v: 100 }, { t: 202612200905, o: 9, h: 12, l: 8, c: 11, v: 100 }]);
    expect(r.flow).toEqual([{ t: 202612200900, buy: 70, sell: 30 }, { t: 202612200905, buy: 70, sell: 30 }]);
  });

  it('takes OKX when Binance lacks the pair, without a taker split', async () => {
    const at = Date.UTC(2026, 11, 20, 0);
    const { p, urls } = make((u) => (isBinance(u) ? noSymbol() : Response.json({ code: '0', data: [candle(at), candle(at - 4 * 60 * MIN)] })));
    const r = await p.intraday!('HYPE-USD.CC', '4h');
    expect(r.bars.map(b => b.t)).toEqual([202612200300, 202612200700]);
    expect([r.venue, r.flow]).toEqual(['okx', undefined]);
    expect(urls.at(-1)!.searchParams.get('bar')).toBe('4H');
  });

  it('takes OKX when Binance cannot be reached, and when its bars stopped long ago', async () => {
    const okx = () => Response.json({ code: '0', data: [candle(NOW - 60 * MIN)] });
    const blocked = make((u) => { if (isBinance(u)) throw new TypeError('fetch failed'); return okx(); });
    expect((await blocked.p.intraday!('BTC-USD.CC', '1h')).venue).toBe('okx');
    const halted = make((u) => (isBinance(u) ? Response.json([kline(Number(u.searchParams.get('startTime')))].filter(() => Number(u.searchParams.get('endTime')) < NOW - 1000 * 60 * MIN)) : okx()));
    expect((await halted.p.intraday!('LUNA-USD.CC', '1h')).venue).toBe('okx');
  });

  it('says the coin is not traded, or that neither exchange could be read', async () => {
    const none = make((u) => (isBinance(u) ? noSymbol() : noInstrument()));
    await expect(none.p.intraday!('NOPE-USD.CC', '5m')).rejects.toThrow('Neither Binance nor OKX trades NOPE against USDT');
    const down = make(() => { throw new TypeError('fetch failed'); });
    await expect(down.p.intraday!('BTC-USD.CC', '5m')).rejects.toThrow(/^Binance and OKX could not be read\. Binance: .*fetch failed.*OKX: .*fetch failed/);
  });
});

describe('takerDays', () => {
  it('gives each UTC day its dollars bought and sold, and null for a pair Binance does not have', async () => {
    const day = Date.UTC(2026, 11, 19);
    const { p } = make((u) => Response.json(Number(u.searchParams.get('endTime')) > day && Number(u.searchParams.get('startTime')) <= day ? [kline(day)] : []));
    expect(await p.takerDays!('BTC-USD.CC')).toEqual([{ t: 20261219, buy: 70, sell: 30 }]);
    expect(await make(noSymbol).p.takerDays!('HYPE-USD.CC')).toBeNull();
  });
});
