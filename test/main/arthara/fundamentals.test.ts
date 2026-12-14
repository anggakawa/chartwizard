import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtharaError, type ArtharaClient, type ArtharaPage, type FundamentalRow } from '../../../src/main/arthara/client';
import {
  fundamentalsView, lastFundamentalsAttempt, readFundamentalsSource, runFundamentals, writeFundamentalsSource,
} from '../../../src/main/arthara/fundamentals';
import { CLASSIFICATION_MAX_CALLS } from '../../../src/main/arthara/collect';
import { readArtharaSettings, writeArtharaSettings } from '../../../src/main/arthara/settings';
import {
  CLASSIFICATION_STAMP, getStamp, listClassification, openArtharaDb, setStamp, type ClassificationRow,
} from '../../../src/main/db/arthara';
import { getSnapshotInfo, listSnapshot } from '../../../src/main/db/companies';
import { openDb, type Db } from '../../../src/main/db/open';
import type { Log } from '../../../src/main/log';
import { addDaysYmd } from '../../../src/main/sync/dates';
import type { ArtharaAccount } from '../../../src/shared/arthara';
import {
  FUNDAMENTALS_ATTEMPT_STAMP, FUNDAMENTALS_FIELDS, FUNDAMENTALS_MAX_CALLS, FUNDAMENTALS_READ_STAMP,
} from '../../../src/shared/fundamentals';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';
import { DATES, NOW, RESETS, asOf, today } from '../../helpers/fake-arthara-client';

const silent: Log = { info() {}, warn() {}, error() {} };
const [SHARES, EPS, YIELD_PCT] = FUNDAMENTALS_FIELDS;

/** A market database whose stocks trade `values[code]` rupiah every session of `dates` at a close of 2. */
function market(values: Record<string, number>, dates: number[] = DATES): Db {
  const db = openDb(':memory:');
  const flat = (v: number): Bar[] => dates.map((t) => ({ t, o: 2, h: 2, l: 2, c: 2, v }));
  seedTickers(db, Object.fromEntries(Object.entries(values).map(([code, v]) => [code, flat(v)])));
  writeArtharaSettings(db, {});
  return db;
}

/** Seven stocks, G the most traded and A the least. */
const SEVEN = { A: 1e8, B: 2e8, C: 3e8, D: 4e8, E: 5e8, F: 6e8, G: 7e8 };

/** The three figures of each asked code. */
const figures = (codes: readonly string[]): ArtharaPage<FundamentalRow> => ({
  rows: codes.flatMap((code) => [
    { code, field: SHARES, value: 1000, currency: null }, { code, field: EPS, value: 5, currency: 'IDR' },
    { code, field: YIELD_PCT, value: 2.5, currency: null },
  ]),
  meta: { asOf: null, cost: 1, nextCursor: null, from: null, to: null },
});

type Answer = (codes: string[], n: number) => ArtharaPage<FundamentalRow> | Promise<ArtharaPage<FundamentalRow>>;
type FakeF = ArtharaClient & {
  asked: string[][]; usageCalls: number; financialsRemaining: number | null;
  /** The classification requests, in order: `tickers` (with `:cursor` past the first page) and `sectors`. */
  listed: string[];
  /** Another caller's charged Market call on the same client (a chart open): it moves `calls`, not the Financials header. */
  bump: () => void;
};

/**
 * A client whose only charged call is `fundamentals`: an answer charges 1 and, unless `header` is false (one total without families),
 * sets `financialsRemaining` as the quota header would. A thrown answer is refused without a charge, as Arthara does.
 */
function fakeF(o: {
  remaining?: number; batchMax?: number; answer?: Answer; header?: boolean; usage?: () => Promise<ArtharaAccount>; total?: boolean;
  /** The Market requests usage says are left (7,000 when not given). */
  market?: number;
  /** The classification answers; left out, a classification request is refused, and the test fails unless it expects one. */
  tickers?: (cursor?: string) => Promise<ArtharaPage<ClassificationRow>>; sectorNames?: () => Promise<Map<string, string>>;
} = {}): FakeF {
  let calls = 0;
  let others = 0;
  const remaining = o.remaining ?? 500;
  const quota = { limit: 500, remaining };
  const account: ArtharaAccount = {
    plan: 'Investor', batchMax: o.batchMax ?? 3, historyYears: 3,
    market: o.total ? quota : { limit: 7500, remaining: o.market ?? 7000 }, financials: quota, macro: o.total ? quota : { limit: 500, remaining: 500 },
    resetsAt: RESETS,
  };
  const reject = (): Promise<never> => Promise.reject(new Error('not used by the fundamentals run'));
  const fake: FakeF = {
    asked: [],
    listed: [],
    usageCalls: 0,
    usage: () => {
      fake.usageCalls++;
      return o.usage ? o.usage() : Promise.resolve(account);
    },
    eodStatus: reject, brokerNames: reject, brokerSummary: reject, foreignFlow: reject,
    tickers(q) {
      fake.listed.push(q.cursor === undefined ? 'tickers' : `tickers:${q.cursor}`);
      return o.tickers ? o.tickers(q.cursor) : reject();
    },
    sectorNames() {
      fake.listed.push('sectors');
      return o.sectorNames ? o.sectorNames() : reject();
    },
    async fundamentals(q) {
      expect(q.fields).toEqual(FUNDAMENTALS_FIELDS);
      fake.asked.push([...q.codes]);
      const page = await (o.answer ?? figures)([...q.codes], fake.asked.length);
      calls++;
      if (o.header !== false) fake.financialsRemaining = remaining - calls;
      return page;
    },
    financialsRemaining: null,
    marketRemaining: null,
    bump: () => {
      others++;
    },
    get calls() {
      return calls + others;
    },
  };
  if (!o.tickers && !o.sectorNames) unlisted.push(fake);
  return fake;
}

