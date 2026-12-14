import { openBacktestDb } from '../../src/main/db/backtest';
import type { Db } from '../../src/main/db/open';
import type { Log } from '../../src/main/log';
import { createWorkerClient, type WorkerClient, type WorkerPort } from '../../src/main/worker-client';
import { createWorkerHandler } from '../../src/worker/handler';
import type { ScanFn } from '../../src/worker/jobs';
import type { FromWorker } from '../../src/worker/protocol';

/**
 * The worker's handler behind a `WorkerPort`, in this process. Like utilityProcess, every message is structure-cloned
 * when it is posted and delivered on a later turn of the event loop, so neither side ever sees the other's objects
 * (the engine caches candle work per bars-array identity). It never exits. `ax`, when given, is the Arthara database its screener reads.
 */
export function inProcessPort(db: Db, scan?: ScanFn, openStore?: () => Db, ax?: Db | null): WorkerPort {
  let deliver: (m: FromWorker) => void = () => {};
  let store: Db | undefined;
  const deps = { db, scan, openStore: openStore ?? (() => (store ??= openBacktestDb(':memory:'))), ...(ax ? { ax: () => ax } : {}) };
  const handle = createWorkerHandler(deps, m => {
    const copy = structuredClone(m);
    setImmediate(() => deliver(copy));
  });
  return {
    post: m => {
      const copy = structuredClone(m);
      setImmediate(() => handle(copy));
    },
    onMessage: cb => { deliver = cb; },
    onExit: () => {},
    kill: () => {},
  };
}

export const inProcessWorker = (db: Db, log: Log, scan?: ScanFn, openStore?: () => Db, ax?: Db | null): WorkerClient =>
  createWorkerClient(() => inProcessPort(db, scan, openStore, ax), log);
