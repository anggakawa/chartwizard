import Database from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  getOfStamp, hasOkOnOrBefore, openOrderflowDb, ORDERFLOW_MIGRATIONS, priceRows, setOfStamp, stateOf, storedCodes, storedCount, storedDays, storedStamp,
  storeStockSession, storeStockState, storeStreamSession, timeRows, tradeRows, type StockSession,
} from '../../../src/main/db/orderflow';
import type { Db } from '../../../src/main/db/open';
import type { LargeTrade } from '../../../src/shared/orderflow';

const D = 20261119;
const trade = (volume: number, side: 1 | -1 | 0 = 1, second = 34000): LargeTrade =>
  ({ second, price: 5675, volume, side, buyer: 'RO', seller: 'XL', buyerForeign: true, sellerForeign: false, buyOrder: 428, sellOrder: 13733 });
const session = (over: Partial<StockSession> = {}): StockSession => ({
  code: 'BBCA', date: D, minimum: 88200, cut: false,
  time: [{ minute: 540, buyVol: 300, sellVol: 100 }, { minute: 545, buyVol: 0, sellVol: 0 }, { minute: 550, buyVol: 0, sellVol: 500 }],
  price: [{ price: 5650, buyVol: 0, sellVol: 600, buyFreq: 0, sellFreq: 4 }, { price: 5675, buyVol: 300, sellVol: 0, buyFreq: 2, sellFreq: 0 },
    { price: 5700, buyVol: 0, sellVol: 0, buyFreq: 0, sellFreq: 0 }],
  trades: [trade(500000), trade(200000, -1, 35000)],
  ...over,
});

let of: Db;
beforeEach(() => {
  of = openOrderflowDb(':memory:');
});

