// Runs the pattern worker (src/worker/index.ts) in an Electron utilityProcess. The port's rules (messages held until
// the child spawns, exactly one exit) live in worker-port.ts.
import { utilityProcess } from 'electron';
import workerPath from '../../worker/index?modulePath';
import type { Log } from '../log';
import type { WorkerPort } from '../worker-client';
import { childWorkerPort, workerEnv } from './worker-port';

/**
 * Starts a worker on `dbFile`, with `backtestFile` as its backtest store (which only the worker opens). Main must have opened (and so migrated) the database first; the worker's own `openDb`
 * then finds the schema current. `artharaFile` is the Arthara database the worker reads for the Screener's foreign flow, given only
 * when main opened (and so migrated) it; null otherwise. The CLI's token variable (set in the shell that launched a dev build) is not passed on.
 */
export function spawnWorkerPort(dbFile: string, backtestFile: string, artharaFile: string | null, log?: Log): WorkerPort {
  return childWorkerPort(
    () => utilityProcess.fork(workerPath, [], {
      serviceName: 'Chartwizard pattern worker', env: workerEnv(process.env, dbFile, backtestFile, artharaFile),
    }),
    log,
  );
}
