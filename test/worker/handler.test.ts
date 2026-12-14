// The worker's Pro Research messages: no built-in engine, a v1 bundle refused, an entry whose bytes changed refused, and a
// verified v2 engine answering the reads over a host.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openBacktestDb } from '../../src/main/db/backtest';
import { openDb, type Db } from '../../src/main/db/open';
import { DEFAULT_BACKTEST_FILTER, type BacktestGroup } from '../../src/shared/backtest';
import { DEFAULT_STRATEGY_REQUEST } from '../../src/shared/strategy';
import { createWorkerHandler } from '../../src/worker/handler';
import type { FromWorker, ToWorker } from '../../src/worker/protocol';
import { proEngineModule } from '../helpers/pro-engine';

const FILTER = { ...DEFAULT_BACKTEST_FILTER, minAvgValue: 0 };
const GROUP: BacktestGroup = { name: 'double_bottom', status: 'breakout', bias: 'bullish' };
const NOT_INSTALLED = 'Pro Research is not installed';

/** The seven-function engine a v1 bundle exports, without `apiVersion`. */
const V1_SOURCE = `export const workerEngine = { simulateTrade(){}, aggregateTrades(){}, patternLevels(){}, tradeExcess(){}, aggregate(){}, periodCutoff(){}, summarize(){} };`;

/** An apiVersion 2 engine: six functions, and a summary the routing test can recognise. */
const V2_SOURCE = `export const workerEngine = {
  apiVersion: 2,
  backtestVersion: 'x',
  buildBacktest: async () => ({ built: 0, failed: 0 }),
  readStats: () => ({ coverage: {}, rows: [] }),
  readOccurrences: () => ({ total: 0, latest: [] }),
  readSummary: h => ({ marker: h.storeKey ? 'from-engine' : 'no-host' }),
  runStrategy: async () => null,
  readStrategyTrades: async () => null,
};`;

let db: Db; let store: Db | undefined; let dir: string; let files = 0;
beforeEach(() => { db = openDb(':memory:'); dir = mkdtempSync(join(tmpdir(), 'cw-pro-worker-')); });
afterEach(() => { db.close(); store?.close(); store = undefined; rmSync(dir, { recursive: true, force: true }); files = 0; });

const writeModule = (source: string): string => {
  const file = join(dir, `engine-${files++}.mjs`);
  writeFileSync(file, source, 'utf8');
  return file;
};
const sha256Of = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

/**
 * The worker's handler in this process: `ask` posts one message and resolves with the reply for its id, ignoring logs and
 * progress. `opens` counts how often the handler opened the backtest store.
 */
function harness() {
  const waiting = new Map<number, (m: FromWorker) => void>();
  const state = { opens: 0 };
  const handle = createWorkerHandler(
    { db, openStore: () => { state.opens++; return (store ??= openBacktestDb(':memory:')); } },
    m => {
      if (m.type === 'log' || m.type === 'backtest:progress' || m.type === 'rescan:progress') return;
      const resolve = waiting.get(m.id);
      waiting.delete(m.id);
      resolve?.(m);
    },
  );
  const ask = (m: ToWorker): Promise<FromWorker> => new Promise(resolve => {
    waiting.set(m.id, resolve);
    setImmediate(() => handle(m));
  });
  return { ask, state };
}

const proReads = [
  (id: number): ToWorker => ({ type: 'backtest', id, version: 'v', cfg: {} }),
  (id: number): ToWorker => ({ type: 'backtest:stats', id, version: 'v', filter: FILTER }),
  (id: number): ToWorker => ({ type: 'backtest:signals', id, version: 'v', filter: FILTER, group: GROUP }),
  (id: number): ToWorker => ({ type: 'backtest:summary', id, version: 'v' }),
  (id: number): ToWorker => ({ type: 'backtest:strategy', id, version: 'v', request: DEFAULT_STRATEGY_REQUEST, lane: 'tab' }),
  (id: number): ToWorker => ({ type: 'backtest:strategy:trades', id, version: 'v', request: DEFAULT_STRATEGY_REQUEST, group: GROUP }),
];

