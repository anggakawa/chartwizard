import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { backupTo } from '../../../src/main/db/backup';
import { openOrderflowDb, storedCount, storeStockSession, storeStockState, storeStreamSession, type StockSession } from '../../../src/main/db/orderflow';
import { openDb, type Db } from '../../../src/main/db/open';
import type { Log } from '../../../src/main/log';
import { barIndexAt, chartOrderflow } from '../../../src/main/orderflow/chart';
import { openOrderflowSafely } from '../../../src/main/orderflow/open';
import { writeOrderflowSettings } from '../../../src/main/orderflow/settings';
import type { LargeTrade } from '../../../src/shared/orderflow';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';
import { fakeSafe } from '../../helpers/fake-safe';
import { applyAddonSwitch } from '../../../src/main/arthara-addon/switch';
import { deleteSetting } from '../../../src/main/db/settings';
import { KEYS } from '../../../src/main/settings-keys';

/** Mon 9 to Fri 13 November, then Mon 16 and Tue 17. */
const DAYS = [20261109, 20261110, 20261111, 20261112, 20261113, 20261116, 20261117];
const bar = (t: number, c = 1000): Bar => ({ t, o: c, h: c, l: c, c, v: 1e7 });
const trade = (second: number, price: number, volume: number, side: 1 | -1 | 0): LargeTrade =>
  ({ second, price, volume, side, buyer: 'CC', seller: 'ZP', buyerForeign: true, sellerForeign: false, buyOrder: 1, sellOrder: 2 });
/** A session that bought 600 and sold 200 shares at 1,000 across three intervals, with three large trades. */
const session = (date: number, over: Partial<StockSession> = {}): StockSession => ({
  code: 'BBCA', date, minimum: 200000, cut: false,
  time: [{ minute: 8 * 60 + 55, buyVol: 100, sellVol: 0 }, { minute: 9 * 60 + 5, buyVol: 200, sellVol: 200 }, { minute: 10 * 60 + 30, buyVol: 300, sellVol: 0 }],
  price: [{ price: 1000, buyVol: 600, sellVol: 200, buyFreq: 3, sellFreq: 1 }],
  trades: [trade(9 * 3600 + 300, 1000, 500000, 1), trade(10 * 3600 + 1800, 1005, 300000, -1), trade(9 * 3600, 1000, 900000, 0)],
  ...over,
});

let db: Db;
let of: Db;
beforeEach(() => {
  db = openDb(':memory:');
  seedTickers(db, { BBCA: DAYS.map((t) => bar(t)) });
  writeOrderflowSettings(db, { mode: 'daily' });
  of = openOrderflowDb(':memory:');
});
const daily = DAYS.map((t) => bar(t));
const ok = (c: ReturnType<typeof chartOrderflow>) => {
  if (c.state !== 'ok') throw new Error(`expected ok, got ${c.state}`);
  return c;
};

describe('barIndexAt', () => {
  it('is the bar whose start is the latest at or before the time; before the first bar, the first', () => {
    const starts = [540, 600, 660];
    expect([535, 540, 599, 600, 700].map((m) => barIndexAt(starts, m))).toEqual([0, 0, 0, 1, 2]);
  });
});

describe('chartOrderflow: why there is none', () => {
  it('says not an IDX stock, off, or nothing stored', () => {
    expect(chartOrderflow(db, of, 'AAPL.US', 'D', daily, false)).toEqual({ state: 'notIdx', fetching: false });
    expect(chartOrderflow(db, of, 'JKSE.INDX', 'D', daily, false)).toEqual({ state: 'notIdx', fetching: false });
    expect(chartOrderflow(db, null, 'BBCA', 'D', daily, false)).toEqual({ state: 'off', fetching: false });
    expect(chartOrderflow(db, of, 'BBCA', 'D', daily, false, true)).toEqual({ state: 'none', fetching: true });
    storeStockState(of, 'BBCA', DAYS[0], 'none');
    expect(chartOrderflow(db, of, 'BBCA', 'D', daily, false).state).toBe('none');    // a day without trading is not order flow
    writeOrderflowSettings(db, { mode: 'off' });
    storeStockSession(of, session(DAYS[6]));
    expect(chartOrderflow(db, of, 'BBCA', 'D', daily, false).state).toBe('off');
  });
});

