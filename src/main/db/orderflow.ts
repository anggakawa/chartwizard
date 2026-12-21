// orderflow.sqlite: the order flow Invezgo sent, a stock-session at a time (spec §4.4). A file of its own beside market.sqlite, and
// part of the daily backup: Invezgo drops a session after three to four months, so what is here cannot be downloaded again.
// Only main opens it.
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BookMinute } from '../../shared/book-pressure';
import type { LargeTrade, OfPrice, OfState, OfTime } from '../../shared/orderflow';
import type { Db } from './open';

/** Schema migrations, applied in order. `PRAGMA user_version` holds how many have run. Never edit an applied entry; append a new one. */
export const ORDERFLOW_MIGRATIONS: readonly string[] = [
  `
CREATE TABLE of_days (                 -- a stock-session stored whole
  code TEXT, date INTEGER,             -- yyyymmdd
  state TEXT NOT NULL,                 -- 'ok'; 'none': the stock did not trade; 'refused': Invezgo refused it
  minimum INTEGER,                     -- the large-trade size used, in shares; null unless state is 'ok'
  buy_vol INTEGER, sell_vol INTEGER,   -- the session's totals at the offer and at the bid, in shares
  cut INTEGER NOT NULL DEFAULT 0,      -- 1 when the large trades were cut at 1,000
  off_board INTEGER NOT NULL DEFAULT 0,  -- shares of negotiated-board trades taken out of the two tables
  PRIMARY KEY (code, date)
) WITHOUT ROWID;
CREATE INDEX of_days_date ON of_days (date);
CREATE TABLE of_time (                 -- delta per 5 minutes
  code TEXT, date INTEGER, minute INTEGER,   -- minutes after WIB midnight of the interval's start
  buy_vol INTEGER, sell_vol INTEGER,         -- shares
  PRIMARY KEY (code, date, minute)
) WITHOUT ROWID;
CREATE TABLE of_price (                -- volume per price
  code TEXT, date INTEGER, price INTEGER,
  buy_vol INTEGER, sell_vol INTEGER, buy_freq INTEGER, sell_freq INTEGER,
  PRIMARY KEY (code, date, price)
) WITHOUT ROWID;
CREATE TABLE of_trades (               -- the largest trades of a stock-session
  code TEXT, date INTEGER, seq INTEGER,      -- seq: the trade's place in the answer, 0 the largest
  second INTEGER,                            -- seconds after WIB midnight
  price INTEGER, volume INTEGER,             -- shares
  side INTEGER,                              -- 1 bought at the offer, -1 sold at the bid, 0 unknown
  buyer TEXT, seller TEXT, buyer_foreign INTEGER, seller_foreign INTEGER,
  buy_order INTEGER, sell_order INTEGER,     -- the order numbers, kept for regrouping fills into orders
  board TEXT NOT NULL DEFAULT 'RG',          -- 'RG' the regular board; 'NG' a negotiated trade, kept but drawn nowhere yet
  PRIMARY KEY (code, date, seq)
) WITHOUT ROWID;
CREATE TABLE of_stamps (key TEXT PRIMARY KEY, value TEXT);
`,
  // Until this version every stock-session was asked with `limit=1000`, which Invezgo rejects since 2026-11-21 (its cap is 500),
  // and the rejection was stored as 'refused' as if Invezgo lacked the stock. No row says why it was refused, and no
  // stock-session could be stored 'ok' meanwhile, so every 'refused' row is forgotten and its session is asked for again; one
  // Invezgo truly lacks is stored as refused again by the run that asks. ('cut' now means cut at OF_MAX_TRADES, 500.)
  `
DELETE FROM of_days WHERE state = 'refused';
DELETE FROM of_stamps WHERE key = 'lastAttempt';
`,
  // Until this version a 503 ("data is not available") during a history run could mark a recent date as the retention floor
  // even when ok stock-sessions were already stored on or before it, and could store other stocks on that date as 'refused'.
  // Drop any floor contradicted by stored ok rows, and forget prior 'refused' rows so transient 503s are retried.
  `
DELETE FROM of_stamps WHERE key = 'floor' AND EXISTS (
  SELECT 1 FROM of_days WHERE state = 'ok' AND date <= CAST(of_stamps.value AS INTEGER)
);
DELETE FROM of_days WHERE state = 'refused';
`,
  // Where a stock-session came from: 'invezgo' for every row stored so far, 'arthara' for the ones the add-on's stream writes.
  `
ALTER TABLE of_days ADD COLUMN source TEXT NOT NULL DEFAULT 'invezgo';
`,
  // 1 on a snapshot or partial day that Invezgo was asked for and could not serve (empty, refused, or no trading), so a run does
  // not ask for it again. The day keeps its state and rows; a later Invezgo `ok` still replaces it.
  `
ALTER TABLE of_days ADD COLUMN invezgo_tried INTEGER NOT NULL DEFAULT 0;
`,
  // The order book's pressure, a minute at a time (src/main/book/book-watch.ts). Books have no history anywhere else.
  `
CREATE TABLE book_minutes (
  code TEXT, minute INTEGER,           -- yyyymmddHHMM, WIB
  pressure REAL NOT NULL,              -- the minute's average, -100 sellers to 100 buyers
  seconds REAL NOT NULL,               -- how much of the minute a book was seen
  arthara INTEGER NOT NULL,            -- 1 when some of it came from the Arthara add-on's stream
  PRIMARY KEY (code, minute)
) WITHOUT ROWID;
`,
  // The book's microstructure per minute: its average microprice premium (basis points over the mid) and its average passive
  // order-flow imbalance (lots). Both stay NULL for minutes seen before the app computed them and for minutes with no sample.
  `
ALTER TABLE book_minutes ADD COLUMN micro REAL;
ALTER TABLE book_minutes ADD COLUMN ofi REAL;
`,
  // `ofi` is now the minute's sum of net lots, as a flow is; the averages stored before cannot be turned into one, so they go.
  `
UPDATE book_minutes SET ofi = NULL;
`,
];

