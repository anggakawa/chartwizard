// What an Invezgo run writes to arthara.sqlite (spec §4.5): a session's reads are staged where no reader looks, and a session whose
// every read is in is moved, in one transaction, into the tables Arthara's rows live in.
import { INVEZGO_FILLS_FLOW } from '../../shared/invezgo';
import type { ArtharaDataset } from '../../shared/arthara';
import type { BrokerRow } from '../arthara/client';
import { refreshIfMoved } from '../arthara/metrics';
import { allCoverage } from '../db/arthara';
import type { Db } from '../db/open';
import { coveredSessions, doneRun, widen } from './plan';

/** One read: a session, a broker and a desk (0 domestic, 1 foreign). */
export type Part = { date: number; broker: string; desk: 0 | 1 };

export const partKey = (broker: string, desk: number): string => `${broker}:${desk}`;

/** The datasets a finished session fills and widens coverage of. */
const DATASETS: readonly ArtharaDataset[] = INVEZGO_FILLS_FLOW ? ['brokers', 'flow'] : ['brokers'];

/** Stages a part: its rows and its key, in one transaction. A part read again replaces what it staged. Throws on a row that is not the part's or holds a figure that is not a whole number. */
export function stagePart(ax: Db, part: Part, rows: readonly BrokerRow[]): void {
  for (const r of rows) {
    if (r.date !== part.date || r.broker !== part.broker || r.desk !== part.desk) throw new Error(`Row ${r.code} is not of the part ${part.broker} ${part.date}`);
    if (![r.buyVol, r.buyVal, r.sellVol, r.sellVal].every(Number.isSafeInteger)) throw new Error(`Row ${r.code} ${r.date} ${r.broker} has a figure that is not a whole number`);
  }
  ax.transaction(() => {
    ax.prepare('DELETE FROM invezgo_stage WHERE date = ? AND broker = ? AND desk = ?').run(part.date, part.broker, part.desk);
    const put = ax.prepare('INSERT OR REPLACE INTO invezgo_stage (code, date, broker, desk, buy_vol, buy_val, sell_vol, sell_val) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const r of rows) put.run(r.code, r.date, r.broker, r.desk, r.buyVol, r.buyVal, r.sellVol, r.sellVal);
    ax.prepare('INSERT OR REPLACE INTO invezgo_parts (date, broker, desk) VALUES (?, ?, ?)').run(part.date, part.broker, part.desk);
  }).immediate();
}

/** The parts of a session already read, as `partKey`s. */
export function stagedParts(ax: Db, date: number): Set<string> {
  const rows = ax.prepare('SELECT broker, desk FROM invezgo_parts WHERE date = ?').all(date) as { broker: string; desk: number }[];
  return new Set(rows.map((r) => partKey(r.broker, r.desk)));
}

/** Forgets everything staged of a session: it was not published yet, and a later run reads it from the start. */
export function dropSession(ax: Db, date: number): void {
  ax.transaction(() => {
    ax.prepare('DELETE FROM invezgo_parts WHERE date = ?').run(date);
    ax.prepare('DELETE FROM invezgo_stage WHERE date = ?').run(date);
  }).immediate();
}

/** The sessions Invezgo stored whole. */
export function doneDays(ax: Db): Set<number> {
  return new Set(ax.prepare('SELECT date FROM invezgo_days').pluck().all() as number[]);
}

/** How many sessions Invezgo stored whole, and the newest of them. */
export function doneDaysCount(ax: Db): { sessions: number; through: number | null } {
  return ax.prepare('SELECT count(*) AS sessions, max(date) AS through FROM invezgo_days').get() as { sessions: number; through: number | null };
}

/**
 * The sessions of `sessions` that are done: stored whole by Invezgo, or covered, which is every stock of `universe` holding the
 * session inside its coverage of each dataset a finished session fills. A covered session is never downloaded again.
 */
export function invezgoDone(ax: Db, sessions: readonly number[], universe: readonly string[]): Set<number> {
  const days = doneDays(ax);
  const covered = coveredSessions(sessions, universe, DATASETS.map((dataset) => allCoverage(ax, dataset)));
  return new Set(sessions.filter((s) => days.has(s) || covered.has(s)));
}

/**
 * Replaces Invezgo's member list. Arthara's `brokers` table keeps every row it has: a code it lacks is added with Invezgo's name
 * and no short name.
 */
export function replaceInvezgoBrokers(ax: Db, list: readonly { code: string; name: string }[]): void {
  ax.transaction(() => {
    ax.exec('DELETE FROM invezgo_brokers');
    const put = ax.prepare('INSERT OR IGNORE INTO invezgo_brokers (code) VALUES (?)');
    const name = ax.prepare('INSERT OR IGNORE INTO brokers (code, name, short_name, active) VALUES (?, ?, NULL, 1)');
    for (const b of list) {
      put.run(b.code);
      name.run(b.code, b.name);
    }
  }).immediate();
}

/** Invezgo's members: those that traded in the session `orderBy`, by the value they traded there (largest first), then the rest by code. */
export function invezgoBrokers(ax: Db, orderBy: number | null): string[] {
  if (orderBy === null) {
    return ax.prepare('SELECT code FROM invezgo_brokers ORDER BY code').pluck().all() as string[];
  }
  return ax.prepare(`
    SELECT b.code FROM invezgo_brokers b
    LEFT JOIN (SELECT broker, sum(buy_val + sell_val) AS value FROM broker_rows WHERE date = ? GROUP BY broker) v ON v.broker = b.code
    ORDER BY coalesce(v.value, 0) DESC, b.code`).pluck().all(orderBy) as string[];
}

/**
 * Finishes a session whose every part is staged (both desks of every listed member, as the list is now), in one transaction:
 * the session's `broker_rows` are replaced by the staged rows of `listed` codes (warrants and rights are dropped); `flow_exact` gets
 * each stock's foreign buy and sell, the sums over its foreign rows; the session becomes an `invezgo_days` row and its staging is
 * emptied; and the coverage of every stock of `universe` widens to the done run (`widen`). Then the broker metrics of the stocks
 * whose coverage moved are computed again. Throws while a part is missing.
 *
 * `sessions`: every session the done run may reach, oldest first, `date` among them.
 */
export function finishSession(
  ax: Db, o: { date: number; listed: ReadonlySet<string>; universe: readonly string[]; sessions: readonly number[]; finishedAt: string },
): { rows: number; moved: string[] } {
  const { date } = o;
  const before = allCoverage(ax, 'brokers');
  const moved: string[] = [];
  let stored = 0;
  ax.transaction(() => {
    const members = ax.prepare('SELECT code FROM invezgo_brokers').pluck().all() as string[];
    const parts = stagedParts(ax, date);
    if (members.length === 0) throw new Error('Invezgo listed no brokers');
    const missing = members.filter((b) => !parts.has(partKey(b, 0)) || !parts.has(partKey(b, 1)));
    if (missing.length > 0) throw new Error(`Session ${date} still misses ${missing.length} brokers`);

    const staged = ax.prepare(
      'SELECT code, broker, desk, buy_vol AS buyVol, buy_val AS buyVal, sell_vol AS sellVol, sell_val AS sellVal FROM invezgo_stage WHERE date = ?',
    ).all(date) as Omit<BrokerRow, 'date'>[];
    ax.prepare('DELETE FROM broker_rows WHERE date = ?').run(date);
    const put = ax.prepare('INSERT INTO broker_rows (code, date, broker, desk, buy_vol, buy_val, sell_vol, sell_val) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const foreign = new Map<string, { buy: number; sell: number }>();
    for (const r of staged) {
      if (!o.listed.has(r.code)) continue;
      put.run(r.code, date, r.broker, r.desk, r.buyVol, r.buyVal, r.sellVol, r.sellVal);
      stored++;
      if (r.desk !== 1) continue;
      const f = foreign.get(r.code) ?? { buy: 0, sell: 0 };
      f.buy += r.buyVal;
      f.sell += r.sellVal;
      foreign.set(r.code, f);
    }
    if (INVEZGO_FILLS_FLOW) {
      ax.prepare('DELETE FROM flow_exact WHERE date = ?').run(date);
      const flow = ax.prepare('INSERT INTO flow_exact (code, date, buy_val, sell_val) VALUES (?, ?, ?, ?)');
      for (const [code, f] of foreign) if (f.buy > 0 || f.sell > 0) flow.run(code, date, f.buy, f.sell);
    }
    ax.prepare('INSERT OR REPLACE INTO invezgo_days (date, rows, finished_at) VALUES (?, ?, ?)').run(date, stored, o.finishedAt);
    ax.prepare('DELETE FROM invezgo_parts WHERE date = ?').run(date);
    ax.prepare('DELETE FROM invezgo_stage WHERE date = ?').run(date);

    // Coverage follows the done run. A session finished apart from it (an island) stays outside coverage until the run reaches it.
    const run = doneRun(o.sessions, invezgoDone(ax, o.sessions, o.universe));
    if (run === null || date < run.first || date > run.last) return;
    const set = ax.prepare(`
      INSERT INTO coverage (dataset, code, first, through, at_floor) VALUES (@dataset, @code, @first, @through, 0)
      ON CONFLICT (dataset, code) DO UPDATE SET first = excluded.first, through = excluded.through,
        at_floor = CASE WHEN @clear = 1 THEN 0 ELSE at_floor END`);
    for (const dataset of DATASETS) {
      const coverage = dataset === 'brokers' ? before : allCoverage(ax, dataset);
      for (const code of o.universe) {
        const w = widen(coverage.get(code), run, o.sessions);
        if (w === null) continue;
        set.run({ dataset, code, first: w.first, through: w.through, clear: w.clearFloor ? 1 : 0 });
        if (dataset === 'brokers') moved.push(code);
      }
    }
  }).immediate();
  if (moved.length > 0) {
    ax.transaction(() => {
      for (const code of moved) refreshIfMoved(ax, code, before.get(code) ?? null, o.sessions);
    }).immediate();
  }
  return { rows: stored, moved };
}
