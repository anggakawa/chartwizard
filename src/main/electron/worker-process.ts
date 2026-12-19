// Runs the pattern worker (src/worker/index.ts) in an Electron utilityProcess. The port's rules (messages held until
// the child spawns, exactly one exit) live in worker-port.ts.
import { utilityProcess } from 'electron';
import workerPath from '../../worker/index?modulePath';
import type { Log } from '../log';
import type { WorkerPort } from '../worker-client';
import { childWorkerPort, workerEnv } from './worker-port';

/**
 * Starts a compute worker on `dbFile`, with `backtestFile` as its backtest store. Main must have opened (and so migrated)
 * the database first; the worker's own `openDb` then finds the schema current. `role` isolates latency-sensitive interactive
 * compute (`interactive`) from low-priority batch jobs (`background`: rescan, backtest build, intraday scan).
 */
export function spawnWorkerPort(
  dbFile: string, backtestFile: string, artharaFile: string | null, log?: Log, role?: 'interactive' | 'background',
): WorkerPort {
  const serviceName = role === 'interactive'
    ? 'Chartwizard interactive worker'
    : role === 'background'
      ? 'Chartwizard background worker'
      : 'Chartwizard pattern worker';
  return childWorkerPort(
    () => utilityProcess.fork(workerPath, [], {
      serviceName, env: workerEnv(process.env, dbFile, backtestFile, artharaFile, role),
    }),
    log,
  );
}
