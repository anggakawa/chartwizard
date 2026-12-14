import { beforeEach, describe, expect, it } from 'vitest';
import {
  BROKER_NAMES_STAMP, brokerSource, collectBackward, collectForward, ensureBrokerNames, ensureClassification, flowSource, type CollectDeps,
} from '../../../src/main/arthara/collect';
import {
  ArtharaError, createArtharaClient, type ArtharaClient, type ArtharaPage, type BrokerName, type BrokerRow, type FlowExactRow,
} from '../../../src/main/arthara/client';
import { fakeArthara, fixture } from '../../helpers/fake-arthara';
import {
  brokerRange, CLASSIFICATION_STAMP, flowExactRange, getCoverage, getStamp, listClassification, openArtharaDb, replaceBrokerNames,
  replaceClassification, setStamp, storeBrokerPage, storeFlowPage, type ClassificationRow,
} from '../../../src/main/db/arthara';
import { FLOW_FIRST_FROM } from '../../../src/shared/arthara';
import type { Db } from '../../../src/main/db/open';
import type { Log } from '../../../src/main/log';

type Ask = { codes: readonly string[]; from: number; to: number; cursor?: string };

const row = (code: string, date: number, broker = 'YP'): BrokerRow => ({
  code, date, broker, desk: 0, buyVol: 100, buyVal: 10000, sellVol: 50, sellVal: 5000,
});
const page = (rows: BrokerRow[], o: { nextCursor?: string | null; from?: number | null; to?: number | null } = {}): ArtharaPage<BrokerRow> => ({
  rows, meta: { asOf: 20261113, cost: 1, nextCursor: o.nextCursor ?? null, from: o.from ?? null, to: o.to ?? null },
});

/** A client whose broker summary answers each call with `answer`, recording what it was asked. */
function fake(answer: (q: Ask, n: number) => ArtharaPage<BrokerRow> | Promise<ArtharaPage<BrokerRow>>) {
  const asked: Ask[] = [];
  let calls = 0;
  const client: ArtharaClient = {
    usage: () => Promise.reject(new Error('not used')),
    eodStatus: () => Promise.reject(new Error('not used')),
    brokerNames: () => Promise.reject(new Error('not used')),
    tickers: () => Promise.reject(new Error('not used')),
    sectorNames: () => Promise.reject(new Error('not used')),
    fundamentals: () => Promise.reject(new Error('not used')),
    foreignFlow: () => Promise.reject(new Error('not used')),
    async brokerSummary(q) {
      asked.push({ ...q, codes: [...q.codes] });
      const p = await answer(q, asked.length);
      calls++;
      return p;
    },
    get calls() {
      return calls;
    },
    marketRemaining: null,
    financialsRemaining: null,
  };
  return { client, asked };
}

const silent: Log = { info() {}, warn() {}, error() {} };

let ax: Db;
beforeEach(() => {
  ax = openArtharaDb(':memory:');
});

