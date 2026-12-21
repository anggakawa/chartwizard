// Runs the DB & Sync I/O worker (src/worker/db-worker.ts) in an Electron utilityProcess.
import { utilityProcess } from 'electron';
import dbWorkerPath from '../../worker/db-worker?modulePath';
import type { FromDbWorker, ToDbWorker } from '../../worker/db-protocol';
import type { DbWorkerPort } from '../db-worker-client';
import type { Log } from '../log';
import { childWorkerPort, workerEnv } from './worker-port';

export type OffThreadDbCheck = { ok: true; state: 'ok' | 'missing' | 'corrupt' } | { ok: false; message: string };

/**
 * Runs `checkDbFile` for each group of SQLite paths in parallel `utilityProcess` workers so Electron's main thread
 * (Chromium's UI thread) never stalls on cold-cache `PRAGMA quick_check(1)` reads during startup.
 */
export async function checkDbFilesOffThread(
  groups: readonly (readonly string[])[],
  log?: Log,
  timeoutMs = 60_000,
): Promise<Map<string, OffThreadDbCheck>> {
  const out = new Map<string, OffThreadDbCheck>();
  const runGroup = (files: readonly string[]): Promise<void> => new Promise(resolve => {
    if (files.length === 0) { resolve(); return; }
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    let child: ReturnType<typeof utilityProcess.fork>;
    try {
      child = utilityProcess.fork(dbWorkerPath, ['--check-files', ...files], {
        serviceName: 'Chartwizard startup db check',
        env: { ...process.env },
      });
    } catch (e) {
      log?.warn('off-thread startup DB check failed to spawn; falling back to main thread', e);
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      log?.warn(`off-thread startup DB check timed out after ${timeoutMs} ms`);
      try { child.kill(); } catch { /* ignore */ }
      done();
    }, timeoutMs);
    child.on('message', data => {
      if (data && typeof data === 'object') {
        for (const [file, res] of Object.entries(data as Record<string, OffThreadDbCheck>)) out.set(file, res);
      }
      done();
    });
    child.on('exit', () => done());
  });
  await Promise.all(groups.map(runGroup));
  return out;
}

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
