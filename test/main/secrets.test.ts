import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Db } from '../../src/main/db/open';
import { openDb } from '../../src/main/db/open';
import { getSetting, setSetting } from '../../src/main/db/settings';
import { clearToken, loadToken, maskToken, saveToken } from '../../src/main/secrets';
import { KEYS, tokenKey } from '../../src/main/settings-keys';
import { fakeSafe } from '../helpers/fake-safe';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

const messageOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('expected the call to throw');
};

it('the settings keys are the exact strings the stored data and the other plans rely on', () => {
  expect(KEYS).toEqual({ accountRefreshToken: 'account.refreshToken', accountEntitlementToken: 'account.entitlementToken', accountEmail: 'account.email',
    provider: 'provider.active', cryptoProvider: 'provider.CC', autoTime: 'sync.autoTime', engineOverrides: 'engine.overrides', watchlist: 'watchlist',
    savedScreens: 'screener.saved', sectorMinValue: 'sectors.minValue', sectorLevel: 'sectors.level', licenseToken: 'license.token', licenseDeviceId: 'license.deviceId',
    licenseLastSeen: 'license.lastSeen', licenseKey: 'license.key', autoUpdate: 'update.auto', addonAutoUpdate: 'addons.autoUpdate', addonDevMode: 'addons.devMode', mcpEnabled: 'mcp.enabled', mcpWrite: 'mcp.write', priceAlerts: 'alerts.price',
    flowEnabled: 'flow.enabled', flowNotice: 'flow.noticeAccepted', flowStart: 'flow.startDate', flowAttempt: 'flow.lastAttempt',
    artharaKey: 'arthara.key', artharaNotice: 'arthara.noticeAccepted', artharaBrokersMode: 'arthara.brokers.mode',
    artharaFlowMode: 'arthara.flow.mode', artharaLiquidMin: 'arthara.liquidMin', artharaBrokersHistory: 'arthara.brokers.history', artharaReserve: 'arthara.reserve',
    fundamentalsSource: 'fundamentals.source', extraSource: 'extra.source', invezgoKey: 'invezgo.key', invezgoNotice: 'invezgo.noticeAccepted', invezgoMode: 'invezgo.mode',
    invezgoHistory: 'invezgo.history', invezgoReserve: 'invezgo.reserve',
    orderflowMode: 'orderflow.mode', orderflowLiquidCount: 'orderflow.liquidCount',
    liveBridgeEnabled: 'liveBridge.enabled', liveBridgePort: 'liveBridge.port', liveBridgeToken: 'liveBridge.token',
    artharaAddonEnabled: 'artharaAddon.enabled', artharaAddonPrevious: 'artharaAddon.previous', artharaAddonCalls: 'artharaAddon.calls', artharaAddonDecisive: 'artharaAddon.decisive', intradaySource: 'intraday.source',
    intradayStore: 'intraday.store', orderflowSource: 'orderflow.source' });
});

