// The order book pressure stored for a chart's bars.
import { dayOf, isMinuteKey } from '../../shared/bar-time';
import type { ChartBook } from '../../shared/book-pressure';
import { INDEX_CODE } from '../../shared/data-types';
import { INTRADAY, isIntradayTf } from '../../shared/intraday';
import type { ChartTf } from '../../shared/ipc';
import { marketOf } from '../../shared/markets';
import { bookMinutes } from '../db/orderflow';
import type { Db } from '../db/open';

/** `of`: orderflow.sqlite, null when the app runs without it. Daily and weekly charts carry no minutes, only that the stock can have a book. */
export function chartBook(of: Db | null, code: string, tf: ChartTf, bars: readonly { t: number }[]): ChartBook {
  const crypto = marketOf(code) === 'CC';
  if ((marketOf(code) !== 'IDX' && !crypto) || code === INDEX_CODE) return { state: 'notIdx' };
  const coin = crypto ? { crypto: true as const } : {};
  const barSec = isIntradayTf(tf) ? INTRADAY[tf].seconds : null;
  if (of === null || barSec === null || bars.length === 0 || !isMinuteKey(bars[0].t)) return { state: 'ok', barSec, minutes: [], arthara: false, ...coin };
  const rows = bookMinutes(of, code, bars[0].t, dayOf(bars[bars.length - 1].t) * 10000 + 2359);
  return { state: 'ok', barSec, minutes: rows.map(({ addon: _addon, ...m }) => m), arthara: rows.some(r => r.addon), ...coin };
}
