import { expect, it } from 'vitest';
import { ensurePrivateFolder, type FolderFs } from '../../../src/main/headless/data-folder';
import { captureLog } from '../../helpers/log';

const DIR = '/var/lib/chartwizard';
const ME = 1000;

/** A folder `FolderFs` over one directory: absent until `mkdirSync` (which then makes it 0700), or there with `mode` and `uid`. */
function fakeFs(start: { mode: number; uid: number } | null): FolderFs & { calls: string[] } {
  let dir = start;
  const calls: string[] = [];
  return {
    calls,
    mkdirSync(p, o) {
      calls.push(`mkdir ${p} ${o.mode.toString(8)}`);
      dir ??= { mode: 0o40000 | o.mode, uid: ME };
      return undefined;
    },
    statSync(p) {
      if (dir === null) throw Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' });
      return dir;
    },
    chmodSync(p, mode) {
      calls.push(`chmod ${p} ${mode.toString(8)}`);
      if (dir) dir = { ...dir, mode: (dir.mode & ~0o777) | mode };
    },
  };
}

it('creates a missing folder as 0700', () => {
  const fs = fakeFs(null), { log, lines } = captureLog();
  ensurePrivateFolder(DIR, ME, fs, log);
  expect(fs.calls).toEqual([`mkdir ${DIR} 700`]);
  expect(lines).toEqual([]);
});

it('accepts a 0700 folder owned by the user', () => {
  const fs = fakeFs({ mode: 0o40700, uid: ME }), { log, lines } = captureLog();
  ensurePrivateFolder(DIR, ME, fs, log);
  expect(fs.calls.filter(c => c.startsWith('chmod'))).toEqual([]);
  expect(lines).toEqual([]);
});

it('tightens a folder others can read, and says so', () => {
  const fs = fakeFs({ mode: 0o40755, uid: ME }), { log, lines } = captureLog();
  ensurePrivateFolder(DIR, ME, fs, log);
  expect(fs.calls).toContain(`chmod ${DIR} 700`);
  expect(lines).toEqual([`warn tightened ${DIR} to 0700 (was 0755)`]);
});

it('refuses a folder owned by another user', () => {
  const fs = fakeFs({ mode: 0o40700, uid: 0 }), { log } = captureLog();
  expect(() => ensurePrivateFolder(DIR, ME, fs, log)).toThrow(/belongs to another user \(uid 0\)/);
  expect(fs.calls.filter(c => c.startsWith('chmod'))).toEqual([]);
});