/** The fakes of the current test that expect no classification request. */
let unlisted: FakeF[] = [];

const refused = (): ArtharaError => new ArtharaError('invalid_params', 'unknown ticker', { status: 400 });
const broken = (): ArtharaError => new ArtharaError('internal_error', 'Arthara answered 500', { status: 500 });

/** An Arthara database whose IDX-IC classification was read today: a run reads it no sooner than in 7 days. */
function freshAx(): Db {
  const fresh = openArtharaDb(':memory:');
  setStamp(fresh, CLASSIFICATION_STAMP, today);
  return fresh;
}

let ax: Db;
beforeEach(() => {
  ax = freshAx();
  unlisted = [];
});
// Every run test asserts every request: a fake that was not given the classification answers saw no classification request.
afterEach(() => {
  for (const f of unlisted) expect(f.listed).toEqual([]);
});

const run = (client: FakeF, db: Db, extra: { wanted?: () => boolean } = {}) =>
  runFundamentals({ client, db, ax, now: () => NOW, log: silent, wanted: extra.wanted ?? (() => true) });
const readStamp = (): Record<string, number> | null => getStamp<Record<string, number>>(ax, FUNDAMENTALS_READ_STAMP);
const stamped = (codes: string[], date = today): Record<string, number> => Object.fromEntries(codes.map((c) => [c, date]));

