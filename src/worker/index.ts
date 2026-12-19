// The pattern worker's entry point, run in an Electron utilityProcess (src/main/electron/worker-process.ts). It imports
// nothing from Electron: `process.parentPort` is a global there.
// Main opened and migrated the database before it could spawn this process, so this `openDb` finds the schema current and
// never migrates alongside main. This connection reads bars and writes only the pattern cache. The backtest store
// (IDX_CHART_BACKTEST_FILE) is opened on the first backtest message and is written by this process only. The Arthara database
// (IDX_CHART_ARTHARA_FILE, set only when main opened it) is opened read-only on the first screener message, for its exact flow.
import { constants as osConstants, setPriority } from 'node:os';
import { openArtharaReadonly } from '../main/db/arthara';
import { openBacktestDb } from '../main/db/backtest';
import { openDb } from '../main/db/open';
import { createWorkerHandler } from './handler';
import type { ToWorker } from './protocol';

const role = process.env.IDX_CHART_WORKER_ROLE;
if (role === 'background') {
  try {
    setPriority(process.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    // OS may disallow priority adjustment; continue at default priority.
  }
}

const db = openDb(process.env.IDX_CHART_DB_FILE!);
const artharaFile = process.env.IDX_CHART_ARTHARA_FILE;
const handle = createWorkerHandler(
  {
    db,
    openStore: () => openBacktestDb(process.env.IDX_CHART_BACKTEST_FILE!, { readonly: role === 'interactive' }),
    delegateRescanWrites: role === 'background',
    ...(artharaFile === undefined ? {} : { ax: () => openArtharaReadonly(artharaFile) }),
  },
  m => process.parentPort.postMessage(m),
);
process.parentPort.on('message', e => handle(e.data as ToWorker));