describe('collectForward', () => {
  it('stores a single page and covers the whole window', async () => {
    const { client, asked } = fake((q) => page([row('A', 20261110), row('A', 20261113)], { from: q.from, to: q.to }));
    const d: CollectDeps = { client, ax };
    await expect(collectForward(brokerSource(d), ['A', 'B'], 20261110, 20261113, () => true)).resolves.toBe('complete');
    expect(asked).toEqual([{ codes: ['A', 'B'], from: 20261110, to: 20261113 }]);
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: 20261110, through: 20261113 });
    expect(getCoverage(ax, 'brokers', 'B')).toMatchObject({ first: 20261110, through: 20261113 });
    expect(brokerRange(ax, 'A', 20261110, 20261113)).toHaveLength(2);
    expect(brokerRange(ax, 'B', 20261110, 20261113)).toHaveLength(0);
  });

  it('follows the cursor, moving through to the newest date of each page', async () => {
    let afterPage1: number | null | undefined;
    const { client, asked } = fake((q, n) => {
      if (n === 1) return page([row('A', 20261110), row('A', 20261111)], { nextCursor: 'c1', from: q.from, to: q.to });
      afterPage1 = getCoverage(ax, 'brokers', 'A')?.through;
      return page([row('A', 20261112)], { from: q.from, to: q.to });
    });
    await expect(collectForward(brokerSource({ client, ax }), ['A'], 20261110, 20261113, () => true)).resolves.toBe('complete');
    expect(afterPage1).toBe(20261111);
    expect(getCoverage(ax, 'brokers', 'A')?.through).toBe(20261113);
    expect(asked[1]).toEqual({ codes: ['A'], from: 20261110, to: 20261113, cursor: 'c1' });
    expect(asked[0].cursor).toBeUndefined();
  });

  it('moves every code of the batch through the session a real first page holds', async () => {
    // The real page: Arthara cut it after one whole session (2026-11-11) for all three tickers.
    const a = fakeArthara();
    a.reply({ body: fixture('broker-summary-page1-2026-11-11') });
    const real = createArtharaClient({ key: 'ak_test', userAgent: 'Chartwizard/9.9.9', fetch: a.fetch, sleep: a.sleep, now: a.now });
    const page1 = await real.brokerSummary({ codes: ['BBCA', 'MAPI', 'WIFI'], from: 20261111, to: 20261113 });
    const codes = ['BBCA', 'MAPI', 'WIFI'];
    let afterPage1: (number | null | undefined)[] = [];
    const { client } = fake((q, n) => {
      if (n === 1) return page1;
      afterPage1 = codes.map((code) => getCoverage(ax, 'brokers', code)?.through);
      return page(codes.flatMap((code) => [row(code, 20261112), row(code, 20261113)]), { from: 20261111, to: 20261113 });
    });
    await expect(collectForward(brokerSource({ client, ax }), codes, 20261111, 20261113, () => true)).resolves.toBe('complete');
    expect(afterPage1).toEqual([20261111, 20261111, 20261111]);
    expect(codes.map((code) => getCoverage(ax, 'brokers', code)?.through)).toEqual([20261113, 20261113, 20261113]);
    expect(brokerRange(ax, 'MAPI', 20261111, 20261111)).toHaveLength(28);
  });

  it('takes first from meta.from on a first fetch', async () => {
    const { client } = fake(() => page([row('A', 20231117)], { from: 20231117, to: 20261113 }));
    await collectForward(brokerSource({ client, ax }), ['A'], 20231116, 20261113, () => true);
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: 20231117, through: 20261113 });
  });

  it('keeps the first of a stock that has coverage', async () => {
    storeBrokerPage(ax, [], [{ code: 'A', first: 20261102, through: 20261109 }]);
    const { client } = fake((q) => page([row('A', 20261110)], { from: q.from, to: q.to }));
    await collectForward(brokerSource({ client, ax }), ['A'], 20261110, 20261113, () => true);
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: 20261102, through: 20261113 });
  });

  it('stops between pages when it may not call, keeping what it stored', async () => {
    const { client, asked } = fake((q) => page([row('A', 20261110), row('A', 20261111)], { nextCursor: 'c1', from: q.from, to: q.to }));
    let may = 1;
    await expect(collectForward(brokerSource({ client, ax }), ['A'], 20261110, 20261113, () => may-- > 0)).resolves.toBe('cut');
    expect(asked).toHaveLength(1);
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: 20261110, through: 20261111 });
    expect(brokerRange(ax, 'A', 20261110, 20261113)).toHaveLength(2);
  });

  it('makes no call when it may not call at all', async () => {
    const { client, asked } = fake((q) => page([], { from: q.from, to: q.to }));
    await expect(collectForward(brokerSource({ client, ax }), ['A'], 20261110, 20261113, () => false)).resolves.toBe('cut');
    expect(asked).toHaveLength(0);
    expect(getCoverage(ax, 'brokers', 'A')).toBeNull();
  });

  it('lets an error through, keeping the pages before it', async () => {
    const { client } = fake((q, n) => {
      if (n === 2) throw new Error('boom');
      return page([row('A', 20261110)], { nextCursor: 'c1', from: q.from, to: q.to });
    });
    await expect(collectForward(brokerSource({ client, ax }), ['A'], 20261110, 20261113, () => true)).rejects.toThrow('boom');
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: 20261110, through: 20261110 });
  });
});