it('EODHD\'s token keeps the key it had before providers were pluggable, so a stored token still loads', () => {
  expect(tokenKey('eodhd')).toBe('eodhd.token');
  setSetting(db, 'eodhd.token', fakeSafe.encryptString('OLD-TOKEN-1').toString('base64'));
  expect(loadToken(db, fakeSafe, 'eodhd')).toBe('OLD-TOKEN-1');
});
it('saveToken stores only the encrypted form and loadToken decrypts it', () => {
  expect(saveToken(db, fakeSafe, 'eodhd', 'SECRET123')).toBe('SECRET123');
  const stored = getSetting(db, tokenKey('eodhd'))!;
  expect(stored).not.toContain('SECRET123');
  expect(Buffer.from(stored, 'base64').toString()).not.toContain('SECRET123');
  expect(stored).toBe(fakeSafe.encryptString('SECRET123').toString('base64'));
  expect(loadToken(db, fakeSafe, 'eodhd')).toBe('SECRET123');
});
it('no settings row holds the plain token', () => {
  saveToken(db, fakeSafe, 'eodhd', 'SECRET123');
  expect(JSON.stringify(db.prepare('SELECT key, value FROM settings').all())).not.toContain('SECRET123');
});
it('saveToken trims pasted whitespace and rejects an empty token', () => {
  expect(saveToken(db, fakeSafe, 'eodhd', '  SECRET123\r\n')).toBe('SECRET123');
  expect(loadToken(db, fakeSafe, 'eodhd')).toBe('SECRET123');
  expect(getSetting(db, tokenKey('eodhd'))).toBe(fakeSafe.encryptString('SECRET123').toString('base64'));
  expect(() => saveToken(db, fakeSafe, 'eodhd', ' \n ')).toThrow('API token is empty');
  expect(() => saveToken(db, fakeSafe, 'eodhd', '')).toThrow('API token is empty');
  expect(loadToken(db, fakeSafe, 'eodhd')).toBe('SECRET123');
});
it('refuses to save when secure storage is unavailable', () => {
  const unavailable = { ...fakeSafe, isEncryptionAvailable: () => false };
  expect(messageOf(() => saveToken(db, unavailable, 'eodhd', 'SECRET123'))).toBe('Secure storage is unavailable, so the token was not saved.');
  expect(getSetting(db, tokenKey('eodhd'))).toBeNull();
});
it('a refused save leaves the token that was already stored', () => {
  saveToken(db, fakeSafe, 'eodhd', 'OLD-TOKEN-1');
  expect(() => saveToken(db, { ...fakeSafe, isEncryptionAvailable: () => false }, 'eodhd', 'SECRET123')).toThrow('Secure storage is unavailable');
  expect(loadToken(db, fakeSafe, 'eodhd')).toBe('OLD-TOKEN-1');
});
it('the opt-in plaintext store keeps a session alive when encryption is unavailable', () => {
  const unavailable = { ...fakeSafe, isEncryptionAvailable: () => false };
  process.env.IDX_CHART_ALLOW_PLAINTEXT_STORE = '1';
  try {
    expect(saveToken(db, unavailable, 'eodhd', 'SECRET123')).toBe('SECRET123');
    expect(getSetting(db, tokenKey('eodhd'))).toBe('plain:SECRET123');
    expect(loadToken(db, unavailable, 'eodhd')).toBe('SECRET123');
  } finally {
    delete process.env.IDX_CHART_ALLOW_PLAINTEXT_STORE;
  }
});
it('the plaintext store stays off unless it is explicitly enabled', () => {
  const unavailable = { ...fakeSafe, isEncryptionAvailable: () => false };
  expect(() => saveToken(db, unavailable, 'eodhd', 'SECRET123')).toThrow('Secure storage is unavailable');
  setSetting(db, tokenKey('eodhd'), 'plain:SECRET123');
  expect(loadToken(db, unavailable, 'eodhd')).toBe('SECRET123');
});
it('loadToken returns null when nothing is stored or the blob cannot be decrypted', () => {
  expect(loadToken(db, fakeSafe, 'eodhd')).toBeNull();
  setSetting(db, tokenKey('eodhd'), Buffer.from('garbage').toString('base64'));
  expect(loadToken(db, fakeSafe, 'eodhd')).toBeNull();
});
it('loadToken swallows a failing decryption without echoing anything from it', () => {
  saveToken(db, fakeSafe, 'eodhd', 'SECRET123');
  const failing = { ...fakeSafe, decryptString: () => { throw new Error('cannot decrypt SECRET123'); } };
  expect(loadToken(db, failing, 'eodhd')).toBeNull();
});
it('clearToken removes it; maskToken shows only the last four characters', () => {
  saveToken(db, fakeSafe, 'eodhd', 'SECRET123'); clearToken(db, 'eodhd');
  expect(getSetting(db, tokenKey('eodhd'))).toBeNull();
  expect(loadToken(db, fakeSafe, 'eodhd')).toBeNull();
  expect(maskToken('SECRET123')).toBe('••••••••T123');
  expect(maskToken('abc')).toBe('••••••••');
  expect(maskToken(null)).toBeNull();
});
it('maskToken reveals nothing of a token of four characters or fewer', () => {
  expect(maskToken('abcd')).toBe('••••••••');
  expect(maskToken('abcde')).toBe('••••••••bcde');
  expect(maskToken('')).toBe('••••••••');
});
