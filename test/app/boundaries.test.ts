import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));

function filesIn(dir: string): string[] {
  const root = join(SRC, dir);
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(name => /\.tsx?$/.test(name))
    .map(name => join(root, name));
}

const rel = (f: string) => relative(SRC, f).split('\\').join('/');

const SPECIFIER = /\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\bimport\s*['"]([^'"]+)['"]/g;
const specifiers = (file: string) =>
  [...readFileSync(file, 'utf8').matchAll(SPECIFIER)].map(m => m[1] ?? m[2] ?? m[3]);

const MAY_IMPORT_ELECTRON = (r: string) => r === 'main/index.ts' || r.startsWith('main/electron/') || r === 'preload/index.ts';
/** `electron` itself or one of its subpath modules (`electron/main`, `electron/renderer`, …). */
const isElectron = (s: string) => s === 'electron' || s.startsWith('electron/');

it('only the composition root, the electron adapters and the preload import electron', () => {
  for (const dir of ['main', 'worker', 'shared', 'engine', 'renderer', 'cli'])
    for (const f of filesIn(dir)) if (!MAY_IMPORT_ELECTRON(rel(f))) expect(specifiers(f).filter(isElectron), rel(f)).toEqual([]);
});

it('only the updater adapter imports electron-updater', () => {
  const isUpdater = (s: string) => s === 'electron-updater' || s.startsWith('electron-updater/');
  for (const dir of ['main', 'worker', 'shared', 'engine', 'renderer', 'cli', 'preload'])
    for (const f of filesIn(dir)) if (rel(f) !== 'main/electron/updater.ts') expect(specifiers(f).filter(isUpdater), rel(f)).toEqual([]);
});

it('the renderer imports only its own files, shared types, the engine API and its UI libraries', () => {
  const BARE = ['react', 'react-dom', 'react-dom/client', 'lightweight-charts'];
  for (const f of filesIn('renderer')) for (const s of specifiers(f)) {
    if (!s.startsWith('.')) { expect(BARE, `${rel(f)} imports ${s}`).toContain(s); continue; }
    const target = rel(resolve(dirname(f), s));
    expect(target.startsWith('renderer/') || target.startsWith('shared/') || target === 'engine/index', `${rel(f)} imports ${s}`).toBe(true);
  }
});

it('src/shared/ipc.ts has only type imports, so the sandboxed preload bundle stays self-contained', () => {
  const f = join(SRC, 'shared', 'ipc.ts');
  if (existsSync(f)) for (const line of readFileSync(f, 'utf8').split('\n').filter(l => /^\s*import\b/.test(l))) expect(line).toMatch(/^\s*import type\b/);
});
