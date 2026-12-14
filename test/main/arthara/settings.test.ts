import { beforeEach, describe, expect, it } from 'vitest';
import {
  artharaReadyKey, clearArtharaKey, isArtharaNoticeAccepted, loadArtharaKey, readArtharaSettings, saveArtharaKey, writeArtharaSettings,
} from '../../../src/main/arthara/settings';
import { getSetting, setSetting } from '../../../src/main/db/settings';
import { openDb, type Db } from '../../../src/main/db/open';
import { artharaNoticeParagraphs, ARTHARA_NOTICE_VERSION } from '../../../src/shared/data-notice';
import { fakeSafe } from '../../helpers/fake-safe';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});

const DEFAULTS = { brokersMode: 'open', flowMode: 'open', liquidMin: 1e9, history: 60, reserve: 500 };

describe('the Arthara key and notice', () => {
  it('stores the key encrypted and the agreement with it', () => {
    saveArtharaKey(db, fakeSafe, '  ak_live_abc123\n');
    expect(loadArtharaKey(db, fakeSafe)).toBe('ak_live_abc123');
    expect(getSetting(db, 'arthara.key')).not.toContain('ak_live_abc123');
    expect(getSetting(db, 'arthara.noticeAccepted')).toBe(ARTHARA_NOTICE_VERSION);
    expect(isArtharaNoticeAccepted(db)).toBe(true);
    expect(artharaReadyKey(db, fakeSafe)).toBe('ak_live_abc123');
  });

  it.each(['', '   ', 'ak_live_a\nbc', 'ak live', 'ak_live_\u0000'])('refuses the key %j and stores nothing', key => {
    expect(() => saveArtharaKey(db, fakeSafe, key)).toThrow(/API key/);
    expect(loadArtharaKey(db, fakeSafe)).toBeNull();
    expect(isArtharaNoticeAccepted(db)).toBe(false);
  });

  it('stores nothing when secure storage is unavailable', () => {
    const none = { ...fakeSafe, isEncryptionAvailable: () => false };
    expect(() => saveArtharaKey(db, none, 'ak_live_abc123')).toThrow('Secure storage is unavailable, so the key was not saved.');
    expect(isArtharaNoticeAccepted(db)).toBe(false);
  });

  it('is not ready after the notice version changes', () => {
    saveArtharaKey(db, fakeSafe, 'ak_live_abc123');
    setSetting(db, 'arthara.noticeAccepted', '0');
    expect(isArtharaNoticeAccepted(db)).toBe(false);
    expect(artharaReadyKey(db, fakeSafe)).toBeNull();
    expect(loadArtharaKey(db, fakeSafe)).toBe('ak_live_abc123');
  });

  it('is not ready without a key', () => {
    setSetting(db, 'arthara.noticeAccepted', ARTHARA_NOTICE_VERSION);
    expect(artharaReadyKey(db, fakeSafe)).toBeNull();
  });

  it('removing the key keeps the agreement and the settings', () => {
    saveArtharaKey(db, fakeSafe, 'ak_live_abc123');
    writeArtharaSettings(db, { reserve: 100 });
    clearArtharaKey(db);
    expect(loadArtharaKey(db, fakeSafe)).toBeNull();
    expect(artharaReadyKey(db, fakeSafe)).toBeNull();
    expect(isArtharaNoticeAccepted(db)).toBe(true);
    expect(readArtharaSettings(db).reserve).toBe(100);
  });

  it('has three notice paragraphs', () => {
    expect(artharaNoticeParagraphs()).toHaveLength(3);
  });
});

describe('the Arthara settings', () => {
  it('reads defaults from an empty database', () => {
    expect(readArtharaSettings(db)).toEqual(DEFAULTS);
  });

  it('reads a hand-edited value as its default', () => {
    setSetting(db, 'arthara.brokers.mode', 'hourly');
    setSetting(db, 'arthara.liquidMin', '7');
    setSetting(db, 'arthara.brokers.history', '61');
    setSetting(db, 'arthara.reserve', '-3');
    expect(readArtharaSettings(db)).toEqual(DEFAULTS);
  });

  it('reads stored valid values', () => {
    writeArtharaSettings(db, { brokersMode: 'daily', liquidMin: 5e9, history: 750, reserve: 0 });
    expect(readArtharaSettings(db)).toEqual({ brokersMode: 'daily', flowMode: 'open', liquidMin: 5e9, history: 750, reserve: 0 });
  });

  it('reads and writes the flow mode', () => {
    expect(readArtharaSettings(db).flowMode).toBe('open');
    expect(writeArtharaSettings(db, { flowMode: 'weekly' }).flowMode).toBe('weekly');
    expect(getSetting(db, 'arthara.flow.mode')).toBe('weekly');
    expect(readArtharaSettings(db).brokersMode).toBe('open');
    expect(() => writeArtharaSettings(db, { flowMode: 'hourly' } as never)).toThrow();
    setSetting(db, 'arthara.flow.mode', 'hourly');
    expect(readArtharaSettings(db).flowMode).toBe('open');
  });

  it('writes only the given fields', () => {
    expect(writeArtharaSettings(db, { brokersMode: 'liquidDaily' })).toEqual({ ...DEFAULTS, brokersMode: 'liquidDaily' });
    expect(getSetting(db, 'arthara.liquidMin')).toBeNull();
    expect(readArtharaSettings(db)).toEqual({ ...DEFAULTS, brokersMode: 'liquidDaily' });
  });

  it.each([[{ brokersMode: 'hourly' }], [{ liquidMin: 7 }], [{ history: 61 }], [{ reserve: -1 }], [{ reserve: 1.5 }], [{ reserve: 100001 }]])(
    'refuses %j and writes nothing', patch => {
      expect(() => writeArtharaSettings(db, patch as never)).toThrow();
      expect(readArtharaSettings(db)).toEqual(DEFAULTS);
    });

  it('writes nothing when one field of the patch is invalid', () => {
    expect(() => writeArtharaSettings(db, { brokersMode: 'daily', reserve: -1 })).toThrow();
    expect(getSetting(db, 'arthara.brokers.mode')).toBeNull();
  });
});
