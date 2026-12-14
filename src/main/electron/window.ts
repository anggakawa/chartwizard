// The main window: isolated and sandboxed, with every navigation away from the app refused. `https:` links (About's
// TradingView link) open in the OS browser instead.
import { join } from 'node:path';
import { app, BrowserWindow, shell } from 'electron';
import type { Log } from '../log';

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
  const loading = !app.isPackaged && devUrl ? win.loadURL(devUrl) : win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  loading.catch(warn('window load failed'));
  return win;
}
