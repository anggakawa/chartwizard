// The chart image page's preload: the page hears what to draw on `render:draw` and reports back on `render:done`. It
// reaches nothing else of Electron (no window.idx).
import { contextBridge, ipcRenderer } from 'electron';
import type { DrawPayload, DrawResult } from '../renderer/render/payload';

contextBridge.exposeInMainWorld('renderBridge', {
  onDraw(cb: (p: DrawPayload) => void): void {
    ipcRenderer.on('render:draw', (_e, p: DrawPayload) => cb(p));
  },
  done(r: DrawResult): void {
    ipcRenderer.send('render:done', r);
  },
});
