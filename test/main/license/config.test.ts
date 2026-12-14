import { createHash, createPublicKey } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addonTrust, PRODUCTION_KEYS, TRUSTED_ADDON_KEYS, TRUSTED_REGISTRY_KEYS } from '../../../src/main/license/config';

/** The kid `generateSigningKey` gives a public key: the first 8 hex characters of the SHA-256 of its DER. */
function kidOf(pem: string): string {
  return createHash('sha256').update(createPublicKey(pem).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 8);
}

describe('production trust sets', () => {
  it.each([
    ['licence', PRODUCTION_KEYS],
    ['add-on', TRUSTED_ADDON_KEYS],
    ['registry', TRUSTED_REGISTRY_KEYS],
  ])('every %s key is an Ed25519 public key filed under its own kid', (_name, keys) => {
    expect(Object.keys(keys).length).toBeGreaterThan(0);
    for (const [kid, pem] of Object.entries(keys)) {
      expect(createPublicKey(pem).asymmetricKeyType).toBe('ed25519');
      expect(kidOf(pem)).toBe(kid);
    }
  });

  it('keeps the licence, add-on and registry keys apart', () => {
    const all = [PRODUCTION_KEYS, TRUSTED_ADDON_KEYS, TRUSTED_REGISTRY_KEYS].flatMap(keys => Object.values(keys).map(kidOf));
    expect(new Set(all).size).toBe(all.length);
  });

  it('a packaged build trusts only the production add-on and registry keys, whatever the env says', () => {
    const env = { IDX_CHART_ADDON_TEST_KEY: 'x', IDX_CHART_REGISTRY_TEST_KEY: 'y' };
    expect(addonTrust(env, true)).toEqual({ addonKeys: TRUSTED_ADDON_KEYS, registryKeys: TRUSTED_REGISTRY_KEYS });
  });
});
