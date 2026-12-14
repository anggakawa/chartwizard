import { type ArtharaClient, type ArtharaPage, type BrokerName, type BrokerRow, type FlowExactRow } from '../../src/main/arthara/client';
import type { ArtharaAccount } from '../../src/shared/arthara';
import type { ClassificationRow } from '../../src/main/db/arthara';

/** 30 weekdays ending Fri 2026-11-13, oldest first. */
export const DATES: number[] = [];
for (let d = new Date(Date.UTC(2026, 10, 13)); DATES.length < 30; d = new Date(d.getTime() - 864e5)) {
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) DATES.unshift(d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate());
}
export const asOf = DATES[29];
export const prev = DATES[28];
export const NOW = new Date('2026-11-16T13:00:00Z'); // 20:00 WIB, Mon 16 Nov
export const today = 20261116;
export const RESETS = '2026-12-16T08:58:32Z';

export type Ask = { codes: string[]; from: number; to: number; cursor?: string };
export type Answer = (q: Ask, n: number) => ArtharaPage<BrokerRow> | Promise<ArtharaPage<BrokerRow>>;

export const row = (code: string, date: number, broker = 'YP'): BrokerRow => ({
  code, date, broker, desk: 0, buyVol: 100, buyVal: 10000, sellVol: 50, sellVal: 5000,
});
/** One row a code on the last day asked for, the whole window answered on one page. */
export const oneDay: Answer = (q) => ({
  rows: q.codes.map((c) => row(c, q.to)), meta: { asOf, cost: 1, nextCursor: null, from: q.from, to: q.to },
});

export type FlowAnswer = (q: Ask, n: number) => ArtharaPage<FlowExactRow> | Promise<ArtharaPage<FlowExactRow>>;

export type Fake = ArtharaClient & {
  summaryCalls: Ask[]; flowCalls: Ask[]; namesCalls: number; eodCalls: number; marketRemaining: number | null;
  tickersCalls: number; sectorNamesCalls: number;
  /** The dataset of each broker-summary or foreign-flow call, in the order they were asked (names calls not included). */
  callOrder: ('flow' | 'brokers')[];
};

/**
 * A client that charges 1 call for each answered broker summary or broker names, and none for usage or the EOD status. Each charged
 * answer sets `marketRemaining` as a quota header would: `header(calls)` when given, else usage's remaining less the calls charged.
 * A foreign-flow call is charged and answered the same way: `flow` is a function, or a queue of pages answered in order (an empty
 * page once it runs out). `asOf` may be a function, read at each EOD status call, so a test can move the as-of between two asks;
 * `flowAsOf` is the flow as-of the EOD status names (`asOf` of the dates when not given).
 */
export function fakeClient(o: {
  remaining?: number; batchMax?: number; asOf?: number | null | (() => number | null); answer?: Answer; header?: (calls: number) => number;
  flow?: FlowAnswer | ArtharaPage<FlowExactRow>[]; flowAsOf?: number | null;
  names?: () => Promise<BrokerName[]>; usage?: () => Promise<ArtharaAccount>; eod?: () => Promise<never>;
  tickers?: (cursor?: string) => Promise<ArtharaPage<ClassificationRow>>; sectorNames?: () => Promise<Map<string, string>>;
} = {}): Fake {
  let calls = 0;
  const account: ArtharaAccount = {
    plan: 'Investor', batchMax: o.batchMax ?? 3, historyYears: 3,
    market: { limit: 7500, remaining: o.remaining ?? 7000 }, financials: { limit: 500, remaining: 500 }, macro: { limit: 500, remaining: 500 },
    resetsAt: RESETS,
  };
  const charge = (): void => {
    calls++;
    fake.marketRemaining = o.header ? o.header(calls) : account.market.remaining - calls;
  };
  const brokersAsOf = (): number | null => (o.asOf === undefined ? asOf : typeof o.asOf === 'function' ? o.asOf() : o.asOf);
  const fake: Fake = {
    summaryCalls: [],
    flowCalls: [],
    callOrder: [],
    namesCalls: 0,
    tickersCalls: 0,
    sectorNamesCalls: 0,
    eodCalls: 0,
    marketRemaining: null,
    usage: o.usage ?? (() => Promise.resolve(account)),
    eodStatus: o.eod ?? (() => {
      fake.eodCalls++;
      return Promise.resolve({ today, tradingDay: true, session: today, asOf: { brokers: brokersAsOf(), flow: o.flowAsOf === undefined ? asOf : o.flowAsOf } });
    }),
    async brokerNames() {
      fake.namesCalls++;
      const names = await (o.names ?? (() => Promise.resolve([{ code: 'YP', name: 'Mirae', shortName: null, active: true }])))();
      charge();
      return names;
    },
    async brokerSummary(q) {
      const ask: Ask = { codes: [...q.codes], from: q.from, to: q.to };
      if (q.cursor !== undefined) ask.cursor = q.cursor;
      fake.summaryCalls.push(ask);
      fake.callOrder.push('brokers');
      const p = await (o.answer ?? oneDay)(ask, fake.summaryCalls.length);
      charge();
      return p;
    },
    async foreignFlow(q) {
      const ask: Ask = { codes: [...q.codes], from: q.from, to: q.to };
      if (q.cursor !== undefined) ask.cursor = q.cursor;
      fake.flowCalls.push(ask);
      fake.callOrder.push('flow');
      const queue = Array.isArray(o.flow) ? [...o.flow] : null;
      const answer: FlowAnswer =
        queue !== null
          ? (_q, n) => queue[n - 1] ?? { rows: [], meta: { asOf, cost: 1, nextCursor: null, from: ask.from, to: ask.to } }
          : (o.flow as FlowAnswer | undefined) ?? ((a) => ({ rows: [], meta: { asOf, cost: 1, nextCursor: null, from: a.from, to: a.to } }));
      const p = await answer(ask, fake.flowCalls.length);
      charge();
      return p;
    },
    async tickers(q) {
      fake.tickersCalls++;
      // Not stubbed: refused without a charge, so runs that do not test the classification keep their call counts.
      if (!o.tickers) throw new Error('tickers not stubbed');
      const p = await o.tickers(q.cursor);
      charge();
      return p;
    },
    async sectorNames() {
      fake.sectorNamesCalls++;
      if (!o.sectorNames) throw new Error('sectorNames not stubbed');
      const names = await o.sectorNames();
      charge();
      return names;
    },
    fundamentals: () => Promise.reject(new Error('fundamentals not stubbed')),
    financialsRemaining: null,
    get calls() {
      return calls;
    },
  };
  return fake;
}
