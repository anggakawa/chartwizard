// Dedicated DB & Sync I/O worker entry point, run in an Electron utilityProcess (src/main/electron/db-worker-process.ts).
// Owns heavy SQLite writes, daily backups (including PRAGMA quick_check), and batched pattern commits so Electron's main thread never stalls.
import { constants as osConstants, setPriority } from 'node:os';
import { openDb } from '../main/db/open';
import { createDbWorkerHandler } from './db-handler';
import type { ToDbWorker } from './db-protocol';

try {
  setPriority(process.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
} catch {
  // OS may deny priority changes in restricted environments; continue at default priority.
}

const db = openDb(process.env.IDX_CHART_DB_FILE!);
const intradayFile = process.env.IDX_CHART_INTRADAY_FILE ?? null;
const handle = createDbWorkerHandler(
  { db, intradayFile },
  m => process.parentPort.postMessage(m),
);
process.parentPort.on('message', e => handle(e.data as ToDbWorker));
