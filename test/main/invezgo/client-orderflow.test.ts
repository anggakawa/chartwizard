import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { createInvezgoClient, currentTapeLimit, InvezgoError, resetTapeLimit } from '../../../src/main/invezgo/client';
import { OF_MAX_TRADES } from '../../../src/shared/orderflow';
import { fakeArthara } from '../../helpers/fake-arthara';

const DIR = fileURLToPath(new URL('../../fixtures/invezgo/', import.meta.url));
const text = (name: string): string => readFileSync(`${DIR}${name}.json`, 'utf8');
const fixture = (name: string): unknown => JSON.parse(text(name));

let a: ReturnType<typeof fakeArthara>;
let c: ReturnType<typeof createInvezgoClient>;
beforeEach(() => {
  resetTapeLimit();
  a = fakeArthara();
  c = createInvezgoClient({ key: 'ivz_live_SECRET_KEY', userAgent: 'Chartwizard/9.9.9', fetch: a.fetch, sleep: a.sleep, now: a.now });
});

const q = { code: 'BBCA', date: 20261119 };
const caught = async (p: Promise<unknown>): Promise<InvezgoError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(InvezgoError);
  return e as InvezgoError;
};
const trade = {
  order_id: 202611190000016149, buy_order_id: 428, sell_order_id: 13733, board: 'RG', time: '09:15:07', price: 5675, volume: 500000,
  buyer: 'RO', seller: 'XL', buyer_dom: 'F', seller_dom: 'D', type: 'BUY', avg_price: 5661.69,
};

describe('the time table', () => {
  it('asks for 5-minute intervals of one stock and one session', async () => {
    a.reply({ body: [] });
    await c.timeTable(q);
    expect(a.requests[0].url.pathname).toBe('/analysis/time-table/BBCA');
    expect(Object.fromEntries(a.requests[0].url.searchParams)).toEqual({ date: '2026-11-19', range: '5' });
  });

  it('turns lots into whole shares, oldest interval first', async () => {
    a.reply({ body: fixture('time-table-BBCA-20261119') });
    const rows = await c.timeTable(q);
    expect(rows.map((r) => r.minute)).toEqual([...rows.map((r) => r.minute)].sort((x, y) => x - y));
    // 16:20: 0.78 lots bought, none sold; 16:10: 12,665 and 332 lots.
    expect(rows.find((r) => r.minute === 16 * 60 + 20)).toEqual({ minute: 980, buyVol: 78, sellVol: 0 });
    expect(rows.find((r) => r.minute === 16 * 60 + 10)).toEqual({ minute: 970, buyVol: 1266500, sellVol: 33200 });
  });

  it('leaves out an interval of all zeros and refuses an answer it cannot read', async () => {
    a.reply({ body: [{ time: '09:00', buy_lot: 0, sell_lot: 0 }, { time: '09:05', buy_lot: 1, sell_lot: 2 }] });
    expect(await c.timeTable(q)).toEqual([{ minute: 545, buyVol: 100, sellVol: 200 }]);
    for (const bad of [{ time: '9am', buy_lot: 1, sell_lot: 1 }, { time: '09:00', buy_lot: 'many', sell_lot: 1 }, { time: '09:00', buy_lot: -1, sell_lot: 1 }]) {
      a.reply({ body: [bad] });
      expect((await caught(c.timeTable(q))).code).toBe('format');
    }
  });
});

describe('the price table', () => {
  it('reads shares and trade counts per price, lowest price first', async () => {
    a.reply({ body: fixture('price-table-BBCA-20261119') });
    const rows = await c.priceTable(q);
    expect(a.requests[0].url.pathname).toBe('/analysis/price-table/BBCA');
    expect(Object.fromEntries(a.requests[0].url.searchParams)).toEqual({ date: '2026-11-19' });
    expect(rows[0]).toEqual({ price: 5300, buyVol: 1500, sellVol: 0, buyFreq: 1, sellFreq: 0 });
    expect(rows.map((r) => r.price)).toEqual([...rows.map((r) => r.price)].sort((x, y) => x - y));
  });

  it('refuses a row without a price or with a figure that is not whole', async () => {
    for (const bad of [{ price: 0, buy_volume: 1, sell_volume: 1, buy_freq: 1, sell_freq: 1 }, { price: 100, buy_volume: 1.5, sell_volume: 1, buy_freq: 1, sell_freq: 1 }]) {
      a.reply({ body: [bad] });
      expect((await caught(c.priceTable(q))).code).toBe('format');
    }
  });
});

