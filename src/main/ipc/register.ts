// Binds every `IdxInvoke` handler to its `ipcMain.handle` channel. The IPC types arrive structurally (`IpcMainLike`), so this
// file does not import Electron.
import { INVOKE_CHANNELS, type IdxInvoke } from '../../shared/ipc';
import type { Log } from '../log';

export type IpcMainLike = {
  handle(channel: string, fn: (event: unknown, ...args: any[]) => unknown): void;
};

/**
 * A handler that fails is logged (channel and error) and rethrown, so the renderer's `invoke` rejects with it.
 * Only the channel and the error reach the log: never the arguments, which may hold an API token.
 */
export function registerIpc(ipc: IpcMainLike, h: IdxInvoke, log: Log): void {
  for (const [method, channel] of Object.entries(INVOKE_CHANNELS) as [keyof IdxInvoke, string][]) {
    ipc.handle(channel, async (_event, ...args) => {
      try {
        return await (h[method] as (...a: unknown[]) => unknown)(...args);
      } catch (e) {
        log.error(`ipc ${channel} failed`, e);
        throw e;
      }
    });
  }
}
