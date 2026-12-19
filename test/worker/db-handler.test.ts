import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDb } from '../../src/main/db/open';
import { openIntradayStoreDb } from '../../src/main/db/intraday-store';
import { getBars, upsertBars } from '../../src/main/db/bars';
import { liveFor } from '../../src/main/db/live';
import { listPatterns } from '../../src/main/db/patterns';
import { getSyncState, recordFullFetch } from '../../src/main/db/sync-state';
import { upsertSymbols } from '../../src/main/db/tickers';
import { createDbWorkerClient, type DbWorkerPort } from '../../src/main/db-worker-client';
import { createWorkerClient, type WorkerPort } from '../../src/main/worker-client';
import { commitRescanBatch, createDbWorkerHandler } from '../../src/worker/db-handler';
import type { FromDbWorker, ToDbWorker } from '../../src/worker/db-protocol';
import { createWorkerHandler } from '../../src/worker/handler';
import type { FromWorker, ToWorker } from '../../src/worker/protocol';
import { INDEX_CODE } from '../../src/shared/data-types';

const noopLog = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function inProcessDbPort(handle: (m: ToDbWorker) => void, setPost: (post: (m: FromDbWorker) => void) => void): DbWorkerPort {
  let onMsg: ((m: FromDbWorker) => void) | null = null;
  setPost(m => { onMsg?.(m); });
  return {
    post: m => handle(m),
    onMessage: cb => { onMsg = cb; },
    onExit: () => {},
    kill: () => {},
  };
}

function inProcessWorkerPort(handle: (m: ToWorker) => void, setPost: (post: (m: FromWorker) => void) => void): WorkerPort {
  let onMsg: ((m: FromWorker) => void) | null = null;
  setPost(m => { onMsg?.(m); });
  return {
    post: m => handle(m),
    onMessage: cb => { onMsg = cb; },
    onExit: () => {},
    kill: () => {},
  };
}

const sampleHit = {
  kind: 'classic' as const,
  name: 'Double Bottom',
  bias: 'bullish' as const,
  status: 'confirmed' as const,
  startIdx: 0,
  endIdx: 2,
  score: 80,
  points: [],
  lines: [],
  notes: [],
};

