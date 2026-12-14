// The only file that imports electron-updater: it configures the real `autoUpdater` and hands the update service the small `UpdaterLike` view of it.
import electronUpdater from 'electron-updater';
import type { Log } from '../log';
import type { UpdaterEvent, UpdaterLike } from '../update/service';

/** The parts of electron-updater's `autoUpdater` this app touches, so tests can pass a fake. */
export type AutoUpdaterLike = Omit<UpdaterLike, 'on'> & {
  on(event: UpdaterEvent | 'update-cancelled', fn: (arg?: any) => void): void;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  logger: unknown;
};

/**
 * Sets the updater to download in the background and never to install on a normal quit (only Restart now installs), and to log through the app's log.
 * electron-updater can also end a download with `update-cancelled`, which it does not report as an error. The returned `on('error', fn)` treats it as one,
 * so the service never stays in `checking` or `downloading`.
 */
export function configureUpdater(au: AutoUpdaterLike, log: Log): UpdaterLike {
  au.autoDownload = true;
  au.autoInstallOnAppQuit = false;
  au.logger = log;
  return {
    checkForUpdates: async () => {
      const result = await au.checkForUpdates();
      // The result carries the download's promise, which rejects when the download fails. That failure already reaches the service through
      // the `error` event, so the promise is handled here to keep it from becoming an unhandled rejection.
      void (result as { downloadPromise?: Promise<unknown> } | null)?.downloadPromise?.catch(() => {});
      return result;
    },
    on(event: UpdaterEvent, fn: (arg?: any) => void): void {
      au.on(event, fn);
      if (event === 'error') au.on('update-cancelled', () => fn(new Error('Update download was cancelled')));
    },
    quitAndInstall: (isSilent, isForceRunAfter) => au.quitAndInstall(isSilent, isForceRunAfter),
  };
}

// electron-updater is CommonJS and defines `autoUpdater` as a lazy getter, which Node's ESM loader cannot see as a named export, so the main bundle
// (ESM) would fail to start with `import { autoUpdater }`. The default import works in both Node and the bundle, and `autoUpdater` is read inside
// `createUpdater` on purpose: the lazy getter builds the real updater, which needs Electron's `app`, so it must run only in packaged builds.
export function createUpdater(log: Log): UpdaterLike {
  return configureUpdater(electronUpdater.autoUpdater, log);
}
