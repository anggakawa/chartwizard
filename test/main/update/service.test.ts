import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CHECK_EVERY_MS, FIRST_CHECK_MS, createUpdateService } from '../../../src/main/update/service';

function fakeUpdater() {
  const handlers = new Map<string, (a?: any) => void>();
  const calls = { check: 0, install: [] as [boolean, boolean][] };
  let next: () => Promise<unknown> = () => Promise.resolve(null);
  return {
    on: (e: string, f: (a?: any) => void) => { handlers.set(e, f); },
    emit: (e: string, a?: unknown) => handlers.get(e)?.(a),
    checkForUpdates: () => { calls.check++; return next(); },
    quitAndInstall: (s: boolean, f: boolean) => { calls.install.push([s, f]); },
    failNext: (e: Error) => { next = () => Promise.reject(e); },
    succeedNext: () => { next = () => Promise.resolve(null); },
    calls,
  };
}
const CHECKED_AT = Date.UTC(2026, 9, 24, 7, 5);
function setup(o: { auto?: boolean; supported?: boolean; canInstall?: boolean } = {}) {
  const u = fakeUpdater();
  let auto = o.auto ?? true;
  const logs: string[] = [];
  let changes = 0;
  const svc = createUpdateService({
    updater: o.supported === false ? null : u, current: '0.3.0',
    getAuto: () => auto, setAuto: on => { auto = on; },
    canInstall: () => o.canInstall ?? true, now: () => CHECKED_AT,
    log: { info: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m) },
    onChange: () => { changes++; },
  });
  return { u, svc, logs, getAuto: () => auto, changes: () => changes };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A service brought to the `ready` state for 0.4.0. */
function ready(o: Parameters<typeof setup>[0] = {}) {
  const s = setup(o);
  s.u.emit('update-available', { version: '0.4.0' });
  s.u.emit('update-downloaded', { version: '0.4.0' });
  return s;
}

it('an unsupported service never touches the updater', async () => {
  const { u, svc } = setup({ supported: false });
  svc.start();
  await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 2);
  await svc.check();
  const answer = svc.install();
  expect(u.calls.check).toBe(0);
  expect(u.calls.install).toEqual([]);
  expect(svc.status().state).toEqual({ kind: 'unsupported' });
  expect(answer).toBe('not-ready');
});

it('checks 10 s after start and then every 6 hours', async () => {
  const { u, svc } = setup();
  svc.start();
  await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1);
  expect(u.calls.check).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(u.calls.check).toBe(1);
  await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
  expect(u.calls.check).toBe(2);
});

it('with auto off there is no timer, but check() still checks', async () => {
  const { u, svc } = setup({ auto: false });
  svc.start();
  await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 2);
  expect(u.calls.check).toBe(0);
  await svc.check();
  expect(u.calls.check).toBe(1);
});

it('setAuto starts and stops the timer and saves the setting', async () => {
  const { u, svc, getAuto, changes } = setup({ auto: false });
  svc.start();
  expect(svc.setAuto(true).auto).toBe(true);
  expect(getAuto()).toBe(true);
  // The Settings checkbox ignores setAutoUpdate's return value and relies on the status push this triggers.
  expect(changes()).toBe(1);
  await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
  expect(u.calls.check).toBe(1);
  expect(svc.setAuto(false).auto).toBe(false);
  expect(getAuto()).toBe(false);
  await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 2);
  expect(u.calls.check).toBe(1);
});

it('stop clears both the first-check and the repeating timer', async () => {
  const first = setup();
  first.svc.start();
  first.svc.stop();
  await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 2);
  expect(first.u.calls.check).toBe(0);
  const repeating = setup();
  repeating.svc.start();
  await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
  repeating.svc.stop();
  await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 2);
  expect(repeating.u.calls.check).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('events move the state', () => {
  const { u, svc, changes } = setup();
  expect(svc.status().state).toEqual({ kind: 'idle' });
  const seen: number[] = [];
  u.emit('checking-for-update');
  expect(svc.status().state).toEqual({ kind: 'checking' });
  seen.push(changes());
  u.emit('update-available', { version: '0.4.0' });
  expect(svc.status().state).toEqual({ kind: 'downloading', version: '0.4.0', percent: 0 });
  seen.push(changes());
  u.emit('download-progress', { percent: 41.6 });
  expect(svc.status().state).toEqual({ kind: 'downloading', version: '0.4.0', percent: 42 });
  seen.push(changes());
  u.emit('update-downloaded', { version: '0.4.0' });
  expect(svc.status().state).toEqual({ kind: 'ready', version: '0.4.0' });
  seen.push(changes());
  expect(seen).toEqual([1, 2, 3, 4]);
  expect(svc.status()).toEqual({ auto: true, current: '0.3.0', state: { kind: 'ready', version: '0.4.0' } });
});

