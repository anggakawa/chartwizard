// The reads of one stock-session (spec §4.2), shared by the run and on demand.
import { OF_OFF_BOARD_SHARES } from '../../shared/orderflow';
import { withoutOffBoard } from '../../shared/orderflow-math';
import type { StockSession } from '../db/orderflow';
import type { InvezgoClient } from '../invezgo/client';

/**
 * Reads a stock-session: the time table, the price table and the largest trades, three requests. `volume`: the stock's
 * regular-board volume of the session, from its daily bar.
 *
 * Invezgo's two tables also count the negotiated board, and give each negotiated trade a side though it has no aggressor (one
 * crossing of 1.4 billion shares read as "bought at the offer"). So when the tables hold more than the bar's volume, a fourth
 * request reads the session's negotiated trades and they are taken out of both tables; they are kept with the stock-session.
 *
 * Null when the tables came back empty, which for a stock that traded means Invezgo has not published the session or lacks the
 * stock: nothing is to be stored, and the third read is not made. An error of any read is thrown as it is.
 */
export async function readStockSession(
  client: InvezgoClient, q: { code: string; date: number; minimum: number; volume: number },
): Promise<StockSession | null> {
  const { code, date, minimum } = q;
  let time = await client.timeTable({ code, date });
  if (time.length === 0) return null;
  let price = await client.priceTable({ code, date });
  if (price.length === 0) return null;
  const { trades, cut } = await client.largeTrades({ code, date, minimum });
  const total = price.reduce((n, r) => n + r.buyVol + r.sellVol, 0);
  if (total - q.volume <= OF_OFF_BOARD_SHARES) return { code, date, minimum, time, price, trades, cut };
  const off = await client.offBoardTrades({ code, date });
  const clean = withoutOffBoard(time, price, off.trades);
  ({ time, price } = clean);
  return { code, date, minimum, time, price, trades, cut, offBoard: off.trades, removed: clean.removed };
}
