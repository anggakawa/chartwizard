import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../../../src/main/db/open';
import { getSetting, setSetting } from '../../../src/main/db/settings';
import {
  clearInvezgoKey, invezgoReadyKey, isInvezgoNoticeAccepted, loadInvezgoKey, readExtraSource, readInvezgoSettings, saveInvezgoKey,
  writeExtraSource, writeInvezgoSettings,
} from '../../../src/main/invezgo/settings';
import { KEYS } from '../../../src/main/settings-keys';
import { INVEZGO_DEFAULTS } from '../../../src/shared/invezgo';
import { fakeSafe } from '../../helpers/fake-safe';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});

describe('the extra-data source', () => {
  it('is Arthara for an install that never chose, and for a value that is not a source', () => {
    expect(readExtraSource(db)).toBe('arthara');
    setSetting(db, KEYS.extraSource, 'bloomberg');
    expect(readExtraSource(db)).toBe('arthara');
  });

  it('is stored and read back', () => {
    expect(writeExtraSource(db, 'invezgo')).toBe('invezgo');
    expect(readExtraSource(db)).toBe('invezgo');
    expect(() => writeExtraSource(db, 'both')).toThrow('The extra data source is Arthara or Invezgo.');
    expect(readExtraSource(db)).toBe('invezgo');
  });
});

describe('the Invezgo key', () => {
  it('is stored encrypted together with the agreement, and is ready only with both', () => {
    expect(invezgoReadyKey(db, fakeSafe)).toBeNull();
    saveInvezgoKey(db, fakeSafe, '  ivz_secret  ');
    expect(loadInvezgoKey(db, fakeSafe)).toBe('ivz_secret');
    expect(getSetting(db, KEYS.invezgoKey)).not.toContain('ivz_secret');
    expect(isInvezgoNoticeAccepted(db)).toBe(true);
    expect(invezgoReadyKey(db, fakeSafe)).toBe('ivz_secret');
    setSetting(db, KEYS.invezgoNotice, '0');
    expect(invezgoReadyKey(db, fakeSafe)).toBeNull();
  });

  it('refuses an empty key and one with a space inside, storing nothing', () => {
    expect(() => saveInvezgoKey(db, fakeSafe, '   ')).toThrow('API key is empty');
    expect(() => saveInvezgoKey(db, fakeSafe, 'ivz secret')).toThrow('The API key holds a space or a control character.');
    expect(loadInvezgoKey(db, fakeSafe)).toBeNull();
    expect(isInvezgoNoticeAccepted(db)).toBe(false);
  });

  it('is removed without touching the agreement or the settings', () => {
    saveInvezgoKey(db, fakeSafe, 'ivz_secret');
    writeInvezgoSettings(db, { mode: 'daily' });
    clearInvezgoKey(db);
    expect(loadInvezgoKey(db, fakeSafe)).toBeNull();
    expect(isInvezgoNoticeAccepted(db)).toBe(true);
    expect(readInvezgoSettings(db).mode).toBe('daily');
  });
});

describe('the Invezgo settings', () => {
  it('read as off, 20 sessions and a reserve of 2,000 by default, and for stored values that are not valid', () => {
    expect(readInvezgoSettings(db)).toEqual({ mode: 'off', history: 20, reserve: 2000 });
    expect(INVEZGO_DEFAULTS).toEqual({ mode: 'off', history: 20, reserve: 2000 });
    setSetting(db, KEYS.invezgoMode, 'weekly');
    setSetting(db, KEYS.invezgoHistory, '750');
    setSetting(db, KEYS.invezgoReserve, '-5');
    expect(readInvezgoSettings(db)).toEqual(INVEZGO_DEFAULTS);
  });

  it('store the fields of a patch and keep the others', () => {
    expect(writeInvezgoSettings(db, { mode: 'daily', history: 480 })).toEqual({ mode: 'daily', history: 480, reserve: 2000 });
    expect(writeInvezgoSettings(db, { reserve: 0 })).toEqual({ mode: 'daily', history: 480, reserve: 0 });
  });

  it.each([
    [{ mode: 'weekly' }, 'That is not an Invezgo collection mode.'],
    [{ history: 750 }, 'History is 20, 60, 250, 480 sessions.'],
    [{ reserve: 50001 }, 'The reserve is a whole number of requests from 0 to 50000.'],
    [{ reserve: 1.5 }, 'The reserve is a whole number of requests from 0 to 50000.'],
  ])('refuse %o, storing nothing of the patch', (patch, message) => {
    expect(() => writeInvezgoSettings(db, { mode: 'daily', ...(patch as object) })).toThrow(message);
    expect(readInvezgoSettings(db)).toEqual(INVEZGO_DEFAULTS);
  });
});