it('update-not-available gives up-to-date with the time', () => {
  const { u, svc } = setup();
  u.emit('checking-for-update');
  u.emit('update-not-available');
  expect(svc.status().state).toEqual({ kind: 'up-to-date', checkedAt: CHECKED_AT });
});

it('ready stays ready', async () => {
  const { u, svc } = ready();
  const checksWhenReady = u.calls.check;
  u.emit('error', new Error('x'));
  await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
  svc.setAuto(false);
  u.emit('update-not-available');
  u.emit('checking-for-update');
  u.emit('update-available', { version: '0.5.0' });
  await svc.check();
  expect(svc.status().state).toEqual({ kind: 'ready', version: '0.4.0' });
  expect(u.calls.check).toBe(checksWhenReady);
});

it('a timer check after ready does not call the updater', async () => {
  const { u, svc } = setup();
  svc.start();
  u.emit('update-available', { version: '0.4.0' });
  u.emit('update-downloaded', { version: '0.4.0' });
  await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS * 2);
  expect(u.calls.check).toBe(0);
  expect(svc.status().state).toEqual({ kind: 'ready', version: '0.4.0' });
});

it('turning auto off during a download still ends ready', () => {
  const { u, svc } = setup();
  u.emit('update-available', { version: '0.4.0' });
  svc.setAuto(false);
  u.emit('update-downloaded', { version: '0.4.0' });
  expect(svc.status().state).toEqual({ kind: 'ready', version: '0.4.0' });
});

it('a check while checking or downloading is ignored', async () => {
  const { u, svc } = setup();
  u.emit('checking-for-update');
  await svc.check();
  expect(u.calls.check).toBe(0);
  u.emit('update-available', { version: '0.4.0' });
  await svc.check();
  expect(u.calls.check).toBe(0);
});

it('a failed check becomes a one-line error, logged in full', async () => {
  const { u, svc, logs } = setup();
  const text = 'net::ERR_INTERNET_DISCONNECTED\n' + 'x'.repeat(500);
  u.failNext(new Error(text));
  await expect(svc.check()).resolves.toBeDefined();
  expect(svc.status().state).toEqual({ kind: 'error', message: 'net::ERR_INTERNET_DISCONNECTED', checkedAt: CHECKED_AT });
  expect(logs.some(l => l.includes(text))).toBe(true);
});

it('an error event is cut to 120 characters and logged in full', () => {
  const { u, svc, logs } = setup();
  const text = 'e'.repeat(300);
  u.emit('error', new Error(text));
  const state = svc.status().state;
  expect(state.kind === 'error' && state.message.length).toBe(120);
  expect(logs.some(l => l.includes(text))).toBe(true);
});

it('an error that is not an Error is read through String()', async () => {
  const { u, svc } = setup();
  u.failNext('plain failure' as unknown as Error);
  await svc.check();
  expect(svc.status().state).toEqual({ kind: 'error', message: 'plain failure', checkedAt: CHECKED_AT });
});

it('an error does not stop the timer', async () => {
  const { u, svc } = setup();
  svc.start();
  u.failNext(new Error('offline'));
  await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS);
  expect(svc.status().state).toMatchObject({ kind: 'error', message: 'offline' });
  u.succeedNext();
  await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS);
  expect(u.calls.check).toBe(2);
  u.emit('update-not-available');
  expect(svc.status().state).toEqual({ kind: 'up-to-date', checkedAt: CHECKED_AT });
});

it('install answers not-ready before a download', () => {
  const { u, svc } = setup();
  expect(svc.install()).toBe('not-ready');
  u.emit('update-available', { version: '0.4.0' });
  expect(svc.install()).toBe('not-ready');
  expect(u.calls.install).toEqual([]);
});

it('install answers busy while a sync runs', () => {
  const { u, svc } = ready({ canInstall: false });
  expect(svc.install()).toBe('busy');
  expect(u.calls.install).toEqual([]);
});

it('install calls quitAndInstall at most once', () => {
  const { u, svc } = ready();
  expect(svc.install()).toBe('restarting');
  expect(svc.install()).toBe('restarting');
  expect(u.calls.install).toEqual([[true, true]]);
});
