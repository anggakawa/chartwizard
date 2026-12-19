// Runs the DB & Sync I/O worker (src/worker/db-worker.ts) in an Electron utilityProcess.
import { utilityProcess } from 'electron';
import dbWorkerPath from '../../worker/db-worker?modulePath';
import type { FromDbWorker, ToDbWorker } from '../../worker/db-protocol';
import type { DbWorkerPort } from '../db-worker-client';
import type { Log } from '../log';
import { childWorkerPort, workerEnv } from './worker-port';

/**
 * Starts the dedicated DB & Sync I/O worker on `dbFile` (and optional `intradayFile`).
 * Main must have opened and migrated `dbFile` first.
 */
export function spawnDbWorkerPort(dbFile: string, intradayFile: string | null, log?: Log): DbWorkerPort {
  const env = workerEnv(process.env, dbFile, '', null);
  if (intradayFile !== null) env.IDX_CHART_INTRADAY_FILE = intradayFile;
  else delete env.IDX_CHART_INTRADAY_FILE;
  return childWorkerPort<ToDbWorker, FromDbWorker>(
    () => utilityProcess.fork(dbWorkerPath, [], { serviceName: 'Chartwizard db-sync worker', env }),
    log,
  );
}
