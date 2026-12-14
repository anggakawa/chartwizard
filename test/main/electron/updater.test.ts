import { expect, it, vi } from 'vitest';
import { configureUpdater, createUpdater, type AutoUpdaterLike } from '../../../src/main/electron/updater';
import type { Log } from '../../../src/main/log';

/** The module under test imports `electron-updater`, which needs Electron; this stands in for it so the adapter loads under Node. */
const real = vi.hoisted(() => ({ autoUpdater: { autoDownload: false, autoInstallOnAppQuit: true, logger: null as unknown, on: () => {}, checkForUpdates: async () => null, quitAndInstall: () => {} } }));
vi.mock('electron-updater', () => ({ default: { autoUpdater: real.autoUpdater } }));

type Handler = (arg?: unknown) => void;
/** A recording stand-in for electron-updater's `autoUpdater`, with a tiny emitter. */
function fakeUpdater() {
  const handlers = new Map<string, Handler[]>();
  const calls = { check: 0, install: [] as unknown[][] };
  const au: AutoUpdaterLike = {
    autoDownload: false,
    autoInstallOnAppQuit: true,
    logger: null,
    on: (event, fn) => { handlers.set(event, [...(handlers.get(event) ?? []), fn]); },
    checkForUpdates: async () => { calls.check++; return 'result'; },
    quitAndInstall: (...args) => { calls.install.push(args); },
  };
  const emit = (event: string, arg?: unknown) => (handlers.get(event) ?? []).forEach(fn => fn(arg));
  return { au, calls, emit };
}
const log: Log = { info: () => {}, warn: () => {}, error: () => {} };

it('configures the updater to download in the background and never install on quit, logging through the app log', () => {
  const { au } = fakeUpdater();
  configureUpdater(au, log);
  expect(au.autoDownload).toBe(true);
  expect(au.autoInstallOnAppQuit).toBe(false);
  expect(au.logger).toBe(log);
});

it('forwards on, checkForUpdates and quitAndInstall to the updater with the same arguments', async () => {
  const { au, calls, emit } = fakeUpdater();
  const updater = configureUpdater(au, log);
  const seen: unknown[] = [];
  updater.on('download-progress', arg => seen.push(arg));
  emit('download-progress', { percent: 42 });
  expect(seen).toEqual([{ percent: 42 }]);
  expect(await updater.checkForUpdates()).toBe('result');
  expect(calls.check).toBe(1);
  updater.quitAndInstall(true, true);
  expect(calls.install).toEqual([[true, true]]);
});

it('createUpdater configures the autoUpdater that electron-updater exports', () => {
  const updater = createUpdater(log);
  expect(real.autoUpdater.autoDownload).toBe(true);
  expect(real.autoUpdater.autoInstallOnAppQuit).toBe(false);
  expect(real.autoUpdater.logger).toBe(log);
  expect(typeof updater.checkForUpdates).toBe('function');
});

it('also reports a cancelled download through the error listener, so the service cannot stay in downloading', () => {
  const { au, emit } = fakeUpdater();
  const errors: unknown[] = [];
  configureUpdater(au, log).on('error', e => errors.push(e));
  emit('error', new Error('boom'));
  emit('update-cancelled', { version: '9.9.9' });
  expect(errors).toHaveLength(2);
  expect(errors[0]).toEqual(new Error('boom'));
  expect(errors[1]).toBeInstanceOf(Error);
  expect((errors[1] as Error).message).toBe('Update download was cancelled');
});

it('does not turn a cancelled download into an error for the other events', () => {
  const { au, emit } = fakeUpdater();
  const seen: unknown[] = [];
  configureUpdater(au, log).on('update-downloaded', e => seen.push(e));
  emit('update-cancelled', {});
  expect(seen).toEqual([]);
});

it('swallows the download promise a check returns, so a failed download is no unhandled rejection', async () => {
  const { au } = fakeUpdater();
  // The rejection exists only once the check runs, as it does in electron-updater, where the failure also arrives through the `error` event.
  au.checkForUpdates = async () => ({ downloadPromise: Promise.reject(new Error('x')) });
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  try {
    const result = await configureUpdater(au, log).checkForUpdates();
    expect(result).toHaveProperty('downloadPromise');
    // Node reports an unhandled rejection after the microtask queue has drained, so let a macrotask pass before looking.
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(unhandled).not.toHaveBeenCalled();
  } finally {
    process.off('unhandledRejection', unhandled);
  }
});
