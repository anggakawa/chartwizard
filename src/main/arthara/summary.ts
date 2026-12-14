// What the Brokers panel shows for one stock: its biggest net buyers and sellers over a window of sessions.
import { BROKER_TOP, type BrokerDesk, type BrokerSide, type BrokerSummary, type BrokerWindow } from '../../shared/arthara';
import { brokerNameMap, brokerRange, getCoverage } from '../db/arthara';
import type { Db } from '../db/open';
import { brokerTotals } from './metrics';

const DESK: Record<BrokerDesk, 0 | 1 | null> = { all: null, foreign: 1, local: 0 };

/**
 * The stock's summary over the newest `window` sessions at or before its `through`, cut to the covered ones; null without coverage
 * or without a row in the window. A `through` newer than every one of `sessions` (the market does not hold that session yet) ends
 * the window.
 */
export function brokerSummary(ax: Db, code: string, sessions: readonly number[], window: BrokerWindow, desk: BrokerDesk): BrokerSummary | null {
  const cov = getCoverage(ax, 'brokers', code);
  if (!cov || cov.first === null || cov.through === null) return null;
  const { first, through } = cov;
  const upTo = sessions.filter((s) => s <= through);
  if (sessions.length > 0 && through > sessions[sessions.length - 1]) upTo.push(through);
  const covered = upTo.slice(Math.max(0, upTo.length - window)).filter((s) => s >= first);
  if (covered.length === 0) return null;
  const only = DESK[desk];
  const rows = brokerRange(ax, code, covered[0], through).filter((r) => only === null || r.desk === only);
  if (rows.length === 0) return null;
  const names = brokerNameMap(ax);
  const name = (broker: string): string => names.get(broker) ?? broker;
  const totals = brokerTotals(rows);
  const buyers: BrokerSide[] = totals
    .filter((t) => t.net > 0)
    .sort((a, b) => b.net - a.net)
    .slice(0, BROKER_TOP)
    .map((t) => ({ broker: t.broker, name: name(t.broker), net: t.net, avg: t.buyVol > 0 ? t.buyVal / t.buyVol : null }));
  const sellers: BrokerSide[] = totals
    .filter((t) => t.net < 0)
    .sort((a, b) => a.net - b.net)
    .slice(0, BROKER_TOP)
    .map((t) => ({ broker: t.broker, name: name(t.broker), net: t.net, avg: t.sellVol > 0 ? t.sellVal / t.sellVol : null }));
  return { through, sessions: covered.length, buyers, sellers };
}
