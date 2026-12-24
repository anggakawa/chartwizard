import { contextBridge, ipcRenderer } from 'electron';
import { ADDONS_EVENT, BOOK_EVENT, INVOKE_CHANNELS, LIVE_BRIDGE_EVENT, OUTSIDE_EVENT, PAPER_EVENT, STATUS_EVENT, type AppStatus, type IdxApi, type IdxInvoke, type OutsideChange, type PaperEvalResponse } from '../shared/ipc';
import type { ActiveAddonContributions } from '../shared/addon-sdk';
import type { BookReading } from '../shared/book-pressure';
import type { LiveBridgeUpdate } from '../shared/live-feed';

// One invoke per channel; the renderer reaches nothing else of Electron.
const invoke = Object.fromEntries(
  Object.entries(INVOKE_CHANNELS).map(([method, channel]) => [method, (...a: unknown[]) => ipcRenderer.invoke(channel, ...a)]),
) as IdxInvoke;

const api: IdxApi = {
  ...invoke,
  onStatus(cb) {
    const l = (_e: unknown, s: AppStatus): void => cb(s);
    ipcRenderer.on(STATUS_EVENT, l);
    return () => { ipcRenderer.removeListener(STATUS_EVENT, l); };
  },
  onLiveBridge(cb) {
    const l = (_e: unknown, u: LiveBridgeUpdate): void => cb(u);
    ipcRenderer.on(LIVE_BRIDGE_EVENT, l);
    return () => { ipcRenderer.removeListener(LIVE_BRIDGE_EVENT, l); };
  },
  onPaper(cb) {
    const l = (_e: unknown, r: PaperEvalResponse): void => cb(r);
    ipcRenderer.on(PAPER_EVENT, l);
    return () => { ipcRenderer.removeListener(PAPER_EVENT, l); };
  },
  onBook(cb) {
    const l = (_e: unknown, r: BookReading[]): void => cb(r);
    ipcRenderer.on(BOOK_EVENT, l);
    return () => { ipcRenderer.removeListener(BOOK_EVENT, l); };
  },
  onAddonsChanged(cb) {
    const l = (_e: unknown, c: ActiveAddonContributions): void => cb(c);
    ipcRenderer.on(ADDONS_EVENT, l);
    return () => { ipcRenderer.removeListener(ADDONS_EVENT, l); };
  },
  onOutsideChange(cb) {
    const l = (_e: unknown, what: OutsideChange): void => cb(what);
    ipcRenderer.on(OUTSIDE_EVENT, l);
    return () => { ipcRenderer.removeListener(OUTSIDE_EVENT, l); };
  },
};

contextBridge.exposeInMainWorld('idx', api);