describe('runFundamentals', () => {
  it('sends nothing when no stock is due', async () => {
    const db = market(SEVEN);
    setStamp(ax, FUNDAMENTALS_READ_STAMP, { ...stamped(['A', 'B', 'C', 'D', 'E'], addDaysYmd(today, -13)), F: -addDaysYmd(today, 1), G: today });
    const earlier = { at: 1, stocks: 5, left: 0, calls: 2, ended: 'done' as const, message: '2 calls, 5 stocks' };
    setStamp(ax, FUNDAMENTALS_ATTEMPT_STAMP, earlier);
    const client = fakeF();
    const a = await run(client, db);
    expect(client.usageCalls).toBe(0);
    expect(client.asked).toEqual([]);
    expect(a).toMatchObject({ ended: 'idle', calls: 0, stocks: 0, left: 0 });
    // An idle run is returned but not stamped: Settings keeps showing the last real run.
    expect(lastFundamentalsAttempt(ax)).toEqual(earlier);
    // Nothing changed, so the snapshot info is not written.
    expect(getSnapshotInfo(db)).toBeNull();
  });

  it('sends nothing before the first sync', async () => {
    const client = fakeF();
    const a = await run(client, openDb(':memory:'));
    expect(client.usageCalls).toBe(0);
    expect(client.asked).toEqual([]);
    expect(a.ended).toBe('idle');
    expect(lastFundamentalsAttempt(ax)).toBeNull();
  });

  it('reads the due stocks three a call, most traded first, and stamps them', async () => {
    const db = market(SEVEN);
    const progress: { calls: number; done: number; total: number }[] = [];
    const client = fakeF();
    const a = await runFundamentals({ client, db, ax, now: () => NOW, log: silent, wanted: () => true, onProgress: (p) => progress.push(p) });
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B'], ['A']]);
    const rows = listSnapshot(db, 'IDX');
    expect(rows).toHaveLength(7);
    expect(rows[0]).toEqual({ code: 'A', name: 'A Tbk', sector: null, industry: null, marketCap: 2000, eps: 5, dividendYield: 0.025 });
    expect(readStamp()).toEqual(stamped(['A', 'B', 'C', 'D', 'E', 'F', 'G']));
    expect(a).toMatchObject({ ended: 'done', calls: 3, stocks: 7, left: 0, message: '3 calls, 7 stocks' });
    expect(a.at).toBe(Math.floor(NOW.getTime() / 1000));
    expect(getSnapshotInfo(db)).toEqual({ date: today, count: 7, error: null });
    expect(progress.at(-1)).toEqual({ calls: 3, done: 7, total: 7 });
  });

  it('asks a smaller batch when the plan allows fewer', async () => {
    const db = market({ A: 1e8, B: 2e8, C: 3e8 });
    const client = fakeF({ batchMax: 2 });
    await run(client, db);
    expect(client.asked).toEqual([['C', 'B'], ['A']]);
  });

  it('reads only what fits above the reserve and says what is left', async () => {
    const db = market(SEVEN);
    const client = fakeF({ remaining: 102 });
    const a = await run(client, db);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);
    expect(readStamp()).toEqual(stamped(['B', 'C', 'D', 'E', 'F', 'G']));
    expect(a).toMatchObject({ ended: 'reserve', calls: 2, stocks: 6, left: 1, message: 'stopped at the reserve, 1 stocks still to read' });
    expect(getSnapshotInfo(db)).toEqual({ date: today, count: 6, error: null });
  });

  it('asks nothing when the budget is already at the reserve', async () => {
    const client = fakeF({ remaining: 100 });
    const a = await run(client, market(SEVEN));
    expect(client.usageCalls).toBe(1);
    expect(client.asked).toEqual([]);
    expect(a).toMatchObject({ ended: 'reserve', calls: 0, left: 7 });
  });

  it('uses the one total when the account has no families', async () => {
    // No family header: the budget is usage's total less what the run spent.
    const client = fakeF({ remaining: 102, total: true, header: false });
    const a = await run(client, market(SEVEN));
    expect(client.financialsRemaining).toBeNull();
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);
    expect(a).toMatchObject({ ended: 'reserve', calls: 2, left: 1 });
  });

  it('trusts the newest Financials header over what usage said', async () => {
    const db = market(SEVEN);
    const client = fakeF({ remaining: 500 });
    // The header says another device spent most of the budget meanwhile.
    const fundamentals = client.fundamentals.bind(client);
    client.fundamentals = async (q) => {
      const p = await fundamentals(q);
      client.financialsRemaining = 100;
      return p;
    };
    const a = await run(client, db);
    expect(client.asked).toEqual([['G', 'F', 'E']]);
    expect(a.ended).toBe('reserve');
  });

  it('ignores a Financials header left from an earlier run', async () => {
    // One client serves every run: its header from an earlier run says 5,000, but usage now says 101.
    const client = fakeF({ remaining: 101 });
    client.financialsRemaining = 5000;
    const a = await run(client, market(SEVEN));
    expect(client.asked).toEqual([['G', 'F', 'E']]);
    expect(a).toMatchObject({ ended: 'reserve', calls: 1, left: 4 });

    // The same client, a second run: the header of the first run's call (100) is not this run's, so usage's 101 decides.
    ax = freshAx();
    const again = await run(client, market(SEVEN));
    expect(client.asked).toEqual([['G', 'F', 'E'], ['G', 'F', 'E']]);
    expect(again).toMatchObject({ ended: 'reserve', calls: 1 });
  });

  it('trusts no header while another caller spends calls on the shared client before its first answer', async () => {
    // A stale header of 5,000; usage says 101. Chart opens charge Market calls on the same client before every request of the run.
    const client = fakeF({ remaining: 101 });
    client.financialsRemaining = 5000;
    const a = await run(client, market(SEVEN), { wanted: () => {
      client.bump();
      return true;
    } });
    expect(client.asked).toEqual([['G', 'F', 'E']]);
    // The attempt counts this run's own answers, not the chart's calls.
    expect(a).toMatchObject({ ended: 'reserve', calls: 1, stocks: 3, left: 4 });
  });

  it('uses its own batch when the plan names no usable batch limit', async () => {
    for (const batchMax of [0, Number.NaN, Number.POSITIVE_INFINITY, -2]) {
      ax = freshAx();
      const client = fakeF({ batchMax });
      await run(client, market(SEVEN));
      expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B'], ['A']]);
    }
  });

  it('stops at the cap', async () => {
    const codes = Array.from({ length: 1300 }, (_, i) => `S${String(i).padStart(4, '0')}`);
    const db = market(Object.fromEntries(codes.map((c) => [c, 1e9])), [asOf]);
    const client = fakeF({ remaining: 5000 });
    const a = await run(client, db);
    const groups = Array.from({ length: FUNDAMENTALS_MAX_CALLS }, (_, i) => codes.slice(i * 3, i * 3 + 3));
    expect(client.asked).toEqual(groups);
    expect(a).toMatchObject({
      ended: 'cap', calls: 400, stocks: 1200, left: 100, message: 'stopped at 400 calls, 100 stocks still to read',
    });
    expect(Object.keys(readStamp() ?? {})).toHaveLength(1200);
  });

  it('counts refused requests toward the cap', async () => {
    // Every group is refused; alone, its first stock answers and the other two are refused (free): four requests, one charged.
    const codes = Array.from({ length: 1300 }, (_, i) => `S${String(i).padStart(4, '0')}`);
    const db = market(Object.fromEntries(codes.map((c) => [c, 1e9])), [asOf]);
    const client = fakeF({ remaining: 5000, answer: (asked) => {
      if (asked.length > 1 || codes.indexOf(asked[0]) % 3 !== 0) throw refused();
      return figures(asked);
    } });
    const a = await run(client, db);
    const expected = Array.from({ length: FUNDAMENTALS_MAX_CALLS / 4 }, (_, g) => {
      const group = codes.slice(g * 3, g * 3 + 3);
      return [group, [group[0]], [group[1]], [group[2]]];
    }).flat();
    expect(client.asked).toEqual(expected);
    expect(a).toMatchObject({ ended: 'cap', calls: 100, stocks: 100, left: 1000 });
  });

  it('asks a refused group one stock at a time and skips the unknown one for 30 days', async () => {
    const db = market({ A: 3e8, B: 2e8, C: 1e8 });
    const client = fakeF({ answer: (codes) => {
      if (codes.length > 1 || codes[0] === 'B') throw refused();
      return figures(codes);
    } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['A', 'B', 'C'], ['A'], ['B'], ['C']]);
    expect(listSnapshot(db, 'IDX').map((r) => r.code)).toEqual(['A', 'C']);
    expect(readStamp()).toEqual({ A: today, B: -addDaysYmd(today, 30), C: today });
    expect(a).toMatchObject({ ended: 'done', calls: 2, stocks: 2, left: 0, message: '2 calls, 2 stocks' });

    // The skipped stock is not asked again before its skip ends. (The classification was read again that day.)
    setStamp(ax, CLASSIFICATION_STAMP, addDaysYmd(today, 14));
    const again = fakeF();
    await runFundamentals({ client: again, db, ax, now: () => new Date(NOW.getTime() + 14 * 864e5), log: silent, wanted: () => true });
    expect(again.asked).toEqual([['A', 'C']]);
  });

  it('skips a lone stock refused once the run has had an answer, without asking it twice', async () => {
    const db = market({ A: 4e8, B: 3e8, C: 2e8, D: 1e8 });
    const client = fakeF({ answer: (codes) => {
      if (codes[0] === 'D') throw refused();
      return figures(codes);
    } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['A', 'B', 'C'], ['D']]);
    expect(readStamp()).toEqual({ ...stamped(['A', 'B', 'C']), D: -addDaysYmd(today, 30) });
    expect(a).toMatchObject({ ended: 'done', calls: 1, stocks: 3, left: 0 });
  });

  it('skips no stock when the very first request, a lone stock, is refused', async () => {
    const db = market({ A: 1e8 });
    const client = fakeF({ answer: () => { throw refused(); } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['A']]);
    expect(readStamp()).toBeNull();
    expect(a).toMatchObject({ ended: 'failed', calls: 0, stocks: 0, left: 1 });
    expect(a.message).toMatch(/refused the fundamentals request itself/);
    expect(getSnapshotInfo(db)?.error).toBe(a.message);
  });

  it('skips the stocks of a group refused alone once an earlier group of the run answered, and goes on', async () => {
    // The first group answered, so the request itself is fine: the refusals are about the stocks.
    const db = market(SEVEN);
    const client = fakeF({ answer: (codes, n) => {
      if (n === 1) return figures(codes);
      throw refused();
    } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B'], ['D'], ['C'], ['B'], ['A']]);
    const skipped = -addDaysYmd(today, 30);
    expect(readStamp()).toEqual({ ...stamped(['E', 'F', 'G']), D: skipped, C: skipped, B: skipped, A: skipped });
    expect(a).toMatchObject({ ended: 'done', calls: 1, stocks: 3, left: 0, message: '1 calls, 3 stocks' });
  });

  it('skips no stock and ends when the very first group and each of its stocks alone are refused', async () => {
    // A field Arthara no longer knows: every request is refused, whatever the stocks.
    const db = market(SEVEN);
    const client = fakeF({ answer: () => { throw refused(); } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['G'], ['F'], ['E']]);
    expect(readStamp()).toBeNull();
    expect(a).toMatchObject({ ended: 'failed', calls: 0, stocks: 0, left: 7 });
    expect(a.message).toMatch(/refused the fundamentals request itself/);
  });

  it('ends at once on a charged answer it cannot read, counting it, and stamps nothing', async () => {
    const db = market(SEVEN);
    const client = fakeF({ answer: () => { throw new ArtharaError('format', 'Arthara answered /v1/fundamentals/snapshot in an unexpected shape'); } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['G', 'F', 'E']]);
    expect(readStamp()).toBeNull();
    expect(listSnapshot(db, 'IDX')).toEqual([]);
    expect(a).toMatchObject({ ended: 'failed', calls: 1, stocks: 0, left: 7, message: 'Arthara answered /v1/fundamentals/snapshot in an unexpected shape' });
    expect(getSnapshotInfo(db)?.error).toBe(a.message);
  });

  it('ends on an unreadable answer to a lone stock of a refused group, counting it', async () => {
    const db = market(SEVEN);
    const client = fakeF({ answer: (codes) => {
      if (codes.length > 1) throw refused();
      throw new ArtharaError('format', 'Arthara answered /v1/fundamentals/snapshot in an unexpected shape');
    } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['G']]);
    expect(readStamp()).toBeNull();
    expect(a).toMatchObject({ ended: 'failed', calls: 1, stocks: 0, left: 7 });
  });

  it('counts an unreadable answer against the reserve', async () => {
    // 101 left: one request fits above the reserve; once it is counted, none does.
    const client = fakeF({ remaining: 101, header: false, answer: () => { throw new ArtharaError('format', 'unexpected shape'); } });
    const a = await run(client, market(SEVEN));
    expect(client.asked).toEqual([['G', 'F', 'E']]);
    expect(a).toMatchObject({ ended: 'failed', calls: 1 });
  });

  it('stores and stamps nothing of an answer that holds no row for any asked stock, and ends', async () => {
    const db = market(SEVEN);
    const client = fakeF({ answer: (codes, n) => (n === 1 ? figures(codes) : { ...figures([]), rows: [{ code: 'ZZZZ', field: SHARES, value: 1, currency: null }] }) });
    const a = await run(client, db);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);
    expect(readStamp()).toEqual(stamped(['E', 'F', 'G']));
    expect(listSnapshot(db, 'IDX').map((r) => r.code)).toEqual(['E', 'F', 'G']);
    expect(a).toMatchObject({ ended: 'failed', calls: 2, stocks: 3, left: 4 });
    expect(a.message).toMatch(/without figures/);
    expect(getSnapshotInfo(db)?.error).toBe(a.message);
  });

  it('ends on an empty answer to a lone stock too', async () => {
    const db = market(SEVEN);
    const client = fakeF({ answer: (codes) => {
      if (codes.length > 1) throw refused();
      return figures([]);
    } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['G']]);
    expect(readStamp()).toBeNull();
    expect(a).toMatchObject({ ended: 'failed', calls: 1, stocks: 0 });
    expect(a.message).toMatch(/without figures/);
  });

  it('stores and stamps an answer with rows for some of the asked stocks, null figures being a read', async () => {
    const db = market({ A: 3e8, B: 2e8, C: 1e8 });
    const client = fakeF({ answer: () => ({ ...figures(['A']), rows: [...figures(['A']).rows, { code: 'B', field: EPS, value: null, currency: 'IDR' }] }) });
    const a = await run(client, db);
    expect(client.asked).toEqual([['A', 'B', 'C']]);
    expect(readStamp()).toEqual(stamped(['A', 'B', 'C']));
    expect(listSnapshot(db, 'IDX').map((r) => [r.code, r.eps])).toEqual([['A', 5], ['B', null], ['C', null]]);
    expect(a).toMatchObject({ ended: 'done', calls: 1, stocks: 3, left: 0 });
  });

  it('does not trust a cached Financials header when an answer carries none', async () => {
    // The client holds 5,000 from earlier; this run's answers carry no header, and usage says 102.
    const client = fakeF({ remaining: 102, header: false });
    client.financialsRemaining = 5000;
    const a = await run(client, market(SEVEN));
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);
    expect(a).toMatchObject({ ended: 'reserve', calls: 2, left: 1 });
  });

  it('keeps the reserve while asking a refused group one stock at a time', async () => {
    const db = market({ A: 3e8, B: 2e8, C: 1e8, D: 5e7 });
    const client = fakeF({ remaining: 102, answer: (codes) => {
      if (codes.length > 1) throw refused();
      return figures(codes);
    } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['A', 'B', 'C'], ['A'], ['B']]);
    expect(readStamp()).toEqual(stamped(['A', 'B']));
    expect(a).toMatchObject({ ended: 'reserve', calls: 2, stocks: 2, left: 2 });
  });

  it('stops before the next request when it is no longer wanted', async () => {
    const db = market(SEVEN);
    const client = fakeF();
    const a = await run(client, db, { wanted: () => client.asked.length === 0 });
    expect(client.asked).toEqual([['G', 'F', 'E']]);
    expect(readStamp()).toEqual(stamped(['E', 'F', 'G']));
    expect(a).toMatchObject({ ended: 'stopped', calls: 1, stocks: 3, left: 4 });
    expect(getSnapshotInfo(db)).toEqual({ date: today, count: 3, error: a.message });
  });

  it('asks nothing when it is not wanted from the start', async () => {
    const client = fakeF();
    const db = market(SEVEN);
    const a = await run(client, db, { wanted: () => false });
    expect(client.usageCalls).toBe(0);
    expect(client.asked).toEqual([]);
    expect(a.ended).toBe('stopped');
    expect(getSnapshotInfo(db)).toBeNull();
    expect(lastFundamentalsAttempt(ax)).toEqual(a);
  });

  it('ends at once on an error that stops every later call', async () => {
    const db = market(SEVEN);
    const client = fakeF({ answer: (codes, n) => {
      if (n === 2) throw new ArtharaError('quota_exhausted', 'The Financials budget is used up', { status: 429, stop: true });
      return figures(codes);
    } });
    const a = await run(client, db);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);
    expect(readStamp()).toEqual(stamped(['E', 'F', 'G']));
    expect(a).toMatchObject({ ended: 'stopped', calls: 1, stocks: 3, left: 4, message: 'The Financials budget is used up' });
    expect(getSnapshotInfo(db)?.error).toBe('The Financials budget is used up');
  });

  it('ends on data_not_ready and on five failures in a row, stamping only what it stored', async () => {
    const db = market(SEVEN);
    const notReady = fakeF({ answer: (codes, n) => {
      if (n === 2) throw new ArtharaError('data_not_ready', 'Snapshot is being rebuilt', { status: 503 });
      return figures(codes);
    } });
    const a = await run(notReady, db);
    expect(notReady.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);
    expect(readStamp()).toEqual(stamped(['E', 'F', 'G']));
    expect(a).toMatchObject({ ended: 'failed', calls: 1, stocks: 3, left: 4 });
    expect(a.message).toMatch(/not published yet/);
    expect(getSnapshotInfo(db)?.error).toBe(a.message);

    // Eighteen due stocks, six groups: the first answers, the next five fail and end the run.
    ax = freshAx();
    const many = Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`S${String(i).padStart(2, '0')}`, 1e9 - i]));
    const db2 = market(many);
    const failing = fakeF({ answer: (codes, n) => {
      if (n === 1) return figures(codes);
      throw broken();
    } });
    const b = await run(failing, db2);
    const codes = Object.keys(many);
    expect(failing.asked).toEqual([0, 1, 2, 3, 4, 5].map((i) => codes.slice(i * 3, i * 3 + 3)));
    expect(readStamp()).toEqual(stamped(codes.slice(0, 3)));
    expect(b).toMatchObject({ ended: 'failed', calls: 1, stocks: 3, left: 15, message: 'Arthara answered 500' });
  });

  it('starts the count of failures again after a success', async () => {
    const many = Object.fromEntries(Array.from({ length: 27 }, (_, i) => [`S${String(i).padStart(2, '0')}`, 1e9 - i]));
    const db = market(many);
    // Four failures, a success, four failures: never five in a row.
    const client = fakeF({ answer: (codes, n) => {
      if (n === 5) return figures(codes);
      throw broken();
    } });
    const a = await run(client, db);
    const codes = Object.keys(many);
    expect(client.asked).toEqual(Array.from({ length: 9 }, (_, i) => codes.slice(i * 3, i * 3 + 3)));
    expect(readStamp()).toEqual(stamped(codes.slice(12, 15)));
    expect(a).toMatchObject({ ended: 'done', calls: 1, stocks: 3, left: 24 });
  });

  it('goes on where a stopped run ended and reads nothing twice', async () => {
    const db = market(SEVEN);
    const first = fakeF({ remaining: 102 });
    await run(first, db);
    expect(first.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);

    const second = fakeF();
    const a = await run(second, db);
    expect(second.asked).toEqual([['A']]);
    expect(readStamp()).toEqual(stamped(['A', 'B', 'C', 'D', 'E', 'F', 'G']));
    expect(listSnapshot(db, 'IDX')).toHaveLength(7);
    expect(a).toMatchObject({ ended: 'done', calls: 1, stocks: 1, left: 0 });

    // Fourteen days on, every stock is due again; one read thirteen days ago is not.
    setStamp(ax, FUNDAMENTALS_READ_STAMP, { ...readStamp(), A: addDaysYmd(today, 1) });
    setStamp(ax, CLASSIFICATION_STAMP, addDaysYmd(today, 14));
    const third = fakeF();
    await runFundamentals({ client: third, db, ax, now: () => new Date(NOW.getTime() + 14 * 864e5), log: silent, wanted: () => true });
    expect(third.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);
  });

  it('never throws', async () => {
    const db = market(SEVEN);
    const client = fakeF({ usage: () => Promise.reject(new ArtharaError('network', 'Arthara could not be reached', { stop: true })) });
    const a = await run(client, db);
    expect(client.asked).toEqual([]);
    expect(a).toMatchObject({ ended: 'stopped', calls: 0, message: 'Arthara could not be reached' });
    expect(lastFundamentalsAttempt(ax)).toEqual(a);

    const plain = fakeF({ usage: () => Promise.reject(new Error('boom')) });
    const b = await run(plain, db);
    expect(b).toMatchObject({ ended: 'failed', message: 'boom' });

    // A bug that is not Arthara's (not an ArtharaError) ends the run at once rather than burning requests.
    const buggy = fakeF({ answer: () => { throw new TypeError('bad'); } });
    const c = await run(buggy, db);
    expect(buggy.asked).toHaveLength(1);
    expect(c).toMatchObject({ ended: 'failed', message: 'bad' });

    // A store that cannot be written still leaves an attempt.
    const closed = openArtharaDb(':memory:');
    closed.close();
    const d = await runFundamentals({ client: fakeF(), db, ax: closed, now: () => NOW, log: silent, wanted: () => true });
    expect(d.ended).toBe('failed');
  });
});

