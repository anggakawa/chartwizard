// Isolated community add-on host entry point, run in an Electron `utilityProcess`
// (`src/main/electron/addon-host-process.ts`). Imports nothing from Electron: `process.parentPort` is global there.
import { createAddonHostHandler } from './host';
import type { MainToAddonHost } from './protocol';

const handle = createAddonHostHandler(msg => process.parentPort.postMessage(msg));
process.parentPort.on('message', e => handle(e.data as MainToAddonHost));
