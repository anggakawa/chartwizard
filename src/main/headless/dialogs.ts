// The IPC handlers' `Dialogs` with nobody to answer them: every picker and question is cancelled. No MCP tool reaches
// them; they exist so the handlers can be built the same way as for the window.
import type { Dialogs } from '../ipc/handlers';
import type { Log } from '../log';

export function headlessDialogs(log: Log): Dialogs {
  return {
    async saveFile() {
      return null;
    },
    async openFile() {
      return null;
    },
    async confirm() {
      return false;
    },
    async openExternal(url) {
      log.info(`not opened (headless): ${url}`);
    },
  };
}
