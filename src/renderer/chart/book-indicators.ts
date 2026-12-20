// What the order book indicators draw from a chart's `ChartBook`, and the live book laid over a loaded chart. Pure.
import { ADDON_ATTRIBUTION } from '../../shared/arthara-addon';
import { barAverage, barSum, bookWalls, mergeMinutes, priceForNotional, WALLS_PER_SIDE, type BookEntry, type BarFold, type BookMinute, type ChartBook } from '../../shared/book-pressure';
import type { ChartPayload } from '../../shared/ipc';
import type { LiveOrderbook } from '../../shared/live-feed';

/** Why an order book indicator has nothing to draw. */
export const BOOK_NOTES = {
  noData: 'Order book data is not loaded.',
  notIdx: 'Order book data is for IDX stocks and crypto.',
  notIntraday: 'Book pressure shows on intraday charts.',
  noMinutes: 'No order book stored for these bars. It is stored while the app follows the stock: open its chart or add it to the watchlist.',
  noLive: 'No live order book for this stock now.',
  noWalls: 'No unusually large orders waiting now.',
  noDepth: 'Not enough resting lots in the live book for that size.',
} as const;

type Said = { note?: string; info?: string };
const credit = (book: ChartBook | undefined): Said => (book?.state === 'ok' && book.arthara ? { info: ADDON_ATTRIBUTION } : {});

/** One minute field drawn a bar at a time, or why there is none. */
function fieldValues(bars: readonly { t: number }[], book: ChartBook | undefined, pick: (m: BookMinute) => number | undefined, fold: BarFold = barAverage): Said & { values: number[] } {
  const none = (note: string) => ({ values: bars.map(() => NaN), note });
  if (book === undefined) return none(BOOK_NOTES.noData);
  if (book.state !== 'ok') return none(BOOK_NOTES.notIdx);
  if (book.barSec === null) return none(BOOK_NOTES.notIntraday);
  const values = fold(bars, book.minutes, book.barSec, pick);
  return values.every(Number.isNaN) ? none(BOOK_NOTES.noMinutes) : { values, ...credit(book) };
}

export function pressureValues(bars: readonly { t: number }[], book: ChartBook | undefined): Said & { values: number[] } {
  return fieldValues(bars, book, m => m.p);
}

/** The microprice premium per bar, in bps. */
export function microValues(bars: readonly { t: number }[], book: ChartBook | undefined): Said & { values: number[] } {
  return fieldValues(bars, book, m => m.micro);
}

/** The passive order-flow imbalance per bar, in lots: a flow, so its minutes add up. */
export function ofiValues(bars: readonly { t: number }[], book: ChartBook | undefined): Said & { values: number[] } {
  return fieldValues(bars, book, m => m.ofi, barSum);
}

/** A wall's place in the list, filled or not: the places are fixed, so each keeps the style the user gave it. */
export type WallSlot = { name: string; side: 'bid' | 'offer'; price: number | null; lot: number | null };

export function shownWalls(book: ChartBook | undefined, times: number): Said & { walls: WallSlot[] } {
  const live = book?.state === 'ok' ? book.live : undefined;
  const found = live === undefined ? { bids: [], offers: [] } : bookWalls(live, times);
  const slots = (side: WallSlot['side'], name: string, at: readonly { price: number; lot: number }[]): WallSlot[] =>
    Array.from({ length: WALLS_PER_SIDE }, (_, i) => ({ name: at[i] ? name : `${name} ${i + 1}`, side, price: at[i]?.price ?? null, lot: at[i]?.lot ?? null }));
  const walls = [...slots('bid', 'Bid wall', found.bids), ...slots('offer', 'Offer wall', found.offers)];
  const note = book === undefined ? BOOK_NOTES.noData : book.state !== 'ok' ? BOOK_NOTES.notIdx : live === undefined ? BOOK_NOTES.noLive
    : found.bids.length + found.offers.length === 0 ? BOOK_NOTES.noWalls : undefined;
  return note === undefined ? { walls, ...credit(book) } : { walls, note };
}

/** The average price to buy and to sell `notional` (rupiah, or dollars for crypto) in the live book now, or why there is none. */
export function impactPrices(book: ChartBook | undefined, notional: number): Said & { buy: number | null; sell: number | null } {
  const live = book?.state === 'ok' ? book.live : undefined;
  if (book === undefined) return { buy: null, sell: null, note: BOOK_NOTES.noData };
  if (book.state !== 'ok') return { buy: null, sell: null, note: BOOK_NOTES.notIdx };
  if (live === undefined) return { buy: null, sell: null, note: BOOK_NOTES.noLive };
  const lotSize = book.crypto ? 1 : 100;
  const buy = priceForNotional(live, 'buy', notional, lotSize);
  const sell = priceForNotional(live, 'sell', notional, lotSize);
  return buy === null && sell === null ? { buy, sell, note: BOOK_NOTES.noDepth } : { buy, sell, ...credit(book) };
}

/**
 * The loaded chart with the minutes the window has seen since, and the book now. The book counts only while the stock has a
 * pressure: main drops that when the stream stops, so a wall never outlives the feed that showed it.
 */
export function withLiveBook(payload: ChartPayload, entry: BookEntry | undefined, live: LiveOrderbook | undefined): ChartPayload {
  const book = payload.book;
  if (book?.state !== 'ok' || entry === undefined) return payload;
  const standing = entry.pressure !== null ? live : undefined;
  return {
    ...payload,
    book: {
      ...book, minutes: mergeMinutes(book.minutes, entry.minutes), arthara: book.arthara || standing?.source === 'arthara',
      ...(standing === undefined ? {} : { live: { bids: standing.bids, offers: standing.offers } }),
    },
  };
}
