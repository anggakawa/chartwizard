// Order flow for a chart's bars (spec §4.8 to §4.11), built in main from orderflow.sqlite as `chartFlow` builds foreign flow.
import { weekKey } from '../../engine/aggregate';
import { dayOf, isMinuteKey } from '../../shared/bar-time';
import { INDEX_CODE } from '../../shared/data-types';
import type { ChartTf } from '../../shared/ipc';
import { marketOf } from '../../shared/markets';
import {
  OF_LEVEL_SESSIONS, OF_THIN_VALUE, type ChartOrderflow, type LargeTrade, type OfBar, type OfChartTrade, type OfLevelRow, type OfLevelSession, type OfPrice, type OfTime,
} from '../../shared/orderflow';
import type { Bar } from '../../shared/types';
import { avgTradedValue20For, dayFactors } from '../db/bars';
import { priceRows, storedDays, timeRows, tradeRows } from '../db/orderflow';
import type { Db } from '../db/open';
import { readOrderflowSettings } from './settings';

/** Today's session as the add-on's stream has built it, and the WIB date it is of. */
export type LiveDay = { date: number; price: readonly OfPrice[]; time: readonly OfTime[]; trades: readonly LargeTrade[] };

/** Minutes after midnight of an intraday bar's start. */
const minuteOf = (t: number): number => Math.floor((t % 10000) / 100) * 60 + (t % 100);

/**
 * The bar of a session that a time of day falls in: the one whose start is the latest at or before `minute`; a time before the
 * session's first bar (the pre-opening) belongs to the first bar. `starts`: the session's bars' minutes, ascending.
 */
export function barIndexAt(starts: readonly number[], minute: number): number {
  let i = 0;
  while (i + 1 < starts.length && starts[i + 1] <= minute) i++;
  return i;
}

/**
 * `of`: orderflow.sqlite, null when the app runs without it. `bars`: the chart's bars (a day key for D and W, a minute key for
 * intraday), as the chart shows them. `adjusted`: the chart is on the adjusted basis, so the large trades' prices are scaled by
 * their session's adjustment (the levels carry theirs for the window to do it). `fetching`: on demand is bringing the stock in.
 * `live`: today's session as the add-on's stream has built it so far; it stands as a `partial` day over anything stored for its
 * date except an `ok` day.
 */