describe('orderflow.sqlite', () => {
  it('opens at the current schema version', () => {
    expect(of.pragma('user_version', { simple: true })).toBe(ORDERFLOW_MIGRATIONS.length);
  });

  it('forgets the refusals stored while every read was asked above the cap of Invezgo, and keeps the rest', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'of-')), 'orderflow.sqlite');
    const v1 = new Database(file);
    v1.exec(ORDERFLOW_MIGRATIONS[0]);
    v1.pragma('user_version = 1');
    const put = v1.prepare('INSERT INTO of_days (code, date, state, minimum, buy_vol, sell_vol) VALUES (?, ?, ?, NULL, 0, 0)');
    put.run('BBCA', D, 'refused');
    put.run('BBRI', D, 'refused');
    put.run('TLKM', D, 'none');
    put.run('ASII', D, 'ok');
    const stamp = v1.prepare('INSERT INTO of_stamps (key, value) VALUES (?, ?)');
    stamp.run('lastAttempt', '{}');
    stamp.run('floor', '20260722');
    v1.close();
    const db = openOrderflowDb(file);
    expect(db.pragma('user_version', { simple: true })).toBe(ORDERFLOW_MIGRATIONS.length);
    expect(storedCodes(db, D)).toEqual(new Set(['TLKM', 'ASII']));
    expect(getOfStamp(db, 'lastAttempt')).toBeNull();
    expect(getOfStamp(db, 'floor')).toBe(20260722);
    db.close();
    // Once only: a refusal stored after it stays.
    const again = openOrderflowDb(file);
    storeStockState(again, 'BBCA', D, 'refused');
    again.close();
    const third = openOrderflowDb(file);
    expect(stateOf(third, 'BBCA', D)).toBe('refused');
    third.close();
  });

  it('drops a poisoned floor contradicted by stored ok rows on migration, while keeping a valid older floor', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'of-')), 'orderflow.sqlite');
    const v2 = new Database(file);
    v2.exec(ORDERFLOW_MIGRATIONS[0]);
    v2.exec(ORDERFLOW_MIGRATIONS[1]);
    v2.pragma('user_version = 2');
    const put = v2.prepare('INSERT INTO of_days (code, date, state, minimum, buy_vol, sell_vol) VALUES (?, ?, ?, NULL, 0, 0)');
    put.run('BBCA', 20261119, 'ok');
    put.run('BBRI', 20261126, 'refused');
    v2.prepare('INSERT INTO of_stamps (key, value) VALUES (?, ?)').run('floor', '20261127');
    v2.close();
    const db = openOrderflowDb(file);
    expect(getOfStamp(db, 'floor')).toBeNull();
    expect(stateOf(db, 'BBRI', 20261126)).toBeNull();
    expect(hasOkOnOrBefore(db, 20261127)).toBe(true);
    expect(hasOkOnOrBefore(db, 20261119)).toBe(true);
    expect(hasOkOnOrBefore(db, 20261118)).toBe(false);
    db.close();
  });

  it('stores a stock-session whole, without its rows of all zeros', () => {
    expect(storeStockSession(of, session())).toBe(true);
    expect(storedDays(of, 'BBCA')).toEqual([{ date: D, state: 'ok', minimum: 88200, buyVol: 300, sellVol: 600, cut: false }]);
    expect(timeRows(of, 'BBCA', D, D)).toEqual([{ date: D, minute: 540, buyVol: 300, sellVol: 100 }, { date: D, minute: 550, buyVol: 0, sellVol: 500 }]);
    expect(priceRows(of, 'BBCA', D, D).map((r) => r.price)).toEqual([5650, 5675]);
    expect(tradeRows(of, 'BBCA', D, D)).toEqual([{ date: D, ...trade(500000) }, { date: D, ...trade(200000, -1, 35000) }]);
    expect(storedCount(of)).toEqual({ stockSessions: 1, stocks: 1, first: D, through: D });
  });

  it('stores nothing of a stock-session with a figure that is not a whole number', () => {
    expect(() => storeStockSession(of, session({ price: [{ price: 5650, buyVol: 1.5, sellVol: 0, buyFreq: 1, sellFreq: 0 }] }))).toThrow(/whole numbers/);
    expect(() => storeStockSession(of, session({ trades: [{ ...trade(1), volume: Number.NaN }] }))).toThrow(/whole numbers/);
    expect(stateOf(of, 'BBCA', D)).toBeNull();
    expect(of.prepare('SELECT count(*) FROM of_time').pluck().get()).toBe(0);
  });

  it('leaves a stock-session that is stored exactly as it is when it is stored again', () => {
    storeStockSession(of, session());
    expect(storeStockSession(of, session({ minimum: 1, trades: [], time: [], price: [] }))).toBe(false);
    expect(storedDays(of, 'BBCA')[0]).toMatchObject({ minimum: 88200, buyVol: 300 });
    expect(tradeRows(of, 'BBCA', D, D)).toHaveLength(2);
    storeStockState(of, 'BBCA', D, 'refused');
    expect(stateOf(of, 'BBCA', D)).toBe('ok');
  });

  it('stores a stock that did not trade, or that Invezgo refused, without rows', () => {
    storeStockState(of, 'TLKM', D, 'none');
    storeStockState(of, 'XXXX', D, 'refused');
    expect(storedDays(of, 'TLKM')).toEqual([{ date: D, state: 'none', minimum: null, buyVol: 0, sellVol: 0, cut: false }]);
    expect(stateOf(of, 'XXXX', D)).toBe('refused');
    expect([...storedCodes(of, D)].sort()).toEqual(['TLKM', 'XXXX']);
    expect(storedCount(of).stockSessions).toBe(0);            // only `ok` ones count as collected
  });

  it('lets a refused stock-session be read after all', () => {
    storeStockState(of, 'BBCA', D, 'refused');
    expect(storeStockSession(of, session())).toBe(true);
    expect(stateOf(of, 'BBCA', D)).toBe('ok');
  });

  it('keeps the cut flag and changes its stamp with every stock-session', () => {
    const before = storedStamp(of);
    storeStockSession(of, session({ cut: true }));
    expect(storedDays(of, 'BBCA')[0].cut).toBe(true);
    expect(storedStamp(of)).not.toBe(before);
  });

  it('keeps stamps', () => {
    expect(getOfStamp(of, 'floor')).toBeNull();
    setOfStamp(of, 'floor', 20260722);
    expect(getOfStamp<number>(of, 'floor')).toBe(20260722);
  });
});

