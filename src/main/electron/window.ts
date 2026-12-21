// The main window: isolated and sandboxed, with every navigation away from the app refused. `https:` links (About's
// TradingView link) open in the OS browser instead.
import { join } from 'node:path';
import { app, BrowserWindow, shell } from 'electron';
import type { Log } from '../log';

/** If a cold packaged `loadFile` stalls before `dom-ready`/`did-finish-load`, retry automatically so the window never stays blank. */
const LOAD_WATCHDOG_MS = 6_000;
const MAX_LOAD_RETRIES = 2;

/**
 * `log` hears a page load or a link that fails (a missing renderer build, no default browser), each of which would
 * otherwise be an unhandled rejection.
 */
export function createMainWindow(preloadFile: string, log?: Log): BrowserWindow {
  const warn = (what: string) => (e: unknown): void => log?.warn(what, e);
  const openExternally = (url: string): void => {
    if (url.startsWith('https:')) shell.openExternal(url).catch(warn('opening a link failed'));
  };
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#131722',
    title: 'Chartwizard',
    // A packaged build shows the installer's icon (electron-builder bakes build/icon.png into the exe); a dev run would show Electron's.
    ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'build', 'icon.png') }),
    autoHideMenuBar: true,
    webPreferences: { preload: preloadFile, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternally(url);
    return { action: 'deny' };
  });
  // The target is `details.url`; the positional url argument after it is deprecated.
  win.webContents.on('will-navigate', details => {
    details.preventDefault();
    openExternally(details.url);
  });
  // Bundled into out/main/index.js, so `import.meta.dirname` is out/main and the renderer build sits beside it.
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const pageFile = join(import.meta.dirname, '../renderer/index.html');
  let settled = false;
  let retries = 0;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const clearWatchdog = (): void => {
    if (watchdog !== undefined) {
      clearTimeout(watchdog);
      watchdog = undefined;
    }
  };
  const load = (): void => {
    if (win.isDestroyed()) return;
    clearWatchdog();
    const loading = !app.isPackaged && devUrl ? win.loadURL(devUrl) : win.loadFile(pageFile);
    loading.catch(e => {
      if (!win.isDestroyed()) log?.warn('window load failed', e);
    });
    watchdog = setTimeout(() => {
      watchdog = undefined;
      if (settled || win.isDestroyed() || retries >= MAX_LOAD_RETRIES) return;
      retries++;
      log?.warn(`window load stalled after ${LOAD_WATCHDOG_MS} ms; retrying (${retries}/${MAX_LOAD_RETRIES})`);
      load();
    }, LOAD_WATCHDOG_MS);
  };
  win.webContents.on('dom-ready', () => {
    settled = true;
    clearWatchdog();
  });
  win.webContents.on('did-finish-load', () => {
    settled = true;
    clearWatchdog();
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return;
    log?.warn(`window did-fail-load (${code} ${desc}) for ${url}`);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    log?.error(`renderer process gone: reason=${details.reason}, exitCode=${details.exitCode}`);
    if (!win.isDestroyed() && details.reason !== 'clean-exit' && retries < MAX_LOAD_RETRIES) {
      retries++;
      settled = false;
      load();
    }
  });
  win.on('unresponsive', () => log?.warn('window became unresponsive'));
  win.on('closed', clearWatchdog);
  load();
  return win;
}