describe('collectForward on foreign flow', () => {
  const flow = (code: string, date: number, buy = 100, sell = 50): FlowExactRow => ({ code, date, buyVal: buy, sellVal: sell });
  const flowPage = (rows: FlowExactRow[], o: { nextCursor?: string | null; from?: number | null } = {}): ArtharaPage<FlowExactRow> => ({
    rows, meta: { asOf: 20261113, cost: 1, nextCursor: o.nextCursor ?? null, from: o.from ?? null, to: null },
  });
  /** A client whose foreign flow answers each call with `answer`. */
  function flowClient(answer: (q: Ask, n: number) => ArtharaPage<FlowExactRow>) {
    const { client } = fake(() => page([]));
    let n = 0;
    client.foreignFlow = (q) => Promise.resolve(answer(q, ++n));
    return client;
  }

  it('collects flow forward: zero rows are not stored and still covered', async () => {
    const a = fakeArthara();
    a.reply({ body: fixture('foreign-flow-example') });
    const real = createArtharaClient({ key: 'ak_test', userAgent: 'Chartwizard/9.9.9', fetch: a.fetch, sleep: a.sleep, now: a.now });
    await expect(collectForward(flowSource({ client: real, ax }), ['BBCA', 'MAPI'], 20171229, 20261029, () => true)).resolves.toBe('complete');
    expect(flowExactRange(ax, 'BBCA', 0)).toHaveLength(3);
    expect(flowExactRange(ax, 'MAPI', 0)).toEqual([]);
    expect(getCoverage(ax, 'flow', 'MAPI')).toMatchObject({ first: 20261027, through: 20261029 });
    expect(getCoverage(ax, 'brokers', 'MAPI')).toBeNull();
  });

  it('follows a flow cursor, moving through to the newest date of each page', async () => {
    let afterPage1: number | null | undefined;
    const client = flowClient((q, n) => {
      if (n === 1) return flowPage([flow('A', 20261110), flow('A', 20261111)], { nextCursor: 'c1', from: q.from });
      afterPage1 = getCoverage(ax, 'flow', 'A')?.through;
      return flowPage([flow('A', 20261112)], { from: q.from });
    });
    await expect(collectForward(flowSource({ client, ax }), ['A'], 20261110, 20261113, () => true)).resolves.toBe('complete');
    expect(afterPage1).toBe(20261111);
    expect(getCoverage(ax, 'flow', 'A')).toMatchObject({ first: 20261110, through: 20261113 });
    expect(flowExactRange(ax, 'A', 0).map((r) => r.date)).toEqual([20261110, 20261111, 20261112]);
  });

  it('a page of only zero rows still moves through to its newest date', async () => {
    let afterPage1: (number | null | undefined)[] = [];
    const client = flowClient((q, n) => {
      if (n === 1) return flowPage([flow('A', 20261110, 0, 0), flow('B', 20261111, 0, 0)], { nextCursor: 'c1', from: q.from });
      afterPage1 = ['A', 'B'].map((code) => getCoverage(ax, 'flow', code)?.through);
      return flowPage([], { from: q.from });
    });
    await collectForward(flowSource({ client, ax }), ['A', 'B'], 20261110, 20261113, () => true);
    expect(afterPage1).toEqual([20261111, 20261111]);
    expect(flowExactRange(ax, 'A', 0)).toEqual([]);
    expect(flowExactRange(ax, 'B', 0)).toEqual([]);
    expect(getCoverage(ax, 'flow', 'A')).toMatchObject({ first: 20261110, through: 20261113 });
  });

  it('a first fetch whose answer has no meta.from stores no row and no coverage, and rejects with format', async () => {
    storeFlowPage(ax, [], [{ code: 'A', first: 20261102, through: 20261109 }]);       // A is covered, B has never been fetched
    const client = flowClient(() => flowPage([flow('A', 20261110), flow('B', 20261110)]));
    const err: unknown = await collectForward(flowSource({ client, ax }), ['A', 'B'], FLOW_FIRST_FROM, 20261113, () => true).catch((e) => e);
    expect(err).toBeInstanceOf(ArtharaError);
    expect(err).toMatchObject({ code: 'format', stop: false });
    expect(flowExactRange(ax, 'A', 0)).toEqual([]);
    expect(flowExactRange(ax, 'B', 0)).toEqual([]);
    expect(getCoverage(ax, 'flow', 'A')).toMatchObject({ first: 20261102, through: 20261109 });
    expect(getCoverage(ax, 'flow', 'B')).toBeNull();
  });

  it('a fetch for codes that all have coverage keeps their first without meta.from', async () => {
    storeFlowPage(ax, [], [{ code: 'A', first: 20261102, through: 20261109 }]);
    const client = flowClient(() => flowPage([flow('A', 20261110)]));
    await expect(collectForward(flowSource({ client, ax }), ['A'], 20261110, 20261113, () => true)).resolves.toBe('complete');
    expect(getCoverage(ax, 'flow', 'A')).toMatchObject({ first: 20261102, through: 20261113 });
    expect(flowExactRange(ax, 'A', 0)).toHaveLength(1);
  });
});

