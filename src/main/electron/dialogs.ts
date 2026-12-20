// The IPC handlers' `Dialogs` on Electron's native dialogs, modal to the main window while it is alive.
import { dialog, shell, type BrowserWindow, type MessageBoxOptions, type OpenDialogOptions } from 'electron';
import type { Dialogs } from '../ipc/handlers';

export function electronDialogs(getWindow: () => BrowserWindow | null): Dialogs {
  const parent = (): BrowserWindow | null => {
    const w = getWindow();
    return w && !w.isDestroyed() ? w : null;
  };
  return {
    async saveFile(defaultName, filters) {
      const o = { defaultPath: defaultName, filters };
      const w = parent();
      const r = await (w ? dialog.showSaveDialog(w, o) : dialog.showSaveDialog(o));
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    async openFile(filters) {
      const o: OpenDialogOptions = { properties: ['openFile'], filters };
      const w = parent();
      const r = await (w ? dialog.showOpenDialog(w, o) : dialog.showOpenDialog(o));
      return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
    },
    async openDirectory() {
      const o: OpenDialogOptions = { properties: ['openDirectory'] };
      const w = parent();
      const r = await (w ? dialog.showOpenDialog(w, o) : dialog.showOpenDialog(o));
      return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0];
    },
    async confirm(message, detail) {
      const o: MessageBoxOptions = { type: 'question', message, detail, buttons: ['Continue', 'Cancel'], defaultId: 1, cancelId: 1 };
      const w = parent();
      const r = await (w ? dialog.showMessageBox(w, o) : dialog.showMessageBox(o));
      return r.response === 0;
    },
    async openExternal(url) {
      await shell.openExternal(url);
    },
  };
}