it('answers every Pro read at once when no engine is loaded', async () => {
  const h = harness();
  for (const [i, read] of proReads.entries()) {
    expect(await h.ask(read(i + 1))).toEqual(expect.objectContaining({ type: 'failed', message: NOT_INSTALLED }));
  }
  expect(h.state.opens).toBe(0);      // not installed: the store is never opened for it
});

it('rejects a v1 bundle that exports the old seven functions', async () => {
  const h = harness();
  const file = writeModule(V1_SOURCE);
  expect(await h.ask({ type: 'pro-research:load', id: 7, modulePath: file, cacheKey: 'k', sha256: sha256Of(file) }))
    .toMatchObject({ type: 'failed', message: 'Pro Research engine is not a valid v2 engine' });
  expect(await h.ask({ type: 'backtest:summary', id: 8, version: 'v' })).toMatchObject({ message: NOT_INSTALLED });
});

it('refuses an entry whose bytes changed after verification', async () => {
  const h = harness();
  const file = writeModule(V2_SOURCE);
  expect(await h.ask({ type: 'pro-research:load', id: 9, modulePath: file, cacheKey: 'k', sha256: '0'.repeat(64) }))
    .toMatchObject({ type: 'failed', message: 'Pro Research engine file changed since it was verified' });
  expect(await h.ask({ type: 'backtest:summary', id: 10, version: 'v' })).toMatchObject({ message: NOT_INSTALLED });
});

it('routes reads to a loaded v2 engine with a host', async () => {
  const h = harness();
  const file = writeModule(V2_SOURCE);
  // The hash compares case-insensitively, as a signature's hex may come in either case.
  expect(await h.ask({ type: 'pro-research:load', id: 11, modulePath: file, cacheKey: 'k', sha256: sha256Of(file).toUpperCase() }))
    .toMatchObject({ type: 'pro-research:loaded', active: true });
  expect(await h.ask({ type: 'backtest:summary', id: 12, version: 'v' }))
    .toMatchObject({ type: 'backtest:summary:done', summary: { marker: 'from-engine' } });
});

it('a read that arrives while the engine loads waits for it', async () => {
  const h = harness();
  const file = writeModule(V2_SOURCE);
  const [loaded, summary] = await Promise.all([
    h.ask({ type: 'pro-research:load', id: 13, modulePath: file, cacheKey: 'k', sha256: sha256Of(file) }),
    h.ask({ type: 'backtest:summary', id: 14, version: 'v' }),
  ]);
  expect(loaded).toMatchObject({ type: 'pro-research:loaded', active: true });
  expect(summary).toMatchObject({ type: 'backtest:summary:done', summary: { marker: 'from-engine' } });
});

it('unloading answers the next Pro read as not installed', async () => {
  const h = harness();
  const file = writeModule(V2_SOURCE);
  await h.ask({ type: 'pro-research:load', id: 15, modulePath: file, cacheKey: 'k', sha256: sha256Of(file) });
  expect(await h.ask({ type: 'pro-research:load', id: 16, modulePath: null, cacheKey: '', sha256: '' }))
    .toMatchObject({ type: 'pro-research:loaded', active: false });
  expect(await h.ask({ type: 'backtest:summary', id: 17, version: 'v' })).toMatchObject({ message: NOT_INSTALLED });
});

it.skipIf(proEngineModule() === null)('loads the add-on engine from its entry file and answers through it', async () => {
  const engine = proEngineModule()!;
  const h = harness();
  expect(await h.ask({ type: 'pro-research:load', id: 18, modulePath: engine.modulePath, cacheKey: engine.cacheKey, sha256: engine.sha256 }))
    .toMatchObject({ type: 'pro-research:loaded', active: true });
  // An empty store: the engine reads it through the host and answers the empty coverage.
  expect(await h.ask({ type: 'backtest:stats', id: 19, version: 'v', filter: FILTER }))
    .toMatchObject({ type: 'backtest:stats:done', stats: { coverage: { built: 0, total: 0, through: null }, rows: [], sectors: [] } });
});