/** Opens (creating) `orderflow.sqlite` in WAL mode and applies ORDERFLOW_MIGRATIONS by `user_version`. */
export function openOrderflowDb(file: string): Db {
  const inMemory = file === ':memory:';
  if (!inMemory) mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  try {
    if (!inMemory) {
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
      db.pragma('cache_size = -32000');
      db.pragma('temp_store = MEMORY');
    }
    const version = (): number => db.pragma('user_version', { simple: true }) as number;
    while (version() < ORDERFLOW_MIGRATIONS.length) {
      db.transaction(() => {
        const applied = version();
        if (applied >= ORDERFLOW_MIGRATIONS.length) return;
        db.exec(ORDERFLOW_MIGRATIONS[applied]);
        db.pragma(`user_version = ${applied + 1}`);
      }).immediate();
    }
    // Guard against a database whose `user_version` was bumped on a branch before `micro`/`ofi` were added.
    const cols = new Set((db.pragma('table_info(book_minutes)') as { name: string }[]).map(c => c.name));
    if (!cols.has('micro')) db.exec('ALTER TABLE book_minutes ADD COLUMN micro REAL');
    if (!cols.has('ofi')) db.exec('ALTER TABLE book_minutes ADD COLUMN ofi REAL');
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

/** What the three reads of a stock-session gave. `minimum`: the large-trade size they were read with, in shares. */
export type StockSession = {
  code: string; date: number; minimum: number; time: readonly OfTime[]; price: readonly OfPrice[]; trades: readonly LargeTrade[]; cut: boolean;
  /** The session's negotiated-board trades, which `time` and `price` no longer hold, and how many shares of them were taken out. */
  offBoard?: readonly LargeTrade[]; removed?: number;
};

const wholes = (xs: readonly number[]): boolean => xs.every((x) => Number.isSafeInteger(x) && x >= 0);

/**
 * Stores a stock-session whole, in one transaction: its intervals, its prices, its largest trades and its `of_days` row, whose
 * totals are the price table's. Rows of all zeros are left out. A stock-session already stored as `ok` is left exactly as it is
 * (false is returned): what was read first stays. Throws, storing nothing, on a figure that is not a whole number.
 */
export function storeStockSession(of: Db, s: StockSession): boolean {
  for (const r of s.time) if (!wholes([r.minute, r.buyVol, r.sellVol])) throw new Error(`Order flow of ${s.code} ${s.date} has an interval that is not whole numbers`);
  for (const r of s.price) if (!wholes([r.price, r.buyVol, r.sellVol, r.buyFreq, r.sellFreq])) throw new Error(`Order flow of ${s.code} ${s.date} has a price row that is not whole numbers`);
  for (const r of [...s.trades, ...(s.offBoard ?? [])]) if (!wholes([r.second, r.price, r.volume, r.buyOrder, r.sellOrder])) throw new Error(`Order flow of ${s.code} ${s.date} has a trade that is not whole numbers`);
  if (!wholes([s.minimum])) throw new Error(`Order flow of ${s.code} ${s.date} has no large-trade size`);
  return of.transaction((): boolean => {
    if (stateOf(of, s.code, s.date) === 'ok') return false;
    for (const table of ['of_time', 'of_price', 'of_trades']) of.prepare(`DELETE FROM ${table} WHERE code = ? AND date = ?`).run(s.code, s.date);
    const time = of.prepare('INSERT INTO of_time (code, date, minute, buy_vol, sell_vol) VALUES (?, ?, ?, ?, ?)');
    for (const r of s.time) if (r.buyVol > 0 || r.sellVol > 0) time.run(s.code, s.date, r.minute, r.buyVol, r.sellVol);
    const price = of.prepare('INSERT INTO of_price (code, date, price, buy_vol, sell_vol, buy_freq, sell_freq) VALUES (?, ?, ?, ?, ?, ?, ?)');
    let buy = 0, sell = 0;
    for (const r of s.price) {
      if (r.buyVol === 0 && r.sellVol === 0) continue;
      price.run(s.code, s.date, r.price, r.buyVol, r.sellVol, r.buyFreq, r.sellFreq);
      buy += r.buyVol;
      sell += r.sellVol;
    }
    const trade = of.prepare(
      `INSERT INTO of_trades (code, date, seq, second, price, volume, side, buyer, seller, buyer_foreign, seller_foreign, buy_order, sell_order, board)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const put = (r: LargeTrade, seq: number, board: string): unknown => trade.run(
      s.code, s.date, seq, r.second, r.price, r.volume, r.side, r.buyer, r.seller, r.buyerForeign ? 1 : 0, r.sellerForeign ? 1 : 0, r.buyOrder, r.sellOrder, board,
    );
    s.trades.forEach((r, seq) => put(r, seq, 'RG'));
    (s.offBoard ?? []).forEach((r, i) => put(r, s.trades.length + i, 'NG'));
    of.prepare("INSERT OR REPLACE INTO of_days (code, date, state, minimum, buy_vol, sell_vol, cut, off_board, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'invezgo')")
      .run(s.code, s.date, 'ok', s.minimum, buy, sell, s.cut ? 1 : 0, s.removed ?? 0);
    return true;
  }).immediate();
}

/**
 * What the Arthara stream gave of a stock-session: its price table (always replaced) and, when given, its intervals and large
 * trades (a table not given keeps its rows). `none`: the stock did not trade.
 */
export type StreamSession = {
  code: string; date: number; state: 'snapshot' | 'partial' | 'none';
  price: readonly OfPrice[]; time?: readonly OfTime[]; trades?: readonly LargeTrade[];
};

/**
 * Stores what the stream gave, in one transaction, with `source = 'arthara'`; true when it wrote, false when it refused. `ok` is
 * never touched. `snapshot` replaces the price table and the totals, keeping a partial's interval and trade rows. A `partial` on a
 * `snapshot` replaces only the intervals and big trades it gives: the snapshot's prices, totals, state and source stand (live rows
 * after the snapshot are kept). A `none` is written only where nothing, or only a refusal, is stored. Invezgo's `storeStockSession`
 * overwrites any of these. Throws, storing nothing, on a figure that is not a whole number.
 */
export function storeStreamSession(of: Db, s: StreamSession): boolean {
  const time = s.time ?? [], trades = s.trades ?? [];
  for (const r of time) if (!wholes([r.minute, r.buyVol, r.sellVol])) throw new Error(`Order flow of ${s.code} ${s.date} has an interval that is not whole numbers`);
  for (const r of s.price) if (!wholes([r.price, r.buyVol, r.sellVol, r.buyFreq, r.sellFreq])) throw new Error(`Order flow of ${s.code} ${s.date} has a price row that is not whole numbers`);
  for (const r of trades) if (!wholes([r.second, r.price, r.volume, r.buyOrder, r.sellOrder])) throw new Error(`Order flow of ${s.code} ${s.date} has a trade that is not whole numbers`);
  return of.transaction((): boolean => {
    const have = stateOf(of, s.code, s.date);
    if (have === 'ok') return false;
    // What Invezgo already failed to serve stays known when the stream writes the day again.
    const tried = of.prepare('SELECT invezgo_tried FROM of_days WHERE code = ? AND date = ?').pluck().get(s.code, s.date) as number | undefined ?? 0;
    if (s.state === 'none') {
      if (have !== null && have !== 'refused') return false;
      of.prepare("INSERT OR REPLACE INTO of_days (code, date, state, minimum, buy_vol, sell_vol, cut, off_board, source) VALUES (?, ?, 'none', NULL, 0, 0, 0, 0, 'arthara')").run(s.code, s.date);
      return true;
    }
    const gone = (table: string): unknown => of.prepare(`DELETE FROM ${table} WHERE code = ? AND date = ?`).run(s.code, s.date);
    // Live rows after a snapshot: the snapshot's prices, totals, state and source stand; only the intervals and big trades given move.
    const onSnapshot = s.state === 'partial' && have === 'snapshot';
    if (!onSnapshot) {
      gone('of_price');
      const put = of.prepare('INSERT INTO of_price (code, date, price, buy_vol, sell_vol, buy_freq, sell_freq) VALUES (?, ?, ?, ?, ?, ?, ?)');
      let buy = 0, sell = 0;
      for (const r of s.price) {
        if (r.buyVol === 0 && r.sellVol === 0) continue;
        put.run(s.code, s.date, r.price, r.buyVol, r.sellVol, r.buyFreq, r.sellFreq);
        buy += r.buyVol;
        sell += r.sellVol;
      }
      of.prepare("INSERT OR REPLACE INTO of_days (code, date, state, minimum, buy_vol, sell_vol, cut, off_board, source, invezgo_tried) VALUES (?, ?, ?, NULL, ?, ?, 0, 0, 'arthara', ?)")
        .run(s.code, s.date, s.state, buy, sell, tried);
    }
    if (s.time !== undefined) {
      gone('of_time');
      const ins = of.prepare('INSERT INTO of_time (code, date, minute, buy_vol, sell_vol) VALUES (?, ?, ?, ?, ?)');
      for (const r of time) if (r.buyVol > 0 || r.sellVol > 0) ins.run(s.code, s.date, r.minute, r.buyVol, r.sellVol);
    }
    if (s.trades !== undefined) {
      gone('of_trades');
      const ins = of.prepare(
        `INSERT INTO of_trades (code, date, seq, second, price, volume, side, buyer, seller, buyer_foreign, seller_foreign, buy_order, sell_order, board)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RG')`,
      );
      trades.forEach((r, seq) => ins.run(s.code, s.date, seq, r.second, r.price, r.volume, r.side, r.buyer, r.seller, r.buyerForeign ? 1 : 0, r.sellerForeign ? 1 : 0, r.buyOrder, r.sellOrder));
    }
    return true;
  }).immediate();
}

/**
 * Stores a stock-session that has no rows: the stock did not trade (`none`), or Invezgo refused it (`refused`). One stored as `ok`
 * is left alone, and so is a `snapshot` or `partial`, which keeps its state and rows until Invezgo reads the session; it is only
 * marked `invezgo_tried`, so no run asks Invezgo for it again.
 */
export function storeStockState(of: Db, code: string, date: number, state: Exclude<OfState, 'ok' | 'snapshot' | 'partial'>): void {
  of.prepare(
    `INSERT INTO of_days (code, date, state, minimum, buy_vol, sell_vol, cut, off_board) VALUES (?, ?, ?, NULL, 0, 0, 0, 0)
     ON CONFLICT (code, date) DO UPDATE SET
       state = CASE WHEN of_days.state IN ('snapshot', 'partial') THEN of_days.state ELSE excluded.state END,
       source = CASE WHEN of_days.state IN ('snapshot', 'partial') THEN of_days.source ELSE 'invezgo' END,
       invezgo_tried = CASE WHEN of_days.state IN ('snapshot', 'partial') THEN 1 ELSE of_days.invezgo_tried END
     WHERE of_days.state != 'ok'`,
  ).run(code, date, state);
}

export function stateOf(of: Db, code: string, date: number): OfState | null {
  return (of.prepare('SELECT state FROM of_days WHERE code = ? AND date = ?').pluck().get(code, date) as OfState | undefined) ?? null;
}

/**
 * The codes that have the session stored, in any state. `upgradable`: leave out the `snapshot` and `partial` ones, which Invezgo
 * can still replace, so what is left is what an Invezgo run has nothing more to read for. One Invezgo was already asked for and
 * could not serve (`invezgo_tried`) is settled and stays in.
 */
export function storedCodes(of: Db, date: number, o: { upgradable?: boolean } = {}): Set<string> {
  const where = o.upgradable === true ? " AND (state NOT IN ('snapshot', 'partial') OR invezgo_tried = 1)" : '';
  return new Set(of.prepare(`SELECT code FROM of_days WHERE date = ?${where}`).pluck().all(date) as string[]);
}

/** Whether Invezgo still has something to read for the stock-session: nothing is stored, or only a stream day it has not been asked for. */
export function needsInvezgo(of: Db, code: string, date: number): boolean {
  const r = of.prepare('SELECT state, invezgo_tried AS tried FROM of_days WHERE code = ? AND date = ?').get(code, date) as { state: OfState; tried: number } | undefined;
  return r === undefined || ((r.state === 'snapshot' || r.state === 'partial') && r.tried === 0);
}

/** Whether `of_days` already holds at least one `ok` stock-session on or before `date`. */
export function hasOkOnOrBefore(of: Db, date: number): boolean {
  return of.prepare("SELECT 1 FROM of_days WHERE state = 'ok' AND date <= ? LIMIT 1").get(date) !== undefined;
}

/** The stock's stored sessions from `from` on, with their state, oldest first. */
export type OfDay = { date: number; state: OfState; minimum: number | null; buyVol: number; sellVol: number; cut: boolean };
export function storedDays(of: Db, code: string, from = 0): OfDay[] {
  return (of.prepare('SELECT date, state, minimum, buy_vol AS buyVol, sell_vol AS sellVol, cut FROM of_days WHERE code = ? AND date >= ? ORDER BY date')
    .all(code, from) as (Omit<OfDay, 'cut'> & { cut: number })[]).map((r) => ({ ...r, cut: r.cut === 1 }));
}

/** The stock's intervals of the sessions `from` to `to`, by session and time. */
export function timeRows(of: Db, code: string, from: number, to: number): (OfTime & { date: number })[] {
  return of.prepare('SELECT date, minute, buy_vol AS buyVol, sell_vol AS sellVol FROM of_time WHERE code = ? AND date >= ? AND date <= ? ORDER BY date, minute')
    .all(code, from, to) as (OfTime & { date: number })[];
}

/** The stock's price rows of the sessions `from` to `to`, by session and price. */
export function priceRows(of: Db, code: string, from: number, to: number): { date: number; price: number; buyVol: number; sellVol: number }[] {
  return of.prepare('SELECT date, price, buy_vol AS buyVol, sell_vol AS sellVol FROM of_price WHERE code = ? AND date >= ? AND date <= ? ORDER BY date, price')
    .all(code, from, to) as { date: number; price: number; buyVol: number; sellVol: number }[];
}

/** The stock's large trades of the sessions `from` to `to` on the regular board, by session and time. */
export function tradeRows(of: Db, code: string, from: number, to: number): (LargeTrade & { date: number })[] {
  type Row = Omit<LargeTrade, 'buyerForeign' | 'sellerForeign'> & { date: number; buyerForeign: number; sellerForeign: number };
  return (of.prepare(
    `SELECT date, second, price, volume, side, buyer, seller, buyer_foreign AS buyerForeign, seller_foreign AS sellerForeign,
            buy_order AS buyOrder, sell_order AS sellOrder
     FROM of_trades WHERE code = ? AND date >= ? AND date <= ? AND board = 'RG' ORDER BY date, second, seq`,
  ).all(code, from, to) as Row[]).map((r) => ({ ...r, buyerForeign: r.buyerForeign === 1, sellerForeign: r.sellerForeign === 1 }));
}

/** The stock's negotiated-board trades of the sessions `from` to `to`, by session and time: kept, drawn nowhere yet. */
export function offBoardRows(of: Db, code: string, from: number, to: number): { date: number; second: number; price: number; volume: number; buyer: string; seller: string }[] {
  return of.prepare("SELECT date, second, price, volume, buyer, seller FROM of_trades WHERE code = ? AND date >= ? AND date <= ? AND board = 'NG' ORDER BY date, second, seq")
    .all(code, from, to) as { date: number; second: number; price: number; volume: number; buyer: string; seller: string }[];
}

/** How much is stored: `ok`, `snapshot` and `partial` stock-sessions, the stocks they are of, and their oldest and newest session. */
export function storedCount(of: Db): { stockSessions: number; stocks: number; first: number | null; through: number | null } {
  return of.prepare("SELECT count(*) AS stockSessions, count(DISTINCT code) AS stocks, min(date) AS first, max(date) AS through FROM of_days WHERE state IN ('ok', 'snapshot', 'partial')")
    .get() as { stockSessions: number; stocks: number; first: number | null; through: number | null };
}

/** A value that changes whenever a stock-session is stored: what an open chart reloads on. */
export function storedStamp(of: Db): number {
  return of.prepare('SELECT count(*) FROM of_days').pluck().get() as number;
}

/**
 * Stores minutes of order book pressure; a minute stored in two parts (the app restarted in it) becomes their average, each
 * weighted by its seconds. `micro` merges the same way and `ofi`, a sum, adds up; a part without a sample leaves the other's
 * value standing.
 */
export function storeBookMinutes(of: Db, rows: readonly (BookMinute & { code: string; addon: boolean })[]): void {
  const put = of.prepare(
    `INSERT INTO book_minutes (code, minute, pressure, seconds, arthara, micro, ofi) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (code, minute) DO UPDATE SET
       pressure = (pressure * seconds + excluded.pressure * excluded.seconds) / (seconds + excluded.seconds),
       micro = CASE WHEN micro IS NULL THEN excluded.micro WHEN excluded.micro IS NULL THEN micro
                    ELSE (micro * seconds + excluded.micro * excluded.seconds) / (seconds + excluded.seconds) END,
       ofi = CASE WHEN ofi IS NULL THEN excluded.ofi WHEN excluded.ofi IS NULL THEN ofi
                  ELSE ofi + excluded.ofi END,
       seconds = seconds + excluded.seconds, arthara = max(arthara, excluded.arthara)`,
  );
  of.transaction(() => {
    for (const r of rows) put.run(r.code, r.t, r.p, r.s, r.addon ? 1 : 0, r.micro ?? null, r.ofi ?? null);
  }).immediate();
}

/** The stock's stored minutes of order book pressure from `from` to `to` (minute keys), oldest first. */
export function bookMinutes(of: Db, code: string, from: number, to: number): (BookMinute & { addon: boolean })[] {
  type Row = { t: number; p: number; s: number; arthara: number; micro: number | null; ofi: number | null };
  return (of.prepare('SELECT minute AS t, pressure AS p, seconds AS s, arthara, micro, ofi FROM book_minutes WHERE code = ? AND minute >= ? AND minute <= ? ORDER BY minute')
    .all(code, from, to) as Row[]).map(({ arthara, micro, ofi, ...m }) => ({
    ...m, ...(micro === null ? {} : { micro }), ...(ofi === null ? {} : { ofi }), addon: arthara === 1,
  }));
}

export function getOfStamp<T>(of: Db, key: string): T | null {
  const r = of.prepare('SELECT value FROM of_stamps WHERE key = ?').get(key) as { value: string } | undefined;
  return r ? (JSON.parse(r.value) as T) : null;
}

export function setOfStamp(of: Db, key: string, value: unknown): void {
  of.prepare('INSERT OR REPLACE INTO of_stamps (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
}