describe('the IDX-IC classification with the fundamentals', () => {
  const cls = (code: string): ClassificationRow => ({
    code, status: 'active', sectorCode: 'A', sector: 'Energy', sectorId: null, subsectorCode: 'A1', subsector: 'Oil, Gas & Coal',
    subsectorId: null, industryCode: 'A12', industry: 'Coal', industryId: null, subIndustryCode: 'A121', subIndustry: 'Coal Production',
    subIndustryId: null,
  });
  /** Arthara's classification: one page of tickers and the Indonesian names. */
  const listing = {
    tickers: () => Promise.resolve({ rows: [cls('A'), cls('G')], meta: { asOf: null, cost: 1, nextCursor: null, from: null, to: null } }),
    sectorNames: () => Promise.resolve(new Map([['A', 'Energi']])),
  };
  /** The fewest Market requests that allow the classification: one more than the Arthara reserve and the classification's most. */
  const allows = (db: Db): number => readArtharaSettings(db).reserve + CLASSIFICATION_MAX_CALLS + 1;
  /** A new Arthara database: the classification was never read. */
  const noClassification = (): void => {
    ax = openArtharaDb(':memory:');
  };

  it('reads it once when it is missing and Market allows, before the fundamentals, without counting it', async () => {
    noClassification();
    const db = market(SEVEN);
    const client = fakeF({ ...listing, market: allows(db) });
    const a = await run(client, db);
    expect(client.listed).toEqual(['tickers', 'sectors']);
    expect(client.usageCalls).toBe(1);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B'], ['A']]);
    expect(listClassification(ax).map((r) => [r.code, r.sectorId])).toEqual([['A', 'Energi'], ['G', 'Energi']]);
    expect(getStamp(ax, CLASSIFICATION_STAMP)).toBe(today);
    // The run's calls are its fundamentals answers only.
    expect(a).toMatchObject({ ended: 'done', calls: 3, stocks: 7, left: 0, message: '3 calls, 7 stocks' });
  });

  it('keeps it out of the Financials budget', async () => {
    // 102 Financials left: two fundamentals requests fit above the reserve of 100, the classification's Market requests aside.
    noClassification();
    const db = market(SEVEN);
    const client = fakeF({ ...listing, market: allows(db), remaining: 102 });
    const a = await run(client, db);
    expect(client.listed).toEqual(['tickers', 'sectors']);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);
    expect(a).toMatchObject({ ended: 'reserve', calls: 2, left: 1 });
  });

  it('does not count as an answer of the run', async () => {
    // The very first fundamentals request, a lone stock, is refused: with no fundamentals answer, the request itself is in doubt.
    noClassification();
    const db = market({ A: 1e8 });
    const client = fakeF({ ...listing, market: allows(db), answer: () => { throw refused(); } });
    const a = await run(client, db);
    expect(client.listed).toEqual(['tickers', 'sectors']);
    expect(client.asked).toEqual([['A']]);
    expect(readStamp()).toBeNull();
    expect(a).toMatchObject({ ended: 'failed', calls: 0 });
    expect(a.message).toMatch(/refused the fundamentals request itself/);
  });

  it('does not read it when Market is at or under the Arthara reserve and its requests', async () => {
    noClassification();
    const db = market(SEVEN);
    const client = fakeF({ ...listing, market: allows(db) - 1 });
    const a = await run(client, db);
    expect(client.listed).toEqual([]);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B'], ['A']]);
    expect(a.ended).toBe('done');
    expect(listClassification(ax)).toEqual([]);
    expect(getStamp(ax, CLASSIFICATION_STAMP)).toBeNull();
  });

  it('does not read it on an idle run, nor on a run not wanted', async () => {
    noClassification();
    const db = market(SEVEN);
    setStamp(ax, FUNDAMENTALS_READ_STAMP, stamped(Object.keys(SEVEN)));
    const idle = fakeF({ ...listing });
    expect((await run(idle, db)).ended).toBe('idle');
    expect(idle.usageCalls).toBe(0);
    expect(idle.listed).toEqual([]);

    noClassification();
    const unwanted = fakeF({ ...listing });
    expect((await run(unwanted, db, { wanted: () => false })).ended).toBe('stopped');
    expect(unwanted.usageCalls).toBe(0);
    expect(unwanted.listed).toEqual([]);

    // Wanted at the start, no longer once usage answered: neither the classification nor the fundamentals are asked.
    noClassification();
    const late = fakeF({ ...listing });
    const a = await run(late, db, { wanted: () => late.usageCalls === 0 });
    expect(late.usageCalls).toBe(1);
    expect(late.listed).toEqual([]);
    expect(late.asked).toEqual([]);
    expect(a.ended).toBe('stopped');
  });

  it('goes on to the fundamentals when it fails', async () => {
    noClassification();
    const warned: unknown[] = [];
    const log: Log = { ...silent, warn: (...m: unknown[]) => warned.push(m) };
    const db = market(SEVEN);
    const client = fakeF({ market: allows(db), tickers: () => Promise.reject(broken()) });
    const a = await runFundamentals({ client, db, ax, now: () => NOW, log, wanted: () => true });
    expect(client.listed).toEqual(['tickers']);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B'], ['A']]);
    expect(a).toMatchObject({ ended: 'done', calls: 3, stocks: 7 });
    expect(getStamp(ax, CLASSIFICATION_STAMP)).toBeNull();
    expect(warned.length).toBeGreaterThan(0);
  });

  it('ends the run stopped, asking no fundamentals, on an error that stops every later call', async () => {
    noClassification();
    const db = market(SEVEN);
    const cooldown = new ArtharaError('cooldown', 'Arthara has paused this key', { status: 429, stop: true });
    const client = fakeF({ market: allows(db), tickers: () => Promise.reject(cooldown) });
    const a = await run(client, db);
    expect(client.listed).toEqual(['tickers']);
    expect(client.asked).toEqual([]);
    expect(a).toMatchObject({ ended: 'stopped', calls: 0, stocks: 0, left: 7, message: 'Arthara has paused this key' });

    // A stopping error of the names, which the classification itself survives, ends the run too.
    noClassification();
    const names = fakeF({ ...listing, market: allows(db), sectorNames: () => Promise.reject(cooldown) });
    const b = await run(names, db);
    expect(names.listed).toEqual(['tickers', 'sectors']);
    expect(names.asked).toEqual([]);
    expect(b).toMatchObject({ ended: 'stopped', calls: 0, message: 'Arthara has paused this key' });
  });

  it('is not read again by a later run while it is fresh', async () => {
    noClassification();
    const db = market(SEVEN);
    const first = fakeF({ ...listing, market: allows(db), remaining: 102 });
    await run(first, db);
    expect(first.listed).toEqual(['tickers', 'sectors']);
    expect(first.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);

    // The next sync: A is still due, and the classification was read today.
    const second = fakeF({ ...listing, market: allows(db) });
    const a = await run(second, db);
    expect(second.listed).toEqual([]);
    expect(second.asked).toEqual([['A']]);
    expect(a).toMatchObject({ ended: 'done', calls: 1 });
  });

  it('takes its requests from the Financials budget on an account with one total for every family', async () => {
    // One total of 104 and an Arthara reserve of 0: the classification spends 2 of it, so 102 are left for two fundamentals requests.
    noClassification();
    const db = market(SEVEN);
    writeArtharaSettings(db, { reserve: 0 });
    const client = fakeF({ ...listing, total: true, header: false, remaining: 104 });
    const a = await run(client, db);
    expect(client.listed).toEqual(['tickers', 'sectors']);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B']]);
    expect(a).toMatchObject({ ended: 'reserve', calls: 2, left: 1 });

    // With families, the same 104 Financials are the fundamentals' own: all three requests fit.
    noClassification();
    const families = fakeF({ ...listing, market: 104, header: false, remaining: 104 });
    const b = await run(families, db);
    expect(families.listed).toEqual(['tickers', 'sectors']);
    expect(families.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B'], ['A']]);
    expect(b).toMatchObject({ ended: 'done', calls: 3 });
  });

  it('goes on to the fundamentals when the plan refuses the classification alone (403)', async () => {
    noClassification();
    const db = market(SEVEN);
    const forbidden = new ArtharaError('forbidden', 'This plan does not include /v1/tickers', { status: 403, stop: true });
    const client = fakeF({ market: allows(db), tickers: () => Promise.reject(forbidden) });
    const a = await run(client, db);
    expect(client.listed).toEqual(['tickers']);
    expect(client.asked).toEqual([['G', 'F', 'E'], ['D', 'C', 'B'], ['A']]);
    expect(a).toMatchObject({ ended: 'done', calls: 3, stocks: 7 });

    // A bad key (401) is another matter: every later call would be refused too.
    noClassification();
    const badKey = new ArtharaError('invalid_key', 'The key is not valid', { status: 401, stop: true });
    const refusedKey = fakeF({ market: allows(db), tickers: () => Promise.reject(badKey) });
    const b = await run(refusedKey, db);
    expect(refusedKey.listed).toEqual(['tickers']);
    expect(refusedKey.asked).toEqual([]);
    expect(b).toMatchObject({ ended: 'stopped', message: 'The key is not valid' });
  });
});

