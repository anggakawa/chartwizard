import type { BrokerRow } from '../../src/main/arthara/client';
import type { InvezgoClient, InvezgoSide } from '../../src/main/invezgo/client';
import type { InvezgoAccount } from '../../src/shared/invezgo';
import type { LargeTrade, OfPrice, OfTime } from '../../src/shared/orderflow';

export type InvezgoAsk = { broker: string; date: number; side: InvezgoSide };
export type OfAsk = { read: 'time' | 'price' | 'trades' | 'offBoard'; code: string; date: number; minimum?: number };
export type FakeInvezgo = InvezgoClient & { asks: InvezgoAsk[]; listCalls: number; ofAsks: OfAsk[] };
/** What a stock-session's three reads answer by default: one interval, one price, one large buy. */
export const OF_TIME: OfTime[] = [{ minute: 540, buyVol: 700, sellVol: 200 }];
export const OF_PRICE: OfPrice[] = [{ price: 1000, buyVol: 700, sellVol: 200, buyFreq: 3, sellFreq: 1 }];
export const OF_TRADE: LargeTrade = {
  second: 32400, price: 1000, volume: 500000, side: 1, buyer: 'CC', seller: 'ZP', buyerForeign: true, sellerForeign: false, buyOrder: 1, sellOrder: 2,
};

/** One row a part: the broker trades BBCA on that desk. */
export const partRow = (q: InvezgoAsk, code = 'BBCA'): BrokerRow => ({
  code, date: q.date, broker: q.broker, desk: q.side === 'f' ? 1 : 0, buyVol: 10, buyVal: 1000, sellVol: 5, sellVal: 400,
});

/**
 * A client that charges 1 call for each answered broker list or part, and none for usage. `answer` gives a part's rows, or throws;
 * by default every part holds one BBCA row. `n` is the part's number among the parts asked, from 1.
 */
export function fakeInvezgo(o: {
  remaining?: number; blocked?: boolean; brokers?: string[] | (() => Promise<{ code: string; name: string }[]>);
  answer?: (q: InvezgoAsk, n: number) => BrokerRow[] | Promise<BrokerRow[]>; usage?: () => Promise<InvezgoAccount>;
  /** Called before each order-flow read is answered; it may throw. `n`: the read's number among the order-flow reads, from 1. */
  orderflow?: (q: OfAsk, n: number) => void | Promise<void>;
  trades?: (q: OfAsk) => { trades: LargeTrade[]; cut: boolean };
  /** The time table and the price table of a stock-session; `null` answers both empty, as an unpublished session does. */
  tables?: (q: OfAsk) => null | undefined | { time: OfTime[]; price: OfPrice[] };
  /** The stock-session's negotiated-board trades; none by default. */
  offBoard?: (q: OfAsk) => LargeTrade[];
} = {}): FakeInvezgo {
  let calls = 0;
  const account: InvezgoAccount = {
    plan: 'ADVANCE', limit: 50000, remaining: o.remaining ?? 50000, blocked: o.blocked ?? false, resetsAt: '2026-12-20T08:07:18.798Z',
  };
  /** One order-flow read: recorded, then refused or charged. */
  const ofRead = async (q: OfAsk): Promise<void> => {
    fake.ofAsks.push(q);
    await o.orderflow?.(q, fake.ofAsks.length);
    calls++;
  };
  const fake: FakeInvezgo = {
    asks: [],
    ofAsks: [],
    listCalls: 0,
    usage: o.usage ?? (() => Promise.resolve(account)),
    async brokers() {
      fake.listCalls++;
      const list = typeof o.brokers === 'function' ? await o.brokers() : (o.brokers ?? ['CC', 'ZP']).map((code) => ({ code, name: `${code} Sekuritas` }));
      calls++;
      return list;
    },
    async brokerDay(q) {
      fake.asks.push(q);
      const rows = await (o.answer ?? ((x) => [partRow(x)]))(q, fake.asks.length);
      calls++;
      return rows;
    },
    async timeTable(q) {
      const ask: OfAsk = { read: 'time', ...q };
      await ofRead(ask);
      const t = o.tables?.(ask);
      return t === null ? [] : (t?.time ?? OF_TIME);
    },
    async priceTable(q) {
      const ask: OfAsk = { read: 'price', ...q };
      await ofRead(ask);
      const t = o.tables?.(ask);
      return t === null ? [] : (t?.price ?? OF_PRICE);
    },
    async largeTrades(q) {
      const ask: OfAsk = { read: 'trades', ...q };
      await ofRead(ask);
      return o.trades ? o.trades(ask) : { trades: [OF_TRADE], cut: false };
    },
    async offBoardTrades(q) {
      const ask: OfAsk = { read: 'offBoard', ...q };
      await ofRead(ask);
      return { trades: o.offBoard?.(ask) ?? [], cut: false };
    },
    get calls() {
      return calls;
    },
  };
  return fake;
}