export function chartOrderflow(
  db: Db, of: Db | null, code: string, tf: ChartTf, bars: readonly Pick<Bar, 't'>[], adjusted: boolean, fetching = false,
  live: LiveDay | null = null,
): ChartOrderflow {
  if (marketOf(code) !== 'IDX' || code === INDEX_CODE) return { state: 'notIdx', fetching: false };
  if (of === null || readOrderflowSettings(db).mode === 'off') return { state: 'off', fetching: false };
  let days = storedDays(of, code);
  const today = live !== null && days.find((x) => x.date === live.date)?.state !== 'ok' ? live : null;
  if (today !== null) {
    const sum = (k: 'buyVol' | 'sellVol'): number => today.price.reduce((a, r) => a + r[k], 0);
    days = [...days.filter((x) => x.date !== today.date), { date: today.date, state: 'partial', minimum: null, buyVol: sum('buyVol'), sellVol: sum('sellVol'), cut: false }];
  }
  // The stored rows, with today's replaced by the live ones.
  const withLive = <T extends { date: number }>(stored: T[], rows: (date: number) => T[]): T[] =>
    today === null ? stored : [...stored.filter((r) => r.date !== today.date), ...rows(today.date)];
  // The sessions with rows: Invezgo's, and the stream's snapshots and partials.
  const ok = days.filter((x) => x.state === 'ok' || x.state === 'snapshot' || x.state === 'partial');
  if (ok.length === 0 || bars.length === 0) return { state: 'none', fetching };
  const byDate = new Map(days.map((x) => [x.date, x]));
  const first = dayOf(bars[0].t), last = dayOf(bars[bars.length - 1].t);
  const intraday = isMinuteKey(bars[0].t);

  const out: OfBar[] = [];
  if (intraday) {
    // Each session's 5-minute intervals, added into the bar they fall in.
    const sessions = new Map<number, { starts: number[]; bars: OfBar[] }>();
    const rows = withLive(timeRows(of, code, first, last), (date) => (today?.time ?? []).map((r) => ({ ...r, date })));
    const timed = new Set(rows.map((r) => r.date));
    for (const b of bars) {
      const date = dayOf(b.t);
      const day = byDate.get(date);
      if (!day || day.state === 'refused') continue;
      // A stream day without intervals (a snapshot has none): its delta is a gap, not a zero.
      if ((day.state === 'snapshot' || day.state === 'partial') && !timed.has(date)) continue;
      let s = sessions.get(date);
      if (!s) sessions.set(date, (s = { starts: [], bars: [] }));
      s.starts.push(minuteOf(b.t));
      const bar: OfBar = { t: b.t, buy: 0, sell: 0, ...(day.state === 'snapshot' || day.state === 'partial' ? { partial: true as const } : {}) };
      s.bars.push(bar);
      out.push(bar);
    }
    for (const r of rows) {
      const s = sessions.get(r.date);
      if (!s) continue;
      const bar = s.bars[barIndexAt(s.starts, r.minute)];
      bar.buy += r.buyVol;
      bar.sell += r.sellVol;
    }
  } else if (tf === 'W') {
    // A week draws only when every session the stock has a bar for in it is stored.
    const dates = db.prepare('SELECT date FROM bars_daily WHERE code = ? AND date >= ? AND date <= ? ORDER BY date').pluck().all(code, first, 99999999) as number[];
    const weeks = new Map<number, { buy: number; sell: number; whole: boolean }>();
    for (const date of dates) {
      const key = weekKey(date);
      let w = weeks.get(key);
      if (!w) weeks.set(key, (w = { buy: 0, sell: 0, whole: true }));
      const day = byDate.get(date);
      if (!day || day.state === 'refused') w.whole = false;
      else {
        w.buy += day.buyVol;
        w.sell += day.sellVol;
      }
    }
    for (const b of bars) {
      const w = weeks.get(weekKey(b.t));
      if (w?.whole) out.push({ t: b.t, buy: w.buy, sell: w.sell });
    }
  } else {
    for (const b of bars) {
      const day = byDate.get(b.t);
      if (day && day.state !== 'refused') out.push({ t: b.t, buy: day.buyVol, sell: day.sellVol });
    }
  }

  // The levels: the newest stored sessions, with each one's adjustment.
  const shown = ok.slice(-OF_LEVEL_SESSIONS);
  const from = shown[0].date, through = shown[shown.length - 1].date;
  const factors = new Map(dayFactors(db, code, Math.min(from, first)).map((f) => [f.date, f.factor]));
  const factorOf = (date: number): number => factors.get(date) ?? 1;
  const all = new Map<number, OfLevelRow[]>();
  for (const r of withLive(priceRows(of, code, from, through), (date) => (today?.price ?? []).map((p) => ({ date, price: p.price, buyVol: p.buyVol, sellVol: p.sellVol })))) {
    const rows = all.get(r.date) ?? [];
    rows.push([r.price, r.buyVol, r.sellVol]);
    all.set(r.date, rows);
  }
  const trades = withLive(tradeRows(of, code, Math.min(from, first), Math.max(through, last)), (date) => (today?.trades ?? []).map((t) => ({ ...t, date })));
  const large = new Map<number, Map<number, OfLevelRow>>();
  for (const t of trades) {
    if (t.side === 0) continue;
    const prices = large.get(t.date) ?? new Map<number, OfLevelRow>();
    const row = prices.get(t.price) ?? [t.price, 0, 0];
    row[t.side === 1 ? 1 : 2] += t.volume;
    prices.set(t.price, row);
    large.set(t.date, prices);
  }
  const levels: OfLevelSession[] = shown.map((x) => ({
    date: x.date, factor: factorOf(x.date), all: all.get(x.date) ?? [],
    large: [...(large.get(x.date)?.values() ?? [])].sort((a, b) => a[0] - b[0]),
  }));

  // The large trades: marked on intraday bars; on a daily chart, counted per session.
  const marks: OfChartTrade[] = [];
  const daily = new Map<number, { t: number; count: number; netLots: number }>();
  const starts = new Map<number, { minutes: number[]; keys: number[] }>();
  if (intraday) {
    for (const b of bars) {
      const date = dayOf(b.t);
      let s = starts.get(date);
      if (!s) starts.set(date, (s = { minutes: [], keys: [] }));
      s.minutes.push(minuteOf(b.t));
      s.keys.push(b.t);
    }
  }
  for (const t of trades) {
    if (t.side === 0 || t.date < first || t.date > last) continue;
    if (intraday) {
      const s = starts.get(t.date);
      if (!s) continue;
      marks.push({
        t: s.keys[barIndexAt(s.minutes, Math.floor(t.second / 60))], date: t.date, second: t.second,
        price: adjusted ? t.price * factorOf(t.date) : t.price, lots: t.volume / 100, side: t.side,
        buyer: t.buyer, seller: t.seller, buyerForeign: t.buyerForeign, sellerForeign: t.sellerForeign,
      });
    } else if (tf === 'D') {
      const d = daily.get(t.date) ?? { t: t.date, count: 0, netLots: 0 };
      d.count++;
      d.netLots += (t.side * t.volume) / 100;
      daily.set(t.date, d);
    }
  }

  const visible = ok.filter((x) => x.date >= first && x.date <= last);
  const minimums = visible.flatMap((x) => (x.minimum === null ? [] : [x.minimum]));
  // The credit Arthara is owed (spec §6.5): a drawn session (in the bars' range, or in the levels) the stream stored, or today live.
  const drawn = new Set([...visible, ...shown].map((x) => x.date));
  const fromStream = (of.prepare("SELECT date FROM of_days WHERE code = ? AND source = 'arthara'").pluck().all(code) as number[]).some((d) => drawn.has(d));
  return {
    state: 'ok', fetching, thin: (avgTradedValue20For(db, code) ?? 0) < OF_THIN_VALUE, arthara: today !== null || fromStream,
    bars: out, levels, trades: marks, daily: [...daily.values()],
    minLots: minimums.length === 0 ? null : Math.max(...minimums) / 100,
    cut: visible.some((x) => x.cut),
  };
}
