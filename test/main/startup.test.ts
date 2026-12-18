import { linkSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { appPaths, noticesPath, resolveUserData, sameFile } from '../../src/main/paths';
import {
  claimSingleInstance, corruptCopyName, fatalStartupMessage, headlessDbAction, relaunchArgs, restoreArg, retryWhileBusy, startupDbAction, type InstanceApp,
} from '../../src/main/startup';

it('user data defaults to %APPDATA%/idx-chart and can be overridden', () => {
  expect(resolveUserData({}, 'C:\\Users\\u\\AppData\\Roaming')).toBe(join('C:\\Users\\u\\AppData\\Roaming', 'idx-chart'));
  // An absolute override is taken as given. A drive-letter path is only absolute on Windows;
  // elsewhere `resolve` anchors it to the cwd, which is what the next assertion relies on.
  const absolute = process.platform === 'win32' ? 'D:\\tmp\\ud' : '/var/tmp/ud';
  expect(resolveUserData({ IDX_CHART_USER_DATA: absolute }, 'C:\\x')).toBe(absolute);
  // Made absolute: Electron's setPath refuses a relative path.
  expect(resolveUserData({ IDX_CHART_USER_DATA: 'tmp\\ud' }, 'C:\\x')).toBe(resolve('tmp\\ud'));
  expect(resolveUserData({ IDX_CHART_USER_DATA: '' }, 'C:\\x')).toBe(join('C:\\x', 'idx-chart'));
});
it('appPaths places the database, logs and backups under user data', () => {
  expect(appPaths('U')).toEqual({ dbFile: join('U', 'market.sqlite'), backtestFile: join('U', 'backtest.sqlite'), artharaFile: join('U', 'arthara.sqlite'), orderflowFile: join('U', 'orderflow.sqlite'), intradayFile: join('U', 'intraday.sqlite'), journalFile: join('U', 'journal.sqlite'), logDir: join('U', 'logs'), backupDir: join('U', 'backups') });
});
it('sameFile compares volume and file id, so a hard link counts; a file that is not there is compared by path, ignoring case', () => {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-same-'));
  try {
    const db = join(dir, 'market.sqlite'), other = join(dir, 'other.sqlite'), alias = join(dir, 'alias.sqlite'), missing = join(dir, 'gone.sqlite');
    writeFileSync(db, 'a'); writeFileSync(other, 'a'); linkSync(db, alias);
    expect(sameFile(alias, db)).toBe(true);
    expect(sameFile(db.toUpperCase(), db)).toBe(true);
    expect(sameFile(other, db)).toBe(false);
    expect(sameFile(missing, missing.toUpperCase())).toBe(true);
    expect(sameFile(missing, db)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it('notices come from resources when packaged and from the project root in dev', () => {
  expect(noticesPath({ isPackaged: true, resourcesPath: 'R', appPath: 'A' })).toBe(join('R', 'THIRD_PARTY_NOTICES.md'));
  expect(noticesPath({ isPackaged: false, resourcesPath: 'R', appPath: 'A' })).toBe(join('A', 'THIRD_PARTY_NOTICES.md'));
});
it('a corrupt database offers the newest good backup, or a fresh start when there is none', () => {
  expect(startupDbAction('ok', null)).toEqual({ action: 'open' });
  expect(startupDbAction('missing', 'B')).toEqual({ action: 'open' });
  expect(startupDbAction('corrupt', 'B')).toEqual({ action: 'offer-restore', backup: 'B' });
  expect(startupDbAction('corrupt', null)).toEqual({ action: 'offer-reset' });
});
it('a corrupt file is kept aside under a timestamped name', () => {
  expect(corruptCopyName('C:\\x\\market.sqlite', new Date('2026-10-13T01:02:03Z'))).toBe('C:\\x\\market.sqlite.corrupt-20261013T010203Z');
});
it('claimSingleInstance sets userData before taking the lock and quits when another instance holds it', () => {
  const calls: string[] = [];
  const fake = (locked: boolean): InstanceApp => ({ setPath: (n, p) => { calls.push(`setPath ${n} ${p}`); },
    requestSingleInstanceLock: () => { calls.push('lock'); return locked; }, quit: () => { calls.push('quit'); } });
  expect(claimSingleInstance(fake(true), 'U')).toBe(true);
  expect(calls).toEqual(['setPath userData U', 'lock']);
  calls.length = 0;
  expect(claimSingleInstance(fake(false), 'U')).toBe(false);
  expect(calls).toEqual(['setPath userData U', 'lock', 'quit']);
});
it('restoreArg reads the backup to restore on this start and ignores other arguments', () => {
  expect(restoreArg(['Chartwizard.exe', '--restore-from=D:\\my backups\\b.sqlite'])).toBe('D:\\my backups\\b.sqlite');
  expect(restoreArg(['electron.exe', '.', '--inspect'])).toBeNull();
  expect(restoreArg(['x', '--restore-from='])).toBeNull();
});
it('relaunchArgs drops an earlier restore argument and appends the new one', () => {
  expect(relaunchArgs(['.', '--inspect'], 'D:\\b\\x.sqlite')).toEqual(['.', '--inspect', '--restore-from=D:\\b\\x.sqlite']);
  expect(relaunchArgs(['.', '--restore-from=D:\\old.sqlite', '--inspect'], 'D:\\new.sqlite'))
    .toEqual(['.', '--inspect', '--restore-from=D:\\new.sqlite']);
  expect(relaunchArgs([], 'B')).toEqual(['--restore-from=B']);
});

const errno = (code: string) => Object.assign(new Error(`${code}: resource busy or locked`), { code });
/** An operation that throws `errors` in turn, then returns 'done'; `sleeps` records each wait. */
function scripted(errors: Error[]) {
  const sleeps: number[] = []; let calls = 0;
  const op = () => { calls++; const e = errors.shift(); if (e) throw e; return 'done'; };
  return { op, sleep: async (ms: number) => { sleeps.push(ms); }, sleeps, calls: () => calls };
}

it('retryWhileBusy retries a file still held (EBUSY, EPERM) every 200 ms until it succeeds', async () => {
  const s = scripted([errno('EBUSY'), errno('EPERM'), errno('EBUSY')]);
  await expect(retryWhileBusy(s.op, s.sleep)).resolves.toBe('done');
  expect(s.calls()).toBe(4);
  expect(s.sleeps).toEqual([200, 200, 200]);
});
it('retryWhileBusy gives up after 10 retries and throws the last error', async () => {
  const errors = Array.from({ length: 12 }, (_, i) => Object.assign(errno('EBUSY'), { message: `busy ${i}` }));
  const s = scripted(errors);
  await expect(retryWhileBusy(s.op, s.sleep)).rejects.toThrow('busy 10');
  expect(s.calls()).toBe(11);
  expect(s.sleeps).toHaveLength(10);
});
it('retryWhileBusy throws any other error at once', async () => {
  const s = scripted([errno('ENOENT')]);
  await expect(retryWhileBusy(s.op, s.sleep)).rejects.toThrow('ENOENT');
  const t = scripted([new Error('Backup b.sqlite is corrupt; the database was not restored')]);
  await expect(retryWhileBusy(t.op, t.sleep)).rejects.toThrow('corrupt');
  expect([s.calls(), t.calls(), s.sleeps.length + t.sleeps.length]).toEqual([1, 1, 0]);
});
it('a startup failure names the error and the database file, and offers no restore', () => {
  expect(fatalStartupMessage(new Error('database is locked'), 'C:\\x\\market.sqlite')).toEqual({ title: 'Chartwizard could not start',
    text: 'database is locked\n\nIf another program is using C:\\x\\market.sqlite, close it and start Chartwizard again.' });
  expect(fatalStartupMessage('boom', 'F').text.startsWith('boom\n\n')).toBe(true);
});
it('headless restores the newest good backup, and fails rather than start empty', () => {
  expect(headlessDbAction({ action: 'open' })).toEqual({ action: 'open' });
  expect(headlessDbAction({ action: 'offer-restore', backup: '/b/1.sqlite' })).toEqual({ action: 'restore', backup: '/b/1.sqlite' });
  expect(headlessDbAction({ action: 'offer-reset' })).toEqual({
    action: 'fail', reason: 'The market database is damaged and there is no good backup to restore. The file is left as it is.',
  });
});
