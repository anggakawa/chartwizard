// Dedicated DB & Sync I/O worker entry point, run in an Electron utilityProcess (src/main/electron/db-worker-process.ts).
// Owns heavy SQLite writes, daily backups (including PRAGMA quick_check), and batched pattern commits so Electron's main thread never stalls.
import { constants as osConstants, setPriority } from 'node:os';
import { checkDbFile, openDb } from '../main/db/open';
import { createDbWorkerHandler } from './db-handler';
import type { ToDbWorker } from './db-protocol';

// One-shot startup integrity check mode: runs `checkDbFile` off Electron's main thread so large SQLite files never freeze Chromium's UI loop.
const checkFlag = process.argv.indexOf('--check-files');
if (checkFlag >= 0) {
  const files = process.argv.slice(checkFlag + 1);
  const results: Record<string, { ok: true; state: 'ok' | 'missing' | 'corrupt' } | { ok: false; message: string }> = {};
  for (const file of files) {
    try {
      results[file] = { ok: true, state: checkDbFile(file) };
    } catch (e) {
      results[file] = { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }
  process.parentPort.postMessage(results);
  process.exit(0);
}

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