describe('collectBackward', () => {
  beforeEach(() => {
    storeBrokerPage(ax, [row('A', 20261110)], [{ code: 'A', first: 20261110, through: 20261113 }]);
  });

  it('moves first only after the last page', async () => {
    let firstAfterPage1: number | null | undefined;
    let rowsAfterPage1 = 0;
    const { client, asked } = fake((q, n) => {
      if (n === 1) return page([row('A', 20261102), row('A', 20261103)], { nextCursor: 'c1', from: 20261102, to: 20261109 });
      firstAfterPage1 = getCoverage(ax, 'brokers', 'A')?.first;
      rowsAfterPage1 = brokerRange(ax, 'A', 20261102, 20261103).length;
      return page([row('A', 20261109)], { from: 20261102, to: 20261109 });
    });
    await expect(collectBackward(brokerSource({ client, ax }), 'A', 20261102, 20261109, () => true)).resolves.toBe('complete');
    expect(firstAfterPage1).toBe(20261110);
    expect(rowsAfterPage1).toBe(2);
    expect(asked.map((a) => a.codes)).toEqual([['A'], ['A']]);
    expect(asked[1].cursor).toBe('c1');
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: 20261102, through: 20261113, atFloor: false });
  });

  it('marks the floor when Arthara cut the window', async () => {
    storeBrokerPage(ax, [], [{ code: 'B', first: 20231201, through: 20261113 }]);
    const { client } = fake(() => page([row('B', 20231117)], { from: 20231117, to: 20231130 }));
    await collectBackward(brokerSource({ client, ax }), 'B', 20231101, 20231130, () => true);
    expect(getCoverage(ax, 'brokers', 'B')).toMatchObject({ first: 20231117, through: 20261113, atFloor: true });
  });

  it('cut short leaves first where it was', async () => {
    const { client } = fake(() => page([row('A', 20261102)], { nextCursor: 'c1', from: 20261102, to: 20261109 }));
    let may = 1;
    await expect(collectBackward(brokerSource({ client, ax }), 'A', 20261102, 20261109, () => may-- > 0)).resolves.toBe('cut');
    expect(getCoverage(ax, 'brokers', 'A')).toMatchObject({ first: 20261110, through: 20261113, atFloor: false });
    expect(brokerRange(ax, 'A', 20261102, 20261102)).toHaveLength(1);
  });
});

