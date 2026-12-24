// The user's price alerts: stored as one settings row, checked on live quotes and on the daily bars a sync brought. Each fires
// once. No `electron` import: showing the notification is the caller's.
import { randomUUID } from 'node:crypto';
import { reached, type PriceAlert, type PriceAlertRequest } from '../shared/alerts';
import { isCode } from '../shared/codes';
import { isSessionQuote, type LiveTickerQuote } from '../shared/live-feed';
import { idxDateOfEpochMs } from '../shared/trading/calendar';
import { getBars } from './db/bars';
import type { Db } from './db/open';
import { getJson, setJson } from './db/settings';
import { KEYS } from './settings-keys';

const MAX_WAITING = 100;
const MAX_FIRED = 50;
const MAX_NOTE = 200;

export type PriceAlerts = {
  list(): PriceAlert[];
  create(req: PriceAlertRequest): PriceAlert[];
  remove(id: string): PriceAlert[];
  /** Takes the quotes the live store just pushed. */
  quotes(list: readonly LiveTickerQuote[]): void;
  /** Checks the stored daily bars, after a sync. */
  swept(): void;
  /** The tickers with a waiting alert. */
  codes(): string[];
};

const isAlert = (v: unknown): v is PriceAlert => {
  const a = v as PriceAlert;
  return typeof v === 'object' && v !== null && typeof a.id === 'string' && isCode(a.code) && (a.when === 'above' || a.when === 'below')
    && Number.isFinite(a.price) && typeof a.note === 'string' && Number.isFinite(a.createdAt)
    && (a.fired === null || (typeof a.fired === 'object' && Number.isFinite(a.fired.at) && Number.isFinite(a.fired.price)));
};

export function createPriceAlerts(d: {
  db: Db;
  now: () => number;
  /** Shows a fired alert to the user. */
  fire: (a: PriceAlert) => void;
  /** The list changed: the streams follow, and the window reads it again. */
  changed: () => void;
}): PriceAlerts {
  /** As last read or written, so quotes that fire nothing never touch the database. */
  let held: PriceAlert[] | null = null;

  function read(): PriceAlert[] {
    if (held === null) {
      let stored: unknown = null;
      try {
        stored = getJson<unknown>(d.db, KEYS.priceAlerts);
      } catch {
        // A hand-edited row reads as none.
      }
      held = Array.isArray(stored) ? stored.filter(isAlert) : [];
    }
    return held;
  }

  function write(next: PriceAlert[]): PriceAlert[] {
    const fired = next.filter(a => a.fired !== null).slice(-MAX_FIRED);
    const kept = next.filter(a => a.fired === null || fired.includes(a));
    setJson(d.db, KEYS.priceAlerts, kept);
    held = kept;
    d.changed();
    return kept;
  }

  /** Fires each waiting alert `hit` gives a price for. Stored first, so an alert never fires twice. */
  function check(hit: (a: PriceAlert) => number | null): void {
    const done: PriceAlert[] = [];
    const next = read().map(a => {
      const price = a.fired === null ? hit(a) : null;
      if (price === null) return a;
      const now = { ...a, fired: { at: d.now(), price } };
      done.push(now);
      return now;
    });
    if (done.length === 0) return;
    write(next);
    for (const a of done) d.fire(a);
  }

  return {
    list: () => read(),
    create(raw) {
      const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      const code = typeof r.code === 'string' ? r.code.trim().toUpperCase() : r.code;
      if (!isCode(code)) throw new Error('Invalid ticker code');
      if (r.when !== 'above' && r.when !== 'below') throw new Error('An alert is for a price above or below');
      const { when, price } = r;
      if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) throw new Error('Alert price must be positive');
      const note = r.note ?? '';
      if (typeof note !== 'string' || note.length > MAX_NOTE) throw new Error(`Alert note must be at most ${MAX_NOTE} characters`);
      const last = getBars(d.db, code, { adjusted: false }).at(-1);
      if (last === undefined) throw new Error(`No data for ${code}`);
      if (reached({ when, price }, last.c)) throw new Error(`${code} is already ${when} ${price}: its latest price is ${last.c}`);
      const all = read();
      const waiting = all.filter(a => a.fired === null);
      if (waiting.some(a => a.code === code && a.when === when && a.price === price)) return all;
      if (waiting.length >= MAX_WAITING) throw new Error(`At most ${MAX_WAITING} alerts can wait at once`);
      return write([...all, { id: randomUUID(), code, when, price, note: note.trim(), createdAt: d.now(), fired: null }]);
    },
    remove(id) {
      const all = read();
      if (!all.some(a => a.id === id)) throw new Error('Alert not found');
      return write(all.filter(a => a.id !== id));
    },
    quotes(list) {
      const now = d.now();
      const last = new Map(list.filter(q => q.lastPrice > 0 && isSessionQuote(q, now)).map(q => [q.code, q.lastPrice]));
      check(a => {
        const p = last.get(a.code);
        return p !== undefined && reached(a, p) ? p : null;
      });
    },
    swept() {
      const bars = new Map([...new Set(this.codes())].map(c => [c, getBars(d.db, c, { adjusted: false })]));
      check(a => {
        const made = idxDateOfEpochMs(a.createdAt);
        for (const b of bars.get(a.code) ?? []) {
          if (b.t < made) continue;
          // On the day it was made the high and low may be older than the alert; the close is not.
          const p = b.t === made ? b.c : a.when === 'above' ? b.h : b.l;
          if (reached(a, p)) return p;
        }
        return null;
      });
    },
    codes: () => [...new Set(read().filter(a => a.fired === null).map(a => a.code))].sort(),
  };
}
