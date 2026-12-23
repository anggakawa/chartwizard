import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMainWindow } from '../../../src/main/electron/window';
import { captureLog } from '../../helpers/log';

type OpenHandler = (d: { url: string }) => { action: string };
/** Electron passes the target as `details.url`; the positional `url` after it is deprecated, so the fake leaves it out. */
type NavigateListener = (details: { url: string; preventDefault(): void }) => void;
type Listener = (...args: any[]) => void;

const electron = vi.hoisted(() => {
  class FakeWindow {
    static last: FakeWindow;
    static load = (_target: string): Promise<void> => Promise.resolve();
    loads: string[] = [];
    openHandler?: OpenHandler;
    destroyed = false;
    listeners: Record<string, Listener> & { 'will-navigate'?: NavigateListener } = {};
    /** The window's own events; `listeners` holds its web contents'. */
    windowListeners: Record<string, Listener> = {};
    webContents = {
      setWindowOpenHandler: (h: OpenHandler) => { this.openHandler = h; },
      on: (event: string, l: Listener) => { this.listeners[event] = l; },
    };
    constructor(public options: any) { FakeWindow.last = this; }
    on(event: string, l: Listener) { this.windowListeners[event] = l; }
    isDestroyed() { return this.destroyed; }
    loadURL(url: string) { this.loads.push(`url ${url}`); return FakeWindow.load(url); }
    loadFile(file: string) { this.loads.push(`file ${file}`); return FakeWindow.load(file); }
  }
  return { FakeWindow, app: { isPackaged: false, getAppPath: () => 'APP' }, openExternal: vi.fn(async (_url: string) => {}) };
});
vi.mock('electron', () => ({ BrowserWindow: electron.FakeWindow, app: electron.app, shell: { openExternal: electron.openExternal } }));

const RENDERER = join('renderer', 'index.html');
const open = () => { createMainWindow('P/preload.cjs'); return electron.FakeWindow.last; };

beforeEach(() => {
  // The load watchdog's timer; setImmediate stays real, as a test waits on it.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  electron.openExternal.mockClear();
  electron.app.isPackaged = false;
  electron.FakeWindow.load = () => Promise.resolve();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('the window is isolated and sandboxed, at least 1024 x 640, and uses the given preload', () => {
  expect(open().options).toEqual({
    width: 1440, height: 900, minWidth: 1024, minHeight: 640, backgroundColor: '#131722', title: 'Chartwizard',
    icon: join('APP', 'build', 'icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: 'P/preload.cjs', contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
});

it('a packaged window takes the exe icon instead of the dev build/icon.png', () => {
  electron.app.isPackaged = true;
  expect(open().options).not.toHaveProperty('icon');
});

it('window.open is denied; only an https: link opens, in the OS browser', () => {
  const w = open();
  for (const url of ['https://www.tradingview.com/', 'http://example.com/', 'file:///C:/x.html', 'javascript:alert(1)'])
    expect(w.openHandler!({ url }), url).toEqual({ action: 'deny' });
  expect(electron.openExternal.mock.calls).toEqual([['https://www.tradingview.com/']]);
});

it('in-app navigation is blocked; an https: target opens in the OS browser instead', () => {
  const w = open();
  for (const url of ['https://www.tradingview.com/', 'http://localhost:9999/', 'file:///C:/x.html']) {
    const e = { url, preventDefault: vi.fn() };
    w.listeners['will-navigate']!(e);
    expect(e.preventDefault, url).toHaveBeenCalledOnce();
  }
  expect(electron.openExternal.mock.calls).toEqual([['https://www.tradingview.com/']]);
});

it('dev loads the renderer dev server; a packaged app (or no dev server) loads the built renderer', () => {
  vi.stubEnv('ELECTRON_RENDERER_URL', 'http://localhost:5173');
  expect(open().loads).toEqual(['url http://localhost:5173']);
  electron.app.isPackaged = true;
  const packaged = open().loads;
  expect(packaged).toHaveLength(1);
  expect(packaged[0].startsWith('file ') && packaged[0].endsWith(RENDERER)).toBe(true);
  electron.app.isPackaged = false;
  vi.stubEnv('ELECTRON_RENDERER_URL', '');
  expect(open().loads[0].endsWith(RENDERER)).toBe(true);
});

it('a failed page load or link is logged as a warning instead of rejecting unhandled', async () => {
  electron.FakeWindow.load = () => Promise.reject(new Error('ERR_FILE_NOT_FOUND'));
  electron.openExternal.mockRejectedValueOnce(new Error('no browser'));
  const { log, lines } = captureLog();
  createMainWindow('P/preload.cjs', log);
  electron.FakeWindow.last.openHandler!({ url: 'https://www.tradingview.com/' });
  await new Promise(resolve => setImmediate(resolve));
  expect(lines.sort()).toEqual(['warn opening a link failed', 'warn window load failed']);
});

it('a page load that stalls is retried twice, then left alone', () => {
  const { log, lines } = captureLog();
  createMainWindow('P/preload.cjs', log);
  const w = electron.FakeWindow.last;
  vi.advanceTimersByTime(5_999);
  expect(w.loads).toHaveLength(1);
  vi.advanceTimersByTime(1);
  expect(w.loads).toHaveLength(2);
  vi.advanceTimersByTime(60_000);
  expect(w.loads).toHaveLength(3);
  expect(lines).toHaveLength(2);
});

it.each(['dom-ready', 'did-finish-load'])('a page that reports %s is not loaded again', event => {
  const w = open();
  w.listeners[event]();
  vi.advanceTimersByTime(60_000);
  expect(w.loads).toHaveLength(1);
});

it('a window closed while loading is not loaded again', () => {
  const w = open();
  w.destroyed = true;
  w.windowListeners.closed();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(w.loads).toHaveLength(1);
});

it('a crashed renderer is loaded again, at most twice; a clean exit is not', () => {
  const w = open();
  const gone = (reason: string) => w.listeners['render-process-gone']({}, { reason, exitCode: 1 });
  w.listeners['dom-ready']();
  gone('clean-exit');
  expect(w.loads).toHaveLength(1);
  for (let i = 0; i < 4; i++) gone('crashed');
  expect(w.loads).toHaveLength(3);
});