describe('ensureBrokerNames', () => {
  const names: BrokerName[] = [{ code: 'YP', name: 'Mirae Asset Sekuritas Indonesia', shortName: 'Mirae', active: true }];
  const at = new Date('2026-11-16T13:00:00Z'); // 20:00 WIB, Mon 16 Nov

  function namesClient(answer: () => Promise<BrokerName[]>) {
    const { client } = fake(() => page([]));
    let asked = 0;
    client.brokerNames = () => {
      asked++;
      return answer();
    };
    return { client, asked: () => asked };
  }

  it('reads the names when the stamp is absent, and stamps the WIB date', async () => {
    const c = namesClient(() => Promise.resolve(names));
    await ensureBrokerNames({ client: c.client, ax }, at, silent);
    expect(c.asked()).toBe(1);
    expect(ax.prepare('SELECT code, short_name FROM brokers').all()).toEqual([{ code: 'YP', short_name: 'Mirae' }]);
    expect(getStamp(ax, BROKER_NAMES_STAMP)).toBe(20261116);
  });

  it('does not read them again within 30 days, and does after', async () => {
    const c = namesClient(() => Promise.resolve(names));
    setStamp(ax, BROKER_NAMES_STAMP, 20261017); // 30 days before
    await ensureBrokerNames({ client: c.client, ax }, at, silent);
    expect(c.asked()).toBe(0);
    setStamp(ax, BROKER_NAMES_STAMP, 20261016); // 31 days before
    await ensureBrokerNames({ client: c.client, ax }, at, silent);
    expect(c.asked()).toBe(1);
  });

  it('keeps the names but stamps the date when the list comes back empty, so it is not asked again on the next fetch', async () => {
    replaceBrokerNames(ax, names);
    const c = namesClient(() => Promise.resolve([]));
    await ensureBrokerNames({ client: c.client, ax }, at, silent);
    expect(getStamp(ax, BROKER_NAMES_STAMP)).toBe(20261116);
    expect(ax.prepare('SELECT code FROM brokers').pluck().all()).toEqual(['YP']);
    await ensureBrokerNames({ client: c.client, ax }, at, silent);
    expect(c.asked()).toBe(1);
  });

  it('never throws, logs and leaves the stamp', async () => {
    const warned: string[] = [];
    const log: Log = { ...silent, warn: (m) => void warned.push(m) };
    const c = namesClient(() => Promise.reject(new Error('down')));
    await expect(ensureBrokerNames({ client: c.client, ax }, at, log)).resolves.toBeUndefined();
    expect(getStamp(ax, BROKER_NAMES_STAMP)).toBeNull();
    expect(warned).toHaveLength(1);
  });
});

