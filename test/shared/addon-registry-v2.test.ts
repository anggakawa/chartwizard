import { describe, expect, it } from 'vitest';
import {
  CATALOG_TTL_SEC, GRANT_TTL_SEC, MAX_PACKAGE_BYTES, canonicalJson, compareVersions, isSafePackagePath,
} from '../../src/shared/addon-registry-v2';

describe('compareVersions', () => {
  it('orders versions by number, not text', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('0.9.9', '0.10.0')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
  });

  it('sorts a prerelease before its release', () => {
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0-beta.1')).toBeGreaterThan(0);
    // Numeric identifiers compare as numbers, and a shorter prerelease before a longer one with the same prefix.
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBeLessThan(0);
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBeLessThan(0);
  });

  it('throws on a malformed version', () => {
    expect(() => compareVersions('1.0', '1.0.0')).toThrow();
    expect(() => compareVersions('1.0.0', 'v1.0.0')).toThrow();
    expect(() => compareVersions('', '1.0.0')).toThrow();
  });
});

describe('canonicalJson', () => {
  it('sorts object keys recursively and leaves arrays in order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } }))
      .toBe('{"a":{"c":[3,{"e":2,"f":1}],"d":2},"b":1}');
  });

  it('is the same text whichever order the keys were built in', () => {
    expect(canonicalJson({ z: [{ b: 1, a: 2 }], y: null })).toBe(canonicalJson({ y: null, z: [{ a: 2, b: 1 }] }));
  });
});

describe('isSafePackagePath', () => {
  it('accepts a relative path inside the package', () => {
    expect(isSafePackagePath('index.mjs')).toBe(true);
    expect(isSafePackagePath('lib/a.mjs')).toBe(true);
  });

  it('refuses escapes, absolute paths, drive letters and colons', () => {
    for (const p of ['../x', 'a/../../x', '/x', '\\x', 'C:x', 'c:/x', 'a:b', '']) {
      expect(isSafePackagePath(p), p).toBe(false);
    }
  });
});

it('pins the package and link limits', () => {
  expect(MAX_PACKAGE_BYTES).toBe(20 * 1024 * 1024);
  expect(GRANT_TTL_SEC).toBe(300);
  expect(CATALOG_TTL_SEC).toBe(7 * 24 * 3600);
});