describe('order flow from the Arthara stream', () => {
  const stream = (over: Partial<Parameters<typeof storeStreamSession>[1]> = {}): Parameters<typeof storeStreamSession>[1] => ({
    code: 'BBCA', date: D, state: 'snapshot',
    price: [{ price: 5650, buyVol: 100, sellVol: 900, buyFreq: 1, sellFreq: 9 }, { price: 5675, buyVol: 400, sellVol: 0, buyFreq: 2, sellFreq: 0 }],
    ...over,
  });
  const sourceOf = (): string => of.prepare('SELECT source FROM of_days WHERE code = ? AND date = ?').pluck().get('BBCA', D) as string;

  it('migration defaults existing rows to source invezgo', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'of-')), 'orderflow.sqlite');
    const old = new Database(file);
    for (let i = 0; i < ORDERFLOW_MIGRATIONS.length - 1; i++) old.exec(ORDERFLOW_MIGRATIONS[i]);
    old.pragma(`user_version = ${ORDERFLOW_MIGRATIONS.length - 1}`);
    old.prepare('INSERT INTO of_days (code, date, state, minimum, buy_vol, sell_vol) VALUES (?, ?, ?, ?, 5, 6)').run('BBCA', D, 'ok', 88200);
    old.close();
    const db = openOrderflowDb(file);
    expect(db.pragma('user_version', { simple: true })).toBe(ORDERFLOW_MIGRATIONS.length);
    expect(db.prepare('SELECT source FROM of_days WHERE code = ?').pluck().get('BBCA')).toBe('invezgo');
    db.close();
  });

  it('drops the averaged OFI of the minutes stored before it became a sum, and nothing else of them', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'of-')), 'orderflow.sqlite');
    const old = new Database(file);
    const before = ORDERFLOW_MIGRATIONS.findIndex(m => m.includes('SET ofi = NULL'));
    for (let i = 0; i < before; i++) old.exec(ORDERFLOW_MIGRATIONS[i]);
    old.pragma(`user_version = ${before}`);
    old.prepare("INSERT INTO book_minutes (code, minute, pressure, seconds, arthara, micro, ofi) VALUES ('BUAT', 202612150910, 20, 60, 1, 3.5, 12.5)").run();
    old.close();
    const db = openOrderflowDb(file);
    expect(db.prepare('SELECT pressure, seconds, micro, ofi FROM book_minutes').all()).toEqual([{ pressure: 20, seconds: 60, micro: 3.5, ofi: null }]);
    db.close();
  });

  it('stores a snapshot as arthara and counts it, with the trade rows left empty', () => {
    expect(storeStreamSession(of, stream())).toBe(true);
    expect(storedDays(of, 'BBCA')).toEqual([{ date: D, state: 'snapshot', minimum: null, buyVol: 500, sellVol: 900, cut: false }]);
    expect(sourceOf()).toBe('arthara');
    expect(priceRows(of, 'BBCA', D, D)).toHaveLength(2);
    expect(storedCount(of).stockSessions).toBe(1);
  });

  it('Invezgo ok replaces an Arthara snapshot', () => {
    storeStreamSession(of, stream());
    expect(storeStockSession(of, session())).toBe(true);
    expect(stateOf(of, 'BBCA', D)).toBe('ok');
    expect(sourceOf()).toBe('invezgo');
    expect(priceRows(of, 'BBCA', D, D).map((r) => r.price)).toEqual([5650, 5675]);
    expect(storedDays(of, 'BBCA')[0]).toMatchObject({ buyVol: 300, sellVol: 600 });
  });

  it('Invezgo ok replaces an Arthara partial', () => {
    storeStreamSession(of, stream({ state: 'partial', time: [{ minute: 540, buyVol: 1, sellVol: 2 }] }));
    expect(storeStockSession(of, session())).toBe(true);
    expect(stateOf(of, 'BBCA', D)).toBe('ok');
    expect(timeRows(of, 'BBCA', D, D)).toHaveLength(2);
  });

  it('snapshot never overwrites ok', () => {
    storeStockSession(of, session());
    expect(storeStreamSession(of, stream())).toBe(false);
    expect(storeStreamSession(of, stream({ state: 'partial' }))).toBe(false);
    expect(storeStreamSession(of, stream({ state: 'none', price: [] }))).toBe(false);
    expect(stateOf(of, 'BBCA', D)).toBe('ok');
    expect(sourceOf()).toBe('invezgo');
    expect(storedDays(of, 'BBCA')[0]).toMatchObject({ buyVol: 300, sellVol: 600 });
  });

  it('snapshot keeps partial live time and trade rows', () => {
    expect(storeStreamSession(of, stream({ state: 'partial', price: [{ price: 5650, buyVol: 1, sellVol: 1, buyFreq: 1, sellFreq: 1 }],
      time: [{ minute: 540, buyVol: 10, sellVol: 20 }], trades: [trade(700000)] }))).toBe(true);
    expect(stateOf(of, 'BBCA', D)).toBe('partial');
    expect(storeStreamSession(of, stream())).toBe(true);
    expect(stateOf(of, 'BBCA', D)).toBe('snapshot');
    expect(storedDays(of, 'BBCA')[0]).toMatchObject({ buyVol: 500, sellVol: 900 });
    expect(priceRows(of, 'BBCA', D, D).map((r) => r.price)).toEqual([5650, 5675]);
    expect(timeRows(of, 'BBCA', D, D)).toEqual([{ date: D, minute: 540, buyVol: 10, sellVol: 20 }]);
    expect(tradeRows(of, 'BBCA', D, D)).toEqual([{ date: D, ...trade(700000) }]);
  });

  it('partial never downgrades snapshot: it replaces only the intervals and big trades it gives', () => {
    storeStreamSession(of, stream());
    storeStockState(of, 'BBCA', D, 'refused');   // Invezgo was asked and could not serve
    const trade = { second: 34_200, price: 5650, volume: 1_000_000, side: 1 as const, buyer: '', seller: '', buyerForeign: false, sellerForeign: false, buyOrder: 0, sellOrder: 0 };
    expect(storeStreamSession(of, stream({ state: 'partial', price: [], time: [{ minute: 540, buyVol: 1, sellVol: 1 }], trades: [trade] }))).toBe(true);
    expect(stateOf(of, 'BBCA', D)).toBe('snapshot');
    expect(timeRows(of, 'BBCA', D, D)).toEqual([{ date: D, minute: 540, buyVol: 1, sellVol: 1 }]);
    expect(tradeRows(of, 'BBCA', D, D)).toHaveLength(1);
    expect(priceRows(of, 'BBCA', D, D)).toHaveLength(2);
    expect(storedDays(of, 'BBCA')[0]).toMatchObject({ state: 'snapshot', buyVol: 500, sellVol: 900 });
    expect(of.prepare('SELECT source, invezgo_tried FROM of_days WHERE code = ?').get('BBCA')).toEqual({ source: 'arthara', invezgo_tried: 1 });
    // A partial without trades leaves the stored big trades.
    expect(storeStreamSession(of, stream({ state: 'partial', price: [], time: [] }))).toBe(true);
    expect(timeRows(of, 'BBCA', D, D)).toEqual([]);
    expect(tradeRows(of, 'BBCA', D, D)).toHaveLength(1);
  });

  it('a partial replaces an earlier partial', () => {
    storeStreamSession(of, stream({ state: 'partial' }));
    expect(storeStreamSession(of, stream({ state: 'partial', price: [{ price: 5700, buyVol: 7, sellVol: 3, buyFreq: 1, sellFreq: 1 }] }))).toBe(true);
    expect(priceRows(of, 'BBCA', D, D).map((r) => r.price)).toEqual([5700]);
  });

  it('a none from the stream is written only where nothing better is stored', () => {
    expect(storeStreamSession(of, stream({ code: 'TLKM', state: 'none', price: [] }))).toBe(true);
    expect(stateOf(of, 'TLKM', D)).toBe('none');
    expect(of.prepare('SELECT source FROM of_days WHERE code = ?').pluck().get('TLKM')).toBe('arthara');
    storeStockState(of, 'XXXX', D, 'refused');
    expect(storeStreamSession(of, stream({ code: 'XXXX', state: 'none', price: [] }))).toBe(true);
    expect(stateOf(of, 'XXXX', D)).toBe('none');
    for (const state of ['snapshot', 'partial'] as const) {
      storeStreamSession(of, stream({ code: state, state }));
      expect(storeStreamSession(of, stream({ code: state, state: 'none', price: [] }))).toBe(false);
      expect(stateOf(of, state, D)).toBe(state);
    }
  });

  it('writes a day whole: a bad figure stores nothing', () => {
    expect(() => storeStreamSession(of, stream({ price: [{ price: 5650, buyVol: 1.5, sellVol: 0, buyFreq: 1, sellFreq: 0 }] }))).toThrow(/whole numbers/);
    expect(stateOf(of, 'BBCA', D)).toBeNull();
  });

  it('a refusal or a quiet day from Invezgo does not downgrade a snapshot or a partial', () => {
    storeStreamSession(of, stream());
    storeStreamSession(of, stream({ code: 'BBRI', state: 'partial' }));
    storeStockState(of, 'BBCA', D, 'refused');
    storeStockState(of, 'BBRI', D, 'none');
    expect(stateOf(of, 'BBCA', D)).toBe('snapshot');
    expect(stateOf(of, 'BBRI', D)).toBe('partial');
  });

  it('a snapshot day Invezgo could not serve is settled for Invezgo, keeps its rows, and ok still replaces it', () => {
    storeStreamSession(of, stream());
    storeStreamSession(of, stream({ code: 'BBRI', state: 'partial' }));
    storeStockState(of, 'BBCA', D, 'refused');
    storeStockState(of, 'BBRI', D, 'none');
    expect(stateOf(of, 'BBCA', D)).toBe('snapshot');
    expect(priceRows(of, 'BBCA', D, D)).toHaveLength(2);
    expect([...storedCodes(of, D, { upgradable: true })].sort()).toEqual(['BBCA', 'BBRI']);
    storeStreamSession(of, stream({ price: [{ price: 5700, buyVol: 1, sellVol: 1, buyFreq: 1, sellFreq: 1 }] }));   // a later snapshot stays settled
    expect([...storedCodes(of, D, { upgradable: true })]).toContain('BBCA');
    expect(storeStockSession(of, session())).toBe(true);
    expect(stateOf(of, 'BBCA', D)).toBe('ok');
  });

  it('storedCodes leaves out snapshot and partial days when asked for the upgradable ones', () => {
    storeStreamSession(of, stream());
    storeStreamSession(of, stream({ code: 'BBRI', state: 'partial' }));
    storeStockSession(of, session({ code: 'ASII' }));
    storeStockState(of, 'TLKM', D, 'none');
    expect([...storedCodes(of, D)].sort()).toEqual(['ASII', 'BBCA', 'BBRI', 'TLKM']);
    expect([...storedCodes(of, D, { upgradable: true })].sort()).toEqual(['ASII', 'TLKM']);
  });

  it('repairs book_minutes when user_version is already current but micro/ofi columns are missing', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'of-')), 'orderflow.sqlite');
    const stale = new Database(file);
    for (let i = 0; i < 6; i++) stale.exec(ORDERFLOW_MIGRATIONS[i]);
    stale.pragma(`user_version = ${ORDERFLOW_MIGRATIONS.length}`);
    stale.close();
    const db = openOrderflowDb(file);
    const cols = new Set((db.pragma('table_info(book_minutes)') as { name: string }[]).map(c => c.name));
    expect(cols.has('micro')).toBe(true);
    expect(cols.has('ofi')).toBe(true);
    db.close();
  });
});