describe('chartOrderflow: the bars', () => {
  it('gives a daily bar its session, a zero for a session without trading, and nothing for one refused or not stored', () => {
    storeStockSession(of, session(DAYS[6]));
    storeStockState(of, 'BBCA', DAYS[5], 'none');
    storeStockState(of, 'BBCA', DAYS[4], 'refused');
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false)).bars).toEqual([{ t: DAYS[5], buy: 0, sell: 0 }, { t: DAYS[6], buy: 600, sell: 200 }]);
  });

  it('draws a week only when every session of it is stored', () => {
    for (const d of DAYS.slice(0, 5)) storeStockSession(of, session(d));
    storeStockSession(of, session(DAYS[5]));               // Monday of the second week; its Tuesday is missing
    const weekly = [bar(DAYS[0]), bar(DAYS[5])];
    expect(ok(chartOrderflow(db, of, 'BBCA', 'W', weekly, false)).bars).toEqual([{ t: DAYS[0], buy: 3000, sell: 1000 }]);
  });

  it('adds the 5-minute intervals into the intraday bar they fall in, the pre-opening into the first', () => {
    storeStockSession(of, session(DAYS[6]));
    const key = (hhmm: number): number => DAYS[6] * 10000 + hhmm;
    const hourly = [bar(key(900)), bar(key(1000)), bar(key(1100))];
    expect(ok(chartOrderflow(db, of, 'BBCA', '1h', hourly, false)).bars).toEqual([
      { t: key(900), buy: 300, sell: 200 }, { t: key(1000), buy: 300, sell: 0 }, { t: key(1100), buy: 0, sell: 0 },
    ]);
  });

  it('leaves every intraday bar of a session that is not stored out', () => {
    storeStockSession(of, session(DAYS[6]));
    const bars = [bar(DAYS[5] * 10000 + 900), bar(DAYS[6] * 10000 + 900)];
    expect(ok(chartOrderflow(db, of, 'BBCA', '1h', bars, false)).bars.map((b) => b.t)).toEqual([DAYS[6] * 10000 + 900]);
  });
});

describe('chartOrderflow: days from the Arthara stream', () => {
  const stream = (date: number, state: 'snapshot' | 'partial', over: Partial<Parameters<typeof storeStreamSession>[1]> = {}): void => {
    storeStreamSession(of, {
      code: 'BBCA', date, state, price: [{ price: 1000, buyVol: 70, sellVol: 30, buyFreq: 1, sellFreq: 1 }],
      time: [{ minute: 9 * 60 + 5, buyVol: 40, sellVol: 10 }], ...over,
    });
  };

  it('chart draws snapshot days for daily delta', () => {
    storeStockSession(of, session(DAYS[5]));
    stream(DAYS[6], 'snapshot');
    const c = ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false));
    expect(c.bars).toEqual([{ t: DAYS[5], buy: 600, sell: 200 }, { t: DAYS[6], buy: 70, sell: 30 }]);
    expect(c.levels.map((l) => l.date)).toEqual([DAYS[5], DAYS[6]]);
  });

  it('with the default settings (order flow off), the add-on switch turns it on and its days draw', () => {
    deleteSetting(db, KEYS.orderflowMode);
    stream(DAYS[6], 'snapshot');
    expect(chartOrderflow(db, of, 'BBCA', 'D', daily, false).state).toBe('off');
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false)).bars).toEqual([{ t: DAYS[6], buy: 70, sell: 30 }]);
  });

  it('draws a stock that only has partial days, and a week made of one', () => {
    stream(DAYS[6], 'partial');
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false)).bars).toEqual([{ t: DAYS[6], buy: 70, sell: 30 }]);
  });

  it('marks an intraday bar partial where its session is not ok, and only there', () => {
    storeStockSession(of, session(DAYS[5]));
    stream(DAYS[6], 'partial');
    const key = (d: number, hhmm: number): number => d * 10000 + hhmm;
    const bars = [bar(key(DAYS[5], 900)), bar(key(DAYS[6], 900))];
    const c = ok(chartOrderflow(db, of, 'BBCA', '1h', bars, false));
    expect(c.bars).toEqual([{ t: key(DAYS[5], 900), buy: 600, sell: 200 }, { t: key(DAYS[6], 900), buy: 40, sell: 10, partial: true }]);
  });

  it('an intraday snapshot day with no time rows draws no delta bars', () => {
    storeStockSession(of, session(DAYS[5]));
    stream(DAYS[6], 'snapshot', { time: undefined });
    const key = (d: number, hhmm: number): number => d * 10000 + hhmm;
    const bars = [bar(key(DAYS[5], 900)), bar(key(DAYS[6], 900)), bar(key(DAYS[6], 1000))];
    expect(ok(chartOrderflow(db, of, 'BBCA', '1h', bars, false)).bars.map((b) => b.t)).toEqual([key(DAYS[5], 900)]);
    // its daily bar still draws, from the totals
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false)).bars.map((b) => b.t)).toEqual([DAYS[5], DAYS[6]]);
  });

  it('marks an intraday snapshot day partial too, and no daily bar', () => {
    stream(DAYS[6], 'snapshot');
    const intraday = ok(chartOrderflow(db, of, 'BBCA', '1h', [bar(DAYS[6] * 10000 + 900)], false));
    expect(intraday.bars[0].partial).toBe(true);
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false)).bars[0]).not.toHaveProperty('partial');
  });
});