describe('the largest trades', () => {
  it('asks for the regular board, largest first, at or above the size, one page of 500', async () => {
    a.reply({ body: { totalPage: 1, page: 1, nextPage: null, data: [] } });
    expect(await c.largeTrades({ ...q, minimum: 88200 })).toEqual({ trades: [], cut: false });
    expect(a.requests[0].url.pathname).toBe('/analysis/running-trade/BBCA');
    expect(Object.fromEntries(a.requests[0].url.searchParams)).toEqual({
      date: '2026-11-19', market: 'RG', orderby: 'VOLUME', sort: 'DESC', limit: '500', minimum: '88200',
    });
  });

  it('reads a trade: its second, price, shares, side, both brokers and whether each is foreign', async () => {
    a.reply({ body: { totalPage: 1, page: 1, nextPage: null, data: [trade, { ...trade, type: 'SELL', buyer_dom: 'D', seller_dom: 'F' }, { ...trade, type: 'UNKNOWN' }] } });
    const { trades, cut } = await c.largeTrades({ ...q, minimum: 100 });
    expect(cut).toBe(false);
    expect(trades[0]).toEqual({
      second: 9 * 3600 + 15 * 60 + 7, price: 5675, volume: 500000, side: 1, buyer: 'RO', seller: 'XL', buyerForeign: true, sellerForeign: false,
      buyOrder: 428, sellOrder: 13733,
    });
    expect(trades.map((t) => t.side)).toEqual([1, -1, 0]);
    expect(trades[1]).toMatchObject({ buyerForeign: false, sellerForeign: true });
  });

  it('says the answer was cut when there are more pages', async () => {
    a.reply({ body: fixture('running-trade-BBCA-20261119') });
    const { trades, cut } = await c.largeTrades({ ...q, minimum: 100 });
    expect(cut).toBe(true);
    expect(trades).toHaveLength(5);
  });

  it('never carries the trade number, which JSON cannot hold', async () => {
    // The fixture's text holds numbers past 2^53; whatever they parse to, no trade keeps one.
    expect(text('running-trade-BBCA-20261119')).toMatch(/"order_id": 2026111900000\d+/);
    a.reply({ body: text('running-trade-BBCA-20261119') });
    const { trades } = await c.largeTrades({ ...q, minimum: 100 });
    for (const t of trades) expect(Object.values(t).every((v) => typeof v !== 'number' || Number.isSafeInteger(v))).toBe(true);
    expect(Object.keys(trades[0])).not.toContain('order_id');
  });

  it('refuses a trade it cannot read', async () => {
    a.reply({ body: { totalPage: 1, nextPage: null, data: [{ ...trade, time: '09:15' }] } });
    expect((await caught(c.largeTrades({ ...q, minimum: 100 }))).code).toBe('format');
    a.reply({ body: [trade] });
    expect((await caught(c.largeTrades({ ...q, minimum: 100 }))).code).toBe('format');
  });
});

describe('a date Invezgo no longer serves', () => {
  it('is `gone`, not a failed call and not charged', async () => {
    a.reply({ status: 503, body: { statusCode: 503, message: 'Running trade data is not available' } });
    expect(await caught(c.largeTrades({ ...q, minimum: 100 }))).toMatchObject({ code: 'gone', status: 503, stop: false });
    a.reply({ status: 503, body: { statusCode: 503, message: 'Price table data is not available' } });
    expect((await caught(c.priceTable(q))).code).toBe('gone');
    expect(c.calls).toBe(0);
  });

  it('is told apart from an outage', async () => {
    a.reply({ status: 503, body: { statusCode: 503, message: 'Service Unavailable' } });
    expect(await caught(c.timeTable(q))).toMatchObject({ code: 'server', status: 503 });
    a.reply({ status: 503, body: '<html>bad gateway</html>' });
    expect((await caught(c.timeTable(q))).code).toBe('server');
  });
});