describe('ensureClassification', () => {
  const at = new Date('2026-11-16T13:00:00Z'); // 20:00 WIB, Mon 16 Nov
  const cls = (code: string, sectorCode = 'A'): ClassificationRow => ({
    code, status: 'active', sectorCode, sector: 'Energy', sectorId: null, subsectorCode: `${sectorCode}1`, subsector: 'Oil, Gas & Coal',
    subsectorId: null, industryCode: `${sectorCode}12`, industry: 'Coal', industryId: null, subIndustryCode: `${sectorCode}121`,
    subIndustry: 'Coal Production', subIndustryId: null,
  });
  const tpage = (rows: ClassificationRow[], nextCursor: string | null = null): ArtharaPage<ClassificationRow> =>
    ({ rows, meta: { asOf: null, cost: 1, nextCursor, from: null, to: null } });

  /** A client whose tickers answers by cursor (`''` for the first page) and whose sector names come from `names`. */
  function clsClient(pages: Record<string, () => Promise<ArtharaPage<ClassificationRow>>>, names: () => Promise<Map<string, string>> =
    () => Promise.resolve(new Map([['A', 'Energi']]))) {
    const { client } = fake(() => page([]));
    const n = { tickers: 0, names: 0 };
    client.tickers = (q) => {
      n.tickers++;
      return pages[q.cursor ?? ''] ? pages[q.cursor ?? '']() : Promise.reject(new Error(`no page ${q.cursor}`));
    };
    client.sectorNames = () => {
      n.names++;
      return names();
    };
    return { client, n };
  }

  it('reads every page and the names when the stamp is absent', async () => {
    const c = clsClient({ '': () => Promise.resolve(tpage([cls('AADI')], 'c2')), c2: () => Promise.resolve(tpage([cls('BBCA')])) });
    await ensureClassification({ client: c.client, ax }, at, silent);
    expect(listClassification(ax).map((r) => r.code)).toEqual(['AADI', 'BBCA']);
    expect(listClassification(ax)[0].sectorId).toBe('Energi');
    expect(getStamp(ax, CLASSIFICATION_STAMP)).toBe(20261116);
    expect(c.n).toEqual({ tickers: 2, names: 1 });
  });

  it('skips when the stamp is 6 days old and reads when it is 7', async () => {
    const c = clsClient({ '': () => Promise.resolve(tpage([cls('AADI')])) });
    setStamp(ax, CLASSIFICATION_STAMP, 20261110);
    await ensureClassification({ client: c.client, ax }, at, silent);
    expect(c.n.tickers).toBe(0);
    setStamp(ax, CLASSIFICATION_STAMP, 20261109);
    await ensureClassification({ client: c.client, ax }, at, silent);
    expect(c.n.tickers).toBe(1);
  });

  it('writes nothing when a third page would be needed', async () => {
    replaceClassification(ax, [cls('OLD')]);
    const c = clsClient({ '': () => Promise.resolve(tpage([cls('AADI')], 'c2')), c2: () => Promise.resolve(tpage([cls('BBCA')], 'c3')) });
    await expect(ensureClassification({ client: c.client, ax }, at, silent)).resolves.toBeUndefined();
    expect(listClassification(ax).map((r) => r.code)).toEqual(['OLD']);
    expect(getStamp(ax, CLASSIFICATION_STAMP)).toBeNull();
    expect(c.n.tickers).toBe(2);
  });

  it('writes nothing when a page fails', async () => {
    replaceClassification(ax, [cls('OLD')]);
    const c = clsClient({
      '': () => Promise.resolve(tpage([cls('AADI')], 'c2')),
      c2: () => Promise.reject(new ArtharaError('internal_error', 'down', { status: 500 })),
    });
    await expect(ensureClassification({ client: c.client, ax }, at, silent)).resolves.toBeUndefined();
    expect(listClassification(ax).map((r) => r.code)).toEqual(['OLD']);
    expect(getStamp(ax, CLASSIFICATION_STAMP)).toBeNull();
  });

  it('a failed names call still writes the tickers', async () => {
    const c = clsClient({ '': () => Promise.resolve(tpage([cls('AADI')])) }, () => Promise.reject(new Error('down')));
    await ensureClassification({ client: c.client, ax }, at, silent);
    expect(listClassification(ax)).toEqual([cls('AADI')]);
    expect(getStamp(ax, CLASSIFICATION_STAMP)).toBe(20261116);
  });

  it("the add-on's client is never asked for the names, which its plan refuses; the stored ones stay, and nothing is warned", async () => {
    replaceClassification(ax, [{ ...cls('OLD'), sectorId: 'Energi', subsectorId: 'Minyak', industryId: null, subIndustryId: null }]);
    const c = clsClient({ '': () => Promise.resolve(tpage([cls('AADI')])) }, () => Promise.reject(new Error('refused')));
    const warned: string[] = [];
    const log: Log = { info() {}, warn: (m: string) => { warned.push(m); }, error() {} };
    await ensureClassification({ client: Object.assign(c.client, { unmetered: true as const }), ax }, at, log);
    expect(c.n.names).toBe(0);
    expect(warned).toEqual([]);
    expect(listClassification(ax)).toEqual([{ ...cls('AADI'), sectorId: 'Energi', subsectorId: 'Minyak' }]);
    expect(getStamp(ax, CLASSIFICATION_STAMP)).toBe(20261116);
  });

  it('an empty first page keeps the table and sets the stamp', async () => {
    replaceClassification(ax, [cls('OLD')]);
    const c = clsClient({ '': () => Promise.resolve(tpage([])) });
    await ensureClassification({ client: c.client, ax }, at, silent);
    expect(listClassification(ax).map((r) => r.code)).toEqual(['OLD']);
    expect(getStamp(ax, CLASSIFICATION_STAMP)).toBe(20261116);
  });
});
