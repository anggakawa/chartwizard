import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  previousVersion, pruneVersions, readCurrent, stageVersion, switchCurrent, versionDir,
} from '../../../src/main/addons/install-layout';
import type { AddonManifest } from '../../../src/shared/addon-sdk';

const temps: string[] = [];
afterEach(() => {
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cw-layout-'));
  temps.push(dir);
  return dir;
}

function manifest(version: string): AddonManifest {
  return {
    sdkVersion: 2,
    id: 'acme.test',
    name: 'Acme Test',
    version,
    publisher: 'Acme',
    description: 'A layout test add-on',
    tier: 'community',
    capabilities: ['prices.daily'],
    markets: ['IDX'],
    permissions: [],
    settingsSchema: [],
    main: 'index.mjs',
  };
}

const readCurrentFile = (root: string): unknown => JSON.parse(readFileSync(join(root, 'current.json'), 'utf8'));

describe('add-on install layout', () => {
  it('stages a version, then switches current.json with previous recorded', () => {
    const root = tempRoot();
    expect(readCurrent(root)).toBeNull();
    expect(previousVersion(root)).toBeNull();

    const dir = stageVersion(root, '2.0.0', {
      'index.mjs': Buffer.from('export default {}'),
      'lib/worker.mjs': Buffer.from('worker'),
    }, manifest('2.0.0'));
    expect(dir).toBe(versionDir(root, '2.0.0'));
    expect(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).version).toBe('2.0.0');
    expect(readFileSync(join(dir, 'lib', 'worker.mjs'), 'utf8')).toBe('worker');
    // Staging writes no current.json: the switch is a separate, atomic step.
    expect(existsSync(join(root, 'current.json'))).toBe(false);
    expect(readCurrent(root)).toBeNull();

    switchCurrent(root, '2.0.0');
    expect(readCurrent(root)).toBe('2.0.0');
    expect(previousVersion(root)).toBeNull();
    expect(readCurrentFile(root)).toEqual({ version: '2.0.0', previous: null });
    expect(readdirSync(root).sort()).toEqual(['current.json', 'versions']);
    expect(readdirSync(join(root, 'versions'))).toEqual(['2.0.0']);

    // A second version keeps the old one as `previous`; switching to the version already current keeps that previous.
    stageVersion(root, '2.0.1', { 'index.mjs': Buffer.from('export default {}') }, manifest('2.0.1'));
    switchCurrent(root, '2.0.1');
    expect(readCurrentFile(root)).toEqual({ version: '2.0.1', previous: '2.0.0' });
    switchCurrent(root, '2.0.1');
    expect(readCurrentFile(root)).toEqual({ version: '2.0.1', previous: '2.0.0' });

    // A rollback records no further previous.
    switchCurrent(root, '2.0.0', null);
    expect(readCurrentFile(root)).toEqual({ version: '2.0.0', previous: null });
  });

  it('replaces an existing same-version directory and leaves no staging directory behind', () => {
    const root = tempRoot();
    stageVersion(root, '2.0.0', { 'old.mjs': Buffer.from('old') }, manifest('2.0.0'));
    const dir = stageVersion(root, '2.0.0', { 'new.mjs': Buffer.from('new') }, manifest('2.0.0'));
    expect(readdirSync(dir)).toEqual(['manifest.json', 'new.mjs']);
    expect(readdirSync(join(root, 'versions'))).toEqual(['2.0.0']);
  });

  it('refuses a file path that escapes the version directory and cleans up the stage', () => {
    const root = tempRoot();
    expect(() => stageVersion(root, '2.0.0', { '../evil.mjs': Buffer.from('evil') }, manifest('2.0.0')))
      .toThrow(/unsafe file path/i);
    expect(readdirSync(join(root, 'versions'))).toEqual([]);
    expect(existsSync(join(root, '..', 'evil.mjs'))).toBe(false);
  });

  it('prunes every version except current and previous', () => {
    const root = tempRoot();
    for (const v of ['1.0.0', '1.1.0', '1.2.0']) {
      stageVersion(root, v, { 'index.mjs': Buffer.from(v) }, manifest(v));
    }
    switchCurrent(root, '1.1.0');
    switchCurrent(root, '1.2.0');
    pruneVersions(root);
    expect(readdirSync(join(root, 'versions')).sort()).toEqual(['1.1.0', '1.2.0']);
    // Without a current version nothing is kept.
    rmSync(join(root, 'current.json'));
    pruneVersions(root);
    expect(readdirSync(join(root, 'versions'))).toEqual([]);
  });

  it('reads no current version from a missing or unreadable current.json', () => {
    const root = tempRoot();
    expect(readCurrent(root)).toBeNull();
    expect(previousVersion(root)).toBeNull();
    stageVersion(root, '2.0.0', { 'index.mjs': Buffer.from('x') }, manifest('2.0.0'));
    switchCurrent(root, '2.0.0', '1.9.0');
    expect(previousVersion(root)).toBe('1.9.0');
  });

  it('keeps version directory names inside the add-on root', () => {
    const root = tempRoot();
    const dir = versionDir(root, '..');
    expect(dir.startsWith(resolve(root, 'versions'))).toBe(true);
    expect(versionDir(root, '2.0.0')).toBe(join(root, 'versions', '2.0.0'));
  });
});
