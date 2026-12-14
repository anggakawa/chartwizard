import { expect, it } from 'vitest';
import { getSetting, setSetting } from '../../../src/main/db/settings';
import { KEYS } from '../../../src/main/settings-keys';
import { readAutoUpdate, writeAutoUpdate } from '../../../src/main/update/setting';
import { makeEnv } from '../../helpers/sync-env';

it('update.auto reads as on unless it is exactly off', () => {
  const { db } = makeEnv();
  expect(readAutoUpdate(db)).toBe(true);
  setSetting(db, KEYS.autoUpdate, 'off');
  expect(readAutoUpdate(db)).toBe(false);
  for (const v of ['on', 'OFF', '', 'garbage']) {
    setSetting(db, KEYS.autoUpdate, v);
    expect(readAutoUpdate(db)).toBe(true);
  }
});
it('writeAutoUpdate stores off and on, and reads back', () => {
  const { db } = makeEnv();
  writeAutoUpdate(db, false);
  expect(getSetting(db, KEYS.autoUpdate)).toBe('off');
  expect(readAutoUpdate(db)).toBe(false);
  writeAutoUpdate(db, true);
  expect(getSetting(db, KEYS.autoUpdate)).toBe('on');
  expect(readAutoUpdate(db)).toBe(true);
});