describe('chartOrderflow: today live from the add-on stream', () => {
  const T = DAYS[6];
  const live = {
    price: [{ price: 1000, buyVol: 900, sellVol: 100, buyFreq: 0, sellFreq: 0 }],
    time: [{ minute: 9 * 60 + 5, buyVol: 80, sellVol: 20 }],
    trades: [trade(9 * 3600 + 400, 1000, 500000, 1)],
  };
  const key = (d: number, hhmm: number): number => d * 10000 + hhmm;

  it('shows today as a partial day that wins over a stored partial, and draws its levels and large trades', () => {
    storeStreamSession(of, { code: 'BBCA', date: T, state: 'partial', price: [{ price: 1000, buyVol: 70, sellVol: 30, buyFreq: 1, sellFreq: 1 }], time: [{ minute: 545, buyVol: 40, sellVol: 10 }] });
    const c = ok(chartOrderflow(db, of, 'BBCA', '1h', [bar(key(T, 900))], false, false, { date: T, ...live }));
    expect(c.bars).toEqual([{ t: key(T, 900), buy: 80, sell: 20, partial: true }]);
    expect(c.levels.find((l) => l.date === T)?.all).toEqual([[1000, 900, 100]]);
    expect(c.trades).toHaveLength(1);
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false, false, { date: T, ...live })).bars).toEqual([{ t: T, buy: 900, sell: 100 }]);
  });

  it('says when a drawn day is Arthara’s (stored from the stream, or today live), for the credit', () => {
    storeStockSession(of, session(DAYS[4]));
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false)).arthara).toBe(false);
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false, false, { date: T, ...live })).arthara).toBe(true);
    storeStreamSession(of, { code: 'BBCA', date: DAYS[5], state: 'snapshot', price: [{ price: 1000, buyVol: 70, sellVol: 30, buyFreq: 0, sellFreq: 0 }] });
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false)).arthara).toBe(true);
    // A stream day drawn only in the levels (the bars end before it) counts too.
    const c = chartOrderflow(db, of, 'BBCA', 'D', DAYS.slice(0, 5).map((t) => bar(t)), false);
    expect(ok(c).bars.map((b) => b.t)).not.toContain(DAYS[5]);
    expect(ok(c).levels.map((l) => l.date)).toContain(DAYS[5]);
    expect(ok(c).arthara).toBe(true);
  });

  it('draws a stock with nothing stored but today live', () => {
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false, false, { date: T, ...live })).bars).toEqual([{ t: T, buy: 900, sell: 100 }]);
  });

  it('never replaces an ok day', () => {
    storeStockSession(of, session(T));
    const c = ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false, false, { date: T, ...live }));
    expect(c.bars).toEqual([{ t: T, buy: 600, sell: 200 }]);
  });
});