describe('DB & Sync worker handler + dual-worker routing', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('commitRescanBatch commits matching items and skips stale sync/live states', () => {
    const db = openDb(':memory:');
    upsertSymbols(db, [
      { code: 'BBCA', name: 'BCA', type: 'Common Stock', isin: null },
      { code: 'TLKM', name: 'Telkom', type: 'Common Stock', isin: null },
    ], '2025-01-01T00:00:00Z');
    recordFullFetch(db, 'BBCA', { firstDate: 20250101, lastDate: 20250103, atIso: '2025-01-03T00:00:00Z' });
    recordFullFetch(db, 'TLKM', { firstDate: 20250101, lastDate: 20250103, atIso: '2025-01-03T00:00:00Z' });

    const stored = commitRescanBatch(db, [
      {
        code: 'BBCA', tf: 'D', engineVersion: 'v1', computedThrough: 20250103,
        barDates: [20250101, 20250102, 20250103], hits: [sampleHit],
        expectedLastDate: 20250103, expectedLastFullFetch: '2025-01-03T00:00:00Z', expectedLiveAsOf: null,
      },
      {
        code: 'TLKM', tf: 'D', engineVersion: 'v1', computedThrough: 20250102,
        barDates: [20250101, 20250102], hits: [sampleHit],
        expectedLastDate: 20250102, expectedLastFullFetch: '2025-01-03T00:00:00Z', expectedLiveAsOf: null,
      },
    ]);

    expect(stored).toBe(1);
    const pats = listPatterns(db, 'D', 'v1');
    expect(pats.map(p => p.code)).toEqual(['BBCA']);
    db.close();
  });

  it('routes sync, backup, db check, and intraday store operations through DbWorkerClient', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'idx-db-worker-'));
    dirs.push(dir);
    const dbFile = join(dir, 'market.sqlite');
    const intradayFile = join(dir, 'intraday.sqlite');
    const db = openDb(dbFile);
    const intradayDb = openIntradayStoreDb(intradayFile);
    try {
      upsertSymbols(db, [{ code: 'BBCA', name: 'BCA', type: 'Common Stock', isin: null }], '2025-01-01T00:00:00Z');

      let postFn: (m: FromDbWorker) => void = () => {};
      const handle = createDbWorkerHandler({ db, intradayDb }, m => postFn(m));
      const client = createDbWorkerClient(() => inProcessDbPort(handle, p => { postFn = p; }), noopLog);

      await client.syncBulkDay({
        day: 20250102,
        actions: [],
        wakeCodes: [],
        bars: [
          { code: 'BBCA', date: 20250102, open: 9000, high: 9100, low: 8950, close: 9050, adjClose: 9050, volume: 1000, suspect: false },
          { code: INDEX_CODE, date: 20250102, open: 7000, high: 7050, low: 6990, close: 7020, adjClose: 7020, volume: 5000, suspect: false },
        ],
        writtenCodes: ['BBCA'],
        refetchCodes: [],
      });
      expect(getBars(db, 'BBCA', { adjusted: false })).toHaveLength(1);
      expect(getSyncState(db, 'BBCA')?.lastDate).toBe(20250102);

      await client.syncReplaceLiveBars([
        { code: 'BBCA', date: 20250103, open: 9050, high: 9200, low: 9000, close: 9150, adjClose: 9150, volume: 500, asOf: 1735876800 },
      ]);
      expect(liveFor(db, 'BBCA')).toEqual({ date: 20250103, asOf: 1735876800 });

      const backupFile = join(dir, 'copy.sqlite');
      await client.backupTo(dbFile, backupFile);
      expect(await client.checkDbFile(backupFile)).toBe('ok');

      await client.intradayUpsertBars('BBCA', '5m', 'arthara', [{ t: 1700000000, o: 9000, h: 9050, l: 8980, c: 9025, v: 200 }]);
      const ibars = await client.intradayReadStoredBars('BBCA', '5m');
      expect(ibars).toHaveLength(1);
      expect(ibars[0].c).toBe(9025);

      client.dispose();
    } finally {
      intradayDb.close();
      db.close();
    }
  });

  it('splits interactive and background workers and delegates background rescan commits to DB worker', async () => {
    const db = openDb(':memory:');
    upsertSymbols(db, [{ code: 'BBCA', name: 'BCA', type: 'Common Stock', isin: null }], '2025-01-01T00:00:00Z');
    recordFullFetch(db, 'BBCA', { firstDate: 20250101, lastDate: 20250103, atIso: '2025-01-03T00:00:00Z' });
    upsertBars(db, [
      { code: 'BBCA', date: 20250101, open: 100, high: 105, low: 95, close: 102, adjClose: 102, volume: 100, suspect: false },
      { code: 'BBCA', date: 20250102, open: 102, high: 106, low: 100, close: 104, adjClose: 104, volume: 100, suspect: false },
      { code: 'BBCA', date: 20250103, open: 104, high: 108, low: 102, close: 107, adjClose: 107, volume: 100, suspect: false },
    ]);

    const interactiveMessages: ToWorker['type'][] = [];
    const backgroundMessages: ToWorker['type'][] = [];
    const committedBatches: number[] = [];

    let iPost: (m: FromWorker) => void = () => {};
    let bPost: (m: FromWorker) => void = () => {};
    const scanStub = (bars: readonly unknown[]) => [{ ...sampleHit, startIdx: 0, endIdx: Math.max(0, bars.length - 1) }];
    const iHandler = createWorkerHandler({ db, openStore: () => openDb(':memory:'), scan: scanStub }, m => iPost(m));
    const bHandler = createWorkerHandler({ db, openStore: () => openDb(':memory:'), scan: scanStub, delegateRescanWrites: true }, m => bPost(m));

    const client = createWorkerClient({
      interactive: () => inProcessWorkerPort(m => { interactiveMessages.push(m.type); iHandler(m); }, p => { iPost = p; }),
      background: () => inProcessWorkerPort(m => { backgroundMessages.push(m.type); bHandler(m); }, p => { bPost = p; }),
      commitRescanBatch: async items => {
        committedBatches.push(items.length);
        return commitRescanBatch(db, items);
      },
    }, noopLog);

    const chart = await client.chart([{ t: 20250101, o: 100, h: 105, l: 95, c: 102, v: 100 }], {}, 'BBCA');
    expect(chart.hits).toHaveLength(1);
    expect(interactiveMessages).toContain('chart');
    expect(backgroundMessages).toHaveLength(0);

    const rescan = await client.rescan('v1', {});
    expect(rescan).toEqual({ scanned: 2, failed: 0 }); // D + W
    expect(backgroundMessages).toContain('rescan');
    expect(committedBatches.reduce((a, b) => a + b, 0)).toBe(2);
    expect(listPatterns(db, 'D', 'v1').some(p => p.code === 'BBCA')).toBe(true);

    const rows = await client.scanner!('D', 'IDX', 'v1');
    expect(rows.some(r => r.code === 'BBCA')).toBe(true);
    expect(interactiveMessages).toContain('scanner');

    client.dispose();
    db.close();
  });
});
