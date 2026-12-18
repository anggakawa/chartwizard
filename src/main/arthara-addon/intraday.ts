// Intraday history from the add-on, through the data relay (spec §6.4): pages GET /v1/prices/intraday for a chart's timeframe.
import { INTRADAY, type IntradayTf } from '../../shared/intraday';
import { minuteKey } from '../../shared/bar-time';
import { INDEX_CODE } from '../../shared/data-types';
import { EXTRA_SOURCE_NAMES } from '../../shared/invezgo';
import { bucketMinuteKey } from '../../shared/live-feed';
import type { Bar } from '../../shared/types';
import { ARTHARA_PAGE_LIMIT } from '../../shared/arthara';
import { format, isObj, str, type Obj } from '../arthara/client';
import type { IntradayBars } from '../providers/types';
import { addDaysYmd, fromYmd, wibDate } from '../sync/dates';
import { RelayError, type RelayClient } from './relay-client';

/** A hard stop on pages for one load, so a cursor that never ends cannot loop for ever. */
export const ADDON_INTRADAY_MAX_PAGES = 50;
/** IDX bars are keyed on the exchange's wall clock, WIB (UTC+7), as the Yahoo path keys them. */
const WIB_OFFSET_S = 7 * 3600;

/** A bar's open as Unix seconds, from an ISO time or from Unix seconds (or milliseconds); null when it is neither. */
function openSeconds(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v > 1e11 ? Math.floor(v / 1000) : v;
  const s = str(v);
  if (s === null) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

const price = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One row as a bar at traded prices, or null when its time or a price is missing. The volume is in shares, as the chart takes it. */
function toBar(raw: unknown): Bar | null {
  if (!isObj(raw)) return null;
  // Arthara's /v1/prices/intraday schema names the bar open `opened_at`; keep `ts`/`time`/`t` as fallbacks.
  const ts = openSeconds(raw.opened_at ?? raw.ts ?? raw.time ?? raw.t);
  const o = price(raw.open), h = price(raw.high), l = price(raw.low), c = price(raw.close);
  if (ts === null || o === null || h === null || l === null || c === null) return null;
  return { t: minuteKey(ts, WIB_OFFSET_S), o, h, l, c, v: price(raw.volume) ?? 0 };
}

/**
 * One `/v1/prices/intraday` row as a ticker code and a bar, or null when the ticker or the bar is unusable. The code is trimmed
 * and upper-cased; the bar is keyed on WIB wall-clock minutes as the charts expect.
 */
export function intradayRow(raw: unknown): { code: string; bar: Bar } | null {
  if (!isObj(raw)) return null;
  const ticker = typeof raw.ticker === 'string' ? raw.ticker.trim() : '';
  if (ticker === '') return null;
  const bar = toBar(raw);
  if (bar === null) return null;
  return { code: ticker.toUpperCase(), bar };
}

/**
 * Builds 4h bars from 1h bars: each 1h bar joins the bucket `bucketMinuteKey` gives it (09:00 and 13:00 WIB, the grid the live
 * bars use), with the first open, the highest high, the lowest low, the last close and the summed volume. Oldest first.
 */
export function aggregateTo4h(hourly: readonly Bar[]): Bar[] {
  const out = new Map<number, Bar>();
  for (const b of [...hourly].sort((x, y) => x.t - y.t)) {
    const t = bucketMinuteKey(b.t, '4h');
    const g = out.get(t);
    if (g === undefined) out.set(t, { t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
    else out.set(t, { t, o: g.o, h: Math.max(g.h, b.h), l: Math.min(g.l, b.l), c: b.c, v: g.v + b.v });
  }
  return [...out.values()];
}

/**
 * The intraday bars of a bare IDX code over the timeframe's days, oldest first. Pages follow `meta.next_cursor` until it is null
 * or absent, at most `ADDON_INTRADAY_MAX_PAGES`; one call at a time, so a load never takes more than one of the relay's slots.
 * Rejects with the `RelayError` of a refused or failed call. `asOf` is null: the add-on sends no quote time with history.
 */
export async function addonIntraday(relay: RelayClient, code: string, tf: IntradayTf, now: () => Date = () => new Date()): Promise<IntradayBars> {
  if (code === INDEX_CODE) throw new Error(`${EXTRA_SOURCE_NAMES.artharaAddon} intraday bars cover IDX stocks only`);
  if (tf === '1m') throw new Error(`${EXTRA_SOURCE_NAMES.artharaAddon} intraday history starts at 5m`);
  const interval = tf === '4h' ? '1h' : tf;
  const today = wibDate(now());
  const query: Record<string, string> = {
    ticker: code, interval, from: fromYmd(addDaysYmd(today, -INTRADAY[tf].days)), to: fromYmd(today), limit: String(ARTHARA_PAGE_LIMIT),
  };
  const byKey = new Map<number, Bar>();
  for (let pages = 0; pages < ADDON_INTRADAY_MAX_PAGES; pages++) {
    const { status, body } = await relay.get('/v1/prices/intraday', { ...query });
    if (status !== 200) {
      const failure = isObj(body) && isObj(body.error) ? body.error : {};
      throw new RelayError(str(failure.code) ?? `http_${status}`, status);
    }
    if (!isObj(body) || !Array.isArray(body.data) || !isObj(body.meta)) throw new RelayError(format('/v1/prices/intraday').code, status);
    for (const raw of body.data) {
      const bar = toBar(raw);
      if (bar !== null) byKey.set(bar.t, bar);
    }
    const next = str((body.meta as Obj).next_cursor);
    if (next === null) break;
    query.cursor = next;
  }
  const bars = [...byKey.values()].sort((a, b) => a.t - b.t);
  return { bars: tf === '4h' ? aggregateTo4h(bars) : bars, asOf: null };
}