describe('the negotiated board', () => {
  it('is read by time, one page of 500, without a smallest size', async () => {
    a.reply({ body: { totalPage: 1, page: 1, nextPage: null, data: [{ ...trade, board: 'NG', volume: 1415652000 }] } });
    const { trades, cut } = await c.offBoardTrades(q);
    expect(a.requests[0].url.pathname).toBe('/analysis/running-trade/BBCA');
    expect(Object.fromEntries(a.requests[0].url.searchParams)).toEqual({ date: '2026-11-19', market: 'NG', limit: '500' });
    expect(trades).toHaveLength(1);
    expect(trades[0]).toMatchObject({ volume: 1415652000, side: 1 });
    expect(cut).toBe(false);
  });
});

describe('the limit of the running trade', () => {
  const refusal = fixture('running-trade-limit-422') as { message: string };
  const page = { totalPage: 1, page: 1, nextPage: null, data: [trade] };
  const limits = (): number[] => a.requests.map((r) => Number(r.url.searchParams.get('limit')));

  it('is never above 500, the cap Invezgo publishes, on either board', async () => {
    expect(OF_MAX_TRADES).toBeLessThanOrEqual(500);
    a.reply({ body: page });
    a.reply({ body: page });
    await c.largeTrades({ ...q, minimum: 100 });
    await c.offBoardTrades(q);
    expect(limits()).toHaveLength(2);
    for (const limit of limits()) {
      expect(Number.isInteger(limit) && limit >= 1).toBe(true);
      expect(limit).toBeLessThanOrEqual(500);
    }
  });

  it('rejected at the cap already asked with is a `params` error naming it: not charged, not asked again', async () => {
    a.reply({ status: 422, body: refusal });
    const e = await caught(c.largeTrades({ ...q, minimum: 100 }));
    expect(e).toMatchObject({ code: 'params', param: 'limit', status: 422, stop: false, message: refusal.message });
    expect(a.requests).toHaveLength(1);
    expect(c.calls).toBe(0);
  });

  it('is lowered to the cap Invezgo names, asked once more, and kept for every later read of the process', async () => {
    for (const [status, message] of [[422, '`limit`: Too big: expected number to be <=200'], [400, '`limit`: Number must be less than or equal to 100']] as const) {
      a.reply({ status, body: { statusCode: status, message } });
      a.reply({ body: page });
      expect((await c.largeTrades({ ...q, minimum: 100 })).trades).toHaveLength(1);
    }
    expect(limits()).toEqual([500, 200, 200, 100]);
    expect(c.calls).toBe(2);
    expect(currentTapeLimit()).toBe(100);
    // Another client of the same process starts from the lowered cap.
    const other = createInvezgoClient({ key: 'k', userAgent: 'x', fetch: a.fetch, sleep: a.sleep, now: a.now });
    a.reply({ body: page });
    await other.offBoardTrades(q);
    expect(limits().at(-1)).toBe(100);
  });

  it('is not lowered by a rejection that names no cap, or by the rejection of another parameter', async () => {
    a.reply({ status: 422, body: { statusCode: 422, message: '`limit`: Invalid input' } });
    expect((await caught(c.largeTrades({ ...q, minimum: 100 }))).code).toBe('params');
    a.reply({ status: 422, body: { statusCode: 422, message: '`minimum`: Number must be less than or equal to 100' } });
    expect(await caught(c.largeTrades({ ...q, minimum: 100 }))).toMatchObject({ code: 'params', param: 'minimum' });
    expect(a.requests).toHaveLength(2);
    expect(currentTapeLimit()).toBe(500);
  });

  it('a 4xx that names no parameter stays a refusal of the stock', async () => {
    a.reply({ status: 422, body: { statusCode: 422, message: 'Unknown stock code' } });
    expect(await caught(c.timeTable(q))).toMatchObject({ code: 'refused', param: null });
    a.reply({ status: 404, body: { statusCode: 404, message: '`code`: not found' } });
    expect((await caught(c.timeTable(q))).code).toBe('refused');
  });
});
