import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const YML = new URL('../../electron-builder.yml', import.meta.url);
/** The text of electron-builder.yml, or '' while it is missing, so each test fails on its own assertion. */
const yml = existsSync(YML) ? readFileSync(YML, 'utf8') : '';
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
  main: string;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
};

it('builds an NSIS installer for Windows x64', () => {
  expect(yml).toMatch(/target:\s*nsis/);
  expect(yml).toMatch(/arch:\s*\[x64\]/);
});

it('publishes to the GitHub releases repo and builds with --publish never', () => {
  expect(yml).toMatch(/provider:\s*github/);
  expect(yml).toMatch(/owner:\s*anggakawa/);
  expect(yml).toMatch(/repo:\s*chartwizard-releases/);
  expect(yml).toMatch(/artifactName:\s*Chartwizard-Setup-\$\{version\}\.\$\{ext\}/);
  // Releases stay hand-made: the build writes the release files and never uploads them.
  expect(pkg.scripts.dist).toBe('electron-vite build && electron-builder --win nsis --x64 --publish never');
});

it('ships the N-API better-sqlite3 binary unpacked and never rebuilds it', () => {
  expect(yml).toMatch(/^npmRebuild:\s*false\s*$/m);
  expect(yml).toContain('node_modules/better-sqlite3/**');
  expect(pkg.dependencies).toEqual({   // better-sqlite3 is the exact N-API release Deviation 1 relies on
    '@modelcontextprotocol/sdk': '1.32.2', 'better-sqlite3': '13.0.3', 'electron-updater': '6.8.10', zod: '4.6.7',
  });
});

it('ships THIRD_PARTY_NOTICES.md as a resource for Settings → About', () => {
  expect(yml).toMatch(/from:\s*THIRD_PARTY_NOTICES\.md\s+to:\s*THIRD_PARTY_NOTICES\.md/);
});

it('the app entry is the electron-vite main bundle', () => {
  expect(pkg.main).toBe('./out/main/index.js');
  expect(pkg.scripts.dist).toBe('electron-vite build && electron-builder --win nsis --x64 --publish never');
});

it('ships an Electron with the CVE-2026-115570 fix (44.9.1 or later)', () => {
  const [major, minor, patch] = pkg.devDependencies.electron.split('.').map(Number);
  expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(44_009_001);
});

it('can build an unsigned macOS dmg+zip for arm64', () => {
  expect(yml).toMatch(/^mac:\s*$/m);
  expect(yml).toMatch(/target:\s*dmg/);
  expect(yml).toMatch(/target:\s*zip/);
  expect(yml).toMatch(/arch:\s*\[arm64\]/);
  expect(pkg.scripts['dist:mac']).toBe(
    'electron-vite build && electron-builder --mac dmg zip --arm64 --publish never',
  );
});

it('can build a Linux x64 tar.gz for the VPS', () => {
  expect(yml).toMatch(/^linux:\s*$/m);
  expect(yml).toMatch(/target:\s*tar\.gz/);
  expect(yml).toMatch(/executableName:\s*chartwizard/);
  expect(yml).toMatch(/artifactName:\s*Chartwizard-\$\{version\}-linux-\$\{arch\}\.\$\{ext\}/);
  expect(pkg.scripts['dist:linux']).toBe('electron-vite build && electron-builder --linux tar.gz --x64 --publish never');
});

// The workflow half of this check reads the private repository's linux.yml; it lives in test-private/app/.
it("the README's Linux install makes the sandbox work on Ubuntu 24.04, whose AppArmor forbids unprivileged user namespaces", () => {
  // Without it Chromium aborts at start: "The SUID sandbox helper binary was found, but is not configured correctly".
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const install = readme.slice(readme.indexOf('**2. Install,**'), readme.indexOf('**3. Set up,**'));
  expect(install).toContain('chown root:root /opt/chartwizard/chrome-sandbox');
  expect(install).toContain('chmod 4755 /opt/chartwizard/chrome-sandbox');
  expect(install).not.toContain('If it later fails');
});