describe('fundamentals source and view', () => {
  it('reads prices until arthara is written', () => {
    const db = openDb(':memory:');
    expect(readFundamentalsSource(db)).toBe('prices');
    writeFundamentalsSource(db, 'arthara');
    expect(readFundamentalsSource(db)).toBe('arthara');
  });

  it('shows the cost of a refresh and what is stored, without a request', async () => {
    const db = market(SEVEN);
    writeFundamentalsSource(db, 'arthara');
    expect(fundamentalsView({ db, ax, batch: 3, now: NOW, resetsAt: null }))
      .toEqual({ source: 'arthara', perRefresh: 3, dueCalls: 3, monthly: 6, toReset: null, stored: 0, lastAttempt: null });
    // A and C read, B skipped, D to G due: two requests at the next run. GONE left the universe: not counted as read.
    setStamp(ax, FUNDAMENTALS_READ_STAMP, { A: today, B: -addDaysYmd(today, 30), C: addDaysYmd(today, -3), GONE: today });
    await run(fakeF({ remaining: 100 }), db);
    const view = fundamentalsView({ db, ax, batch: 3, now: NOW, resetsAt: null });
    expect(view.stored).toBe(2);
    expect(view.dueCalls).toBe(2);
    expect(view.lastAttempt).toEqual(getStamp(ax, FUNDAMENTALS_ATTEMPT_STAMP));
    // One stock a request: four due now; C read three days ago is due again eleven days on, A fourteen days on.
    expect(fundamentalsView({ db, ax, batch: 1, now: NOW, resetsAt: null }).dueCalls).toBe(4);
    expect(fundamentalsView({ db, ax, batch: 1, now: new Date(NOW.getTime() + 13 * 864e5), resetsAt: null }).dueCalls).toBe(5);
    expect(fundamentalsView({ db, ax, batch: 1, now: new Date(NOW.getTime() + 14 * 864e5), resetsAt: null }).dueCalls).toBe(6);
  });

  it('counts the requests of every read due until the reset, stock by stock, what is due now included', () => {
    const db = market(SEVEN);
    const view = (resetsAt: string | null, batch = 1) => fundamentalsView({ db, ax, batch, now: NOW, resetsAt }).toReset;
    // RESETS is 16 Dec, 15:58 WIB: a stock never read is due on 16 Nov, 30 Nov and 14 Dec.
    expect(view(RESETS)).toBe(21);
    expect(view(RESETS, 3)).toBe(7);
    setStamp(ax, FUNDAMENTALS_READ_STAMP, {
      A: 20261110, // mid-cycle: 24 Nov, 8 Dec
      B: -20261201, // skipped until 1 Dec: 1 Dec, 15 Dec
      C: -20261216, // skipped until the reset day: none
      D: today, // read today: 30 Nov, 14 Dec
      E: 20261102, // due now: 16 Nov, 30 Nov, 14 Dec
    });
    expect(view(RESETS)).toBe(2 + 2 + 0 + 2 + 3 + 3 + 3);
    // Day 14 of a cycle, 16 days to the reset: everything read on day 0 is due now and once more, 2 reads each, not 3.
    setStamp(ax, FUNDAMENTALS_READ_STAMP, stamped(Object.keys(SEVEN), 20261102));
    expect(fundamentalsView({ db, ax, batch: 3, now: NOW, resetsAt: '2026-12-02T08:58:32Z' })).toMatchObject({ dueCalls: 3, toReset: 5 });
    // The reset date is not known, or already passed.
    expect(view(null)).toBeNull();
    expect(view('soon')).toBeNull();
    expect(view('2026-11-16T00:00:00Z')).toBe(0);
  });
});
