// The app's view of its own updates: a state machine over a small updater interface. Checks on a timer, downloads in the background, and installs only on Restart now.
// Imports no `electron`; `src/main/electron/updater.ts` supplies the real updater and `index.ts` the clock, the setting and the change callback.
import type { InstallResult, UpdateState, UpdateStatus } from '../../shared/update';
import type { Log } from '../log';

export type UpdaterEvent = 'checking-for-update' | 'update-available' | 'update-not-available' | 'download-progress' | 'update-downloaded' | 'error';
export type UpdaterLike = {
  checkForUpdates(): Promise<unknown>;
  on(event: UpdaterEvent, fn: (arg?: any) => void): void;
  quitAndInstall(isSilent: boolean, isForceRunAfter: boolean): void;
};

export type UpdateServiceDeps = {
  /** Null in a development build, which never checks. */
  updater: UpdaterLike | null;
  /** `app.getVersion()`. */
  current: string;
  getAuto(): boolean;
  setAuto(on: boolean): void;
  /** False while a sync runs. */
  canInstall(): boolean;
  /** Unix milliseconds. */
  now(): number;
  log: Log;
  /** Called whenever the state or the `auto` setting changes. */
  onChange(): void;
};

export type UpdateService = {
  /** With auto on, schedules the first check after `FIRST_CHECK_MS` and one every `CHECK_EVERY_MS` after that. */
  start(): void;
  /** Clears both timers. */
  stop(): void;
  status(): UpdateStatus;
  /** Check now, also what the timer calls. Ignored while checking, downloading or ready. Never rejects: a failure becomes the `error` state. */
  check(): Promise<UpdateStatus>;
  /** Saves the setting and starts or stops the timers. */
  setAuto(on: boolean): UpdateStatus;
  /** Quits and installs the downloaded update, at most once. */
  install(): InstallResult;
};

export const FIRST_CHECK_MS = 10_000;
export const CHECK_EVERY_MS = 6 * 3600_000;
const MAX_MESSAGE = 120;

export function createUpdateService(d: UpdateServiceDeps): UpdateService {
  const updater = d.updater;
  let state: UpdateState = updater === null ? { kind: 'unsupported' } : { kind: 'idle' };
  /** The version the updater last offered; `download-progress` carries no version of its own. */
  let offered: string | null = null;
  let started = false;
  let installing = false;
  let firstTimer: ReturnType<typeof setTimeout> | null = null;
  let repeatTimer: ReturnType<typeof setInterval> | null = null;

  /** Ready is final for the rest of the run: nothing replaces it. */
  function set(next: UpdateState): void {
    if (state.kind === 'ready' || state.kind === 'unsupported') return;
    state = next;
    d.onChange();
  }

  function status(): UpdateStatus {
    return { auto: d.getAuto(), current: d.current, state };
  }

  /** The first line of the error text, cut short; the full error goes to the log. */
  function fail(e: unknown): void {
    const text = e instanceof Error ? e.message : String(e);
    d.log.warn(`Update check failed: ${text}`, e);
    set({ kind: 'error', message: text.split(/\r?\n/, 1)[0].slice(0, MAX_MESSAGE), checkedAt: d.now() });
  }

  async function check(): Promise<UpdateStatus> {
    if (updater === null || state.kind === 'checking' || state.kind === 'downloading' || state.kind === 'ready') return status();
    try {
      await updater.checkForUpdates();
    } catch (e) {
      fail(e);
    }
    return status();
  }

  function clearTimers(): void {
    if (firstTimer !== null) clearTimeout(firstTimer);
    if (repeatTimer !== null) clearInterval(repeatTimer);
    firstTimer = null;
    repeatTimer = null;
  }

  /** (Re)starts the timers when this service is started, supported and set to check automatically; otherwise leaves none. */
  function schedule(): void {
    clearTimers();
    if (!started || updater === null || !d.getAuto()) return;
    firstTimer = setTimeout(() => {
      firstTimer = null;
      void check();
      repeatTimer = setInterval(() => void check(), CHECK_EVERY_MS);
    }, FIRST_CHECK_MS);
  }

  if (updater !== null) {
    updater.on('checking-for-update', () => set({ kind: 'checking' }));
    updater.on('update-available', (info) => {
      offered = String(info?.version ?? '');
      set({ kind: 'downloading', version: offered, percent: 0 });
    });
    updater.on('download-progress', (p) => {
      if (offered !== null) set({ kind: 'downloading', version: offered, percent: Math.round(p?.percent ?? 0) });
    });
    updater.on('update-downloaded', (info) => set({ kind: 'ready', version: String(info?.version ?? offered ?? '') }));
    updater.on('update-not-available', () => set({ kind: 'up-to-date', checkedAt: d.now() }));
    updater.on('error', fail);
  }

  return {
    start() {
      started = true;
      schedule();
    },
    stop() {
      started = false;
      clearTimers();
    },
    status,
    check,
    setAuto(on) {
      d.setAuto(on);
      schedule();
      d.onChange();
      return status();
    },
    install() {
      if (updater === null || state.kind !== 'ready') return 'not-ready';
      if (installing) return 'restarting';
      if (!d.canInstall()) return 'busy';
      installing = true;
      updater.quitAndInstall(true, true);
      return 'restarting';
    },
  };
}
