import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// A Windows checkout may turn the file's LF into CRLF (core.autocrlf), while the packages ship theirs with LF.
const lf = (s: string) => s.replace(/\r\n/g, '\n');
const text = lf(readFileSync(new URL('../../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8'));
const inPackage = (pkg: string, file: string) => new URL(`../../node_modules/${pkg}/${file}`, import.meta.url);
/** The package's own licence file, LICENSE, LICENSE.md or (ms) license.md, if it ships one. */
const licenceFile = (pkg: string) => ['LICENSE', 'LICENSE.md', 'license.md'].map(f => inPackage(pkg, f)).find(u => existsSync(u));
const licenceOf = (pkg: string) => lf(readFileSync(licenceFile(pkg) ?? inPackage(pkg, 'LICENSE'), 'utf8')).trim();

it('lists Lightweight Charts with its NOTICE attribution and the Apache-2.0 text', () => {
  expect(text).toContain('## TradingView Lightweight Charts — Apache-2.0');
  expect(text).toMatch(/TradingView Lightweight Charts™\s+Copyright \(.\) 2025 TradingView, Inc\. https:\/\/www\.tradingview\.com\//);
  expect(text).toContain('Version 2.0, January 2004');
});

it('keeps the Plan 1 sections and adds the bundled runtime libraries', () => {
  for (const s of ['TA-Lib', 'cm45t3r/candlestick', 'neurotrader888/TechnicalAnalysisAutomation', 'GregoryMorse/trendln',
    '## React and React DOM — MIT', '## better-sqlite3 — MIT', '## fancy-canvas — MIT', '## scheduler — MIT', '## node-addon-api — MIT'])
    expect(text).toContain(s);
});

it('names React\'s repository', () => {
  expect(text).toContain('**Source:** https://github.com/facebook/react (the `react` and `react-dom` packages)');
});

it('fancy-canvas ships no licence file, so its section carries the MIT terms its package.json declares', () => {
  expect(licenceFile('fancy-canvas')).toBeUndefined();                  // once a version ships one, copy it in instead
  expect(JSON.parse(readFileSync(inPackage('fancy-canvas', 'package.json'), 'utf8')).license).toBe('MIT');
  const react = licenceOf('react'), mitTerms = react.slice(react.indexOf('Permission is hereby'));
  expect(text.slice(text.indexOf('## fancy-canvas — MIT'), text.indexOf('## scheduler — MIT'))).toContain(mitTerms);
});

it('copies the NOTICE byte for byte: the letter in its "(c)" is the Cyrillic U+0441, as upstream writes it', () => {
  expect(text).toContain('TradingView Lightweight Charts™\nCopyright (с) 2025 TradingView, Inc. https://www.tradingview.com/\n');
});

it('names the tslib parts that Lightweight Charts incorporates', () => {
  expect(text).toContain('tslib');
  expect(text).toContain('BSD Zero Clause License');
});

it('carries the licence text of each bundled library as its package ships it', () => {
  for (const pkg of ['lightweight-charts', 'react', 'better-sqlite3', 'scheduler', 'node-addon-api']) expect(text, pkg).toContain(licenceOf(pkg));
});

it('lists electron-updater and its runtime dependencies', () => {
  // semver is the one runtime package npm installs beside electron-updater: the hoisted semver is an older copy that only build tools use.
  const pkgs = ['electron-updater', 'builder-util-runtime', 'debug', 'ms', 'sax', 'fs-extra', 'graceful-fs', 'jsonfile', 'universalify', 'js-yaml', 'argparse',
    'lazy-val', 'lodash.escaperegexp', 'lodash.isequal', 'electron-updater/node_modules/semver', 'tiny-typed-emitter'];
  for (const pkg of pkgs) {
    if (licenceFile(pkg)) { expect(text, pkg).toContain(licenceOf(pkg)); continue; }
    // A package that ships no licence file carries the terms its package.json declares, as fancy-canvas does.
    const { name, license } = JSON.parse(readFileSync(inPackage(pkg, 'package.json'), 'utf8')) as { name: string; license: string };
    expect(license, pkg).toBe('MIT');
    const react = licenceOf('react'), mitTerms = react.slice(react.indexOf('Permission is hereby'));
    const heading = `## ${name} — MIT`, from = text.indexOf(heading);
    expect(from, pkg).toBeGreaterThanOrEqual(0);
    expect(text.slice(from, text.indexOf('\n## ', from + 1)), pkg).toContain(mitTerms);
  }
});
