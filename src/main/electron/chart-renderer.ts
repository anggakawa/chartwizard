// Draws the MCP chart images: one hidden offscreen window on the render page (src/renderer/render), sent one chart at a
// time, captured at 1280×720 and encoded as a PNG. The window opens on the first image and closes after 2 minutes idle.
import { BrowserWindow, type IpcMainEvent } from 'electron';
import type { Log } from '../log';
import type { DrawResult } from '../../renderer/render/payload';
import { toDrawPayload } from '../mcp/draw-payload';
import type { RenderJob } from '../mcp/service';

/** Draws chart images; `dispose` closes the window and refuses any further image. */
export type ChartRenderer = { render(job: RenderJob): Promise<string>; dispose(): void };

const WIDTH = 1280, HEIGHT = 720;
const JOB_TIMEOUT_MS = 15_000;
const IDLE_MS = 2 * 60_000;

/**
 * The renderer over the built render page: `preload` is out/preload/render.cjs, `page` the page's file path (or a dev
 * server URL). Each image resolves to a base64 PNG; one that is not loaded, drawn and captured within 15 s, or whose page
 * reports a failure, crashes or captures at another size, rejects, is logged, and its window is destroyed so the next
 * image starts clean.
 */
export function createChartRenderer(d: { preload: string; page: string; log: Log }): ChartRenderer {
  let win: BrowserWindow | null = null;
  let loaded: Promise<void> = Promise.resolve();
  let idle: ReturnType<typeof setTimeout> | null = null;
  let queue: Promise<void> = Promise.resolve();
  let pending = 0;
  let disposed = false;
  /** Fails the image in flight: its window crashed or closed under it. */
  let abort: ((e: Error) => void) | null = null;

  function close(): void {
    const w = win;
    win = null;
    if (w && !w.isDestroyed()) w.destroy();
  }

  function open(): BrowserWindow {
    if (win && !win.isDestroyed()) return win;
    const w = new BrowserWindow({
      show: false, width: WIDTH, height: HEIGHT, useContentSize: true,
      // Offscreen: it paints without ever showing, at a device scale factor of 1. Not throttled while hidden: the chart
      // paints on animation frames.
      webPreferences: {
        offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, preload: d.preload,
      },
    });
    // The OS may have clamped the size to the work area at creation (Ruling R7).
    w.setContentSize(WIDTH, HEIGHT);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', e => e.preventDefault());
    // Only the current window's image is in flight: a window already let go of (a failed image destroys its own) must not
    // fail the next image with its late event.
    w.webContents.on('render-process-gone', (_e, details) => {
      if (win === w) abort?.(new Error(`the render page's process is gone (${details.reason})`));
    });
    w.on('closed', () => {
      if (win !== w) return;
      win = null;
      abort?.(new Error('the render window closed'));
    });
    win = w;
    loaded = /^https?:/.test(d.page) ? w.loadURL(d.page) : w.loadFile(d.page);
    loaded.catch(() => undefined);                       // awaited by the image; this only keeps it from going unhandled
    return w;
  }

  async function draw(job: RenderJob): Promise<string> {
    if (disposed) throw new Error('the chart renderer is closed');      // queued before dispose
    /** The window this image is drawn in, once it is open. */
    let opened: BrowserWindow | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onDone: ((e: IpcMainEvent, r: DrawResult) => void) | undefined;
    // Everything inside the try, building the payload and opening the window too, so any failure is logged alike.
    try {
      const payload = toDrawPayload(job);
      const w = open();
      opened = w;
      // One deadline for the whole image, load, draw and capture alike: a capture that never settles fails like a page
      // that never answers, so the queue moves on. A crash or a closed window fails it at once.
      let fail: (e: Error) => void = () => undefined;
      const failed = new Promise<never>((_, reject) => { fail = reject; });
      timer = setTimeout(() => fail(new Error(`the chart image was not ready within ${JOB_TIMEOUT_MS / 1000} s`)), JOB_TIMEOUT_MS);
      abort = fail;
      const drawn = new Promise<DrawResult>(resolve => {
        onDone = (_e, r) => resolve(r);
        w.webContents.ipc.once('render:done', onDone);
      });
      const work = (async (): Promise<string> => {
        try {
          await loaded;
        } catch (e) {
          throw new Error(`the render page did not load: ${String(e)}`);
        }
        if (w.isDestroyed()) throw new Error('the render window closed');
        w.webContents.send('render:draw', payload);
        const result = await drawn;
        if (result?.ok !== true) throw new Error(`the render page failed: ${String((result as { message?: unknown } | null)?.message)}`);
        const image = await w.webContents.capturePage({ x: 0, y: 0, width: WIDTH, height: HEIGHT });
        const size = image.getSize();
        if (size.width !== WIDTH || size.height !== HEIGHT) {
          throw new Error(`captured ${size.width}×${size.height}, not ${WIDTH}×${HEIGHT}`);
        }
        return image.toPNG().toString('base64');
      })();
      work.catch(() => undefined);                       // after a timeout nobody awaits it any more
      return await Promise.race([work, failed]);
    } catch (e) {
      d.log.warn('MCP chart image failed', e);
      if (opened && win === opened) close();
      throw e;
    } finally {
      clearTimeout(timer);
      abort = null;
      if (opened && onDone && !opened.isDestroyed()) opened.webContents.ipc.removeListener('render:done', onDone);
    }
  }

  const settle = (): void => {
    pending--;
    if (pending === 0 && !disposed) idle = setTimeout(close, IDLE_MS);
  };

  return {
    render(job) {
      if (disposed) return Promise.reject(new Error('the chart renderer is closed'));
      if (idle) clearTimeout(idle);
      idle = null;
      pending++;
      const run = queue.then(() => draw(job));
      queue = run.then(settle, settle);
      return run;
    },
    dispose() {
      disposed = true;
      if (idle) clearTimeout(idle);
      idle = null;
      abort?.(new Error('the chart renderer closed'));
      close();
    },
  };
}