describe('chartOrderflow: levels and large trades', () => {
  it('gives the newest stored sessions’ volume per price, from every trade and from the large ones with a side', () => {
    storeStockSession(of, session(DAYS[5]));
    storeStockSession(of, session(DAYS[6]));
    const c = ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false));
    expect(c.levels.map((l) => l.date)).toEqual([DAYS[5], DAYS[6]]);
    expect(c.levels[1]).toEqual({ date: DAYS[6], factor: 1, all: [[1000, 600, 200]], large: [[1000, 500000, 0], [1005, 0, 300000]] });
  });

  it('counts the large trades of a session on a daily chart, and marks none', () => {
    storeStockSession(of, session(DAYS[6]));
    const c = ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false));
    expect(c.trades).toEqual([]);
    expect(c.daily).toEqual([{ t: DAYS[6], count: 2, netLots: 2000 }]);   // 5,000 lots bought less 3,000 sold
    expect(c.minLots).toBe(2000);
    expect(c.cut).toBe(false);
  });

  it('marks them on the intraday bar they fall in, without the trades of unknown side', () => {
    storeStockSession(of, session(DAYS[6], { cut: true }));
    const key = (hhmm: number): number => DAYS[6] * 10000 + hhmm;
    const c = ok(chartOrderflow(db, of, 'BBCA', '1h', [bar(key(900)), bar(key(1000))], false));
    expect(c.trades).toEqual([
      { t: key(900), date: DAYS[6], second: 32700, price: 1000, lots: 5000, side: 1, buyer: 'CC', seller: 'ZP', buyerForeign: true, sellerForeign: false },
      { t: key(1000), date: DAYS[6], second: 37800, price: 1005, lots: 3000, side: -1, buyer: 'CC', seller: 'ZP', buyerForeign: true, sellerForeign: false },
    ]);
    expect(c.daily).toEqual([]);
    expect(c.cut).toBe(true);
  });

  it('scales a trade’s price by its session’s adjustment on an adjusted chart, and gives each level session its factor', () => {
    db.prepare('UPDATE bars_daily SET adj_close = close / 2 WHERE code = ? AND date <= ?').run('BBCA', DAYS[5]);
    storeStockSession(of, session(DAYS[5]));
    storeStockSession(of, session(DAYS[6]));
    const bars = [bar(DAYS[5] * 10000 + 900), bar(DAYS[6] * 10000 + 900)];
    const c = ok(chartOrderflow(db, of, 'BBCA', '1h', bars, true));
    expect(c.trades.map((t) => t.price)).toEqual([500, 502.5, 1000, 1005]);
    expect(c.levels.map((l) => l.factor)).toEqual([0.5, 1]);
    expect(ok(chartOrderflow(db, of, 'BBCA', '1h', bars, false)).trades.map((t) => t.price)).toEqual([1000, 1005, 1000, 1005]);
  });

  it('says a thin stock is one', () => {
    storeStockSession(of, session(DAYS[6]));
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false)).thin).toBe(false);   // Rp 10 billion a day
    db.prepare('UPDATE bars_daily SET volume = 1000 WHERE code = ?').run('BBCA');
    expect(ok(chartOrderflow(db, of, 'BBCA', 'D', daily, false)).thin).toBe(true);
  });
});

describe('opening orderflow.sqlite', () => {
  const silent: Log = { info() {}, warn() {}, error() {} };
  const NOW = new Date('2026-11-20T02:30:15Z');

  it('creates a missing file and opens a healthy one as it is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idxc-of-'));
    try {
      const file = join(dir, 'orderflow.sqlite');
      const first = openOrderflowSafely(file, join(dir, 'backups'), silent, NOW);
      expect(first.recovery).toBeNull();
      storeStockSession(first.of, session(DAYS[6]));
      first.of.close();
      const second = openOrderflowSafely(file, join(dir, 'backups'), silent, NOW);
      expect(second.recovery).toBeNull();
      expect(storedCount(second.of).stockSessions).toBe(1);
      second.of.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('moves a file that cannot be read aside, never deleting it, and puts the newest backup in its place', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'idxc-of-'));
    try {
      const file = join(dir, 'orderflow.sqlite'), backups = join(dir, 'backups');
      const good = openOrderflowDb(join(dir, 'source.sqlite'));
      storeStockSession(good, session(DAYS[6]));
      await backupTo(good, join(backups, 'orderflow-20261119.sqlite'));
      good.close();
      writeFileSync(file, 'this is not a database, but it may hold what is left of one');
      const opened = openOrderflowSafely(file, backups, silent, NOW);
      expect(opened.recovery).toEqual({ movedTo: join(dir, 'orderflow.damaged-20261120T023015.sqlite'), restoredFrom: join(backups, 'orderflow-20261119.sqlite') });
      expect(storedCount(opened.of).stockSessions).toBe(1);
      opened.of.close();
      expect(readdirSync(dir)).toContain('orderflow.damaged-20261120T023015.sqlite');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('starts empty when there is no backup, still keeping the damaged file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idxc-of-'));
    try {
      const file = join(dir, 'orderflow.sqlite');
      writeFileSync(file, 'garbage');
      const opened = openOrderflowSafely(file, join(dir, 'backups'), silent, NOW);
      expect(opened.recovery).toMatchObject({ restoredFrom: null });
      expect(storedCount(opened.of).stockSessions).toBe(0);
      opened.of.close();
      expect(readdirSync(dir).filter((n) => n.includes('damaged'))).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
