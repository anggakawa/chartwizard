// Static Open-Core boundary audit (`npm run audit:boundary`).
// The repository is audited in one of two modes:
// - public: `addons-pro/` is absent — the exported Apache-2.0 tree. No private tree may exist, and no public file may import
//   one.
// - platform: `addons-pro/` is present — this private repository. The same public import rules apply, plus the Pro Research
//   engine's value-import rules and the proprietary licence files.
// `--core <dir>` (default `.`) reads the public tree — `src/`, `test/` and the public governance files — from a subfolder,
// the checked-out `core/` submodule of the platform repository. The private trees and the mode stay at the working directory;
// specifiers still resolve against the importing file.
// Enforces:
// 1. Moved Pro Research computation never reappears under open-core `src/`.
// 2. Public `src/` and `test/` never import from private `server/`, `addons-pro/`, `scripts/addons/`, `scripts/dev/`,
//    `tools/` or `test-private/` (a path built at runtime is not an import).
// 3. `test/fixtures/` never carries a recorded `openapi.json`.
// 4. Commercial & Arthara flavor files never import from `src/addons/community/`.
// 5. The private Pro Research engine imports values only from `src/shared/` and `src/engine/`
//    (types may come from anywhere in open-core `src/`; a value re-export is a value dependency too; platform mode only).
// 6. Required open-core & proprietary license/governance files exist.
// 7. A file carrying the `@private` marker — a whole line `// @private` or `/* @private */` within its first ten lines,
//    after a UTF-8 BOM and a leading shebang are dropped — is private wherever it lives: no such file may sit under the
//    public `src/` or `test/`, and no public file may import one. A bare `@private/` specifier is private too.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

const args = process.argv.slice(2);
let coreArg = '.';
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--core' && args[i + 1]) {
    coreArg = args[i + 1];
    i += 1;
  } else {
    console.error(`Unknown argument: ${args[i]}\nUsage: node scripts/audit-open-core-boundary.mjs [--core <dir>]`);
    process.exit(2);
  }
}

const root = process.cwd();
const coreRoot = resolve(root, coreArg);
const errors = [];
const addonsProRoot = resolve(root, 'addons-pro');
const serverRoot = resolve(root, 'server');
const srcRoot = resolve(coreRoot, 'src');
const testRoot = resolve(coreRoot, 'test');
const testFixturesRoot = resolve(testRoot, 'fixtures');
const sharedRoot = resolve(coreRoot, 'src', 'shared');
const engineRoot = resolve(coreRoot, 'src', 'engine');
const communityRoot = resolve(coreRoot, 'src', 'addons', 'community');
const FLAVOR_FILES = ['commercial.ts', 'arthara.ts'].map(name => resolve(coreRoot, 'src', 'main', 'addons', 'flavors', name));
const proEngineRoot = resolve(addonsProRoot, 'pro-research', 'engine');
const platformMode = existsSync(addonsProRoot);
const mode = platformMode ? 'platform' : 'public';

/** A path for an error message: relative to the working directory, so a core/ path reads `core/src/...`. */
function displayPath(target) {
  return relative(root, target).replace(/\\/g, '/');
}

function isInside(target, base) {
  const rel = relative(base, target);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/') && !/^[a-zA-Z]:/.test(rel));
}

// These live in addons-pro/pro-research/ now; seeing any of them here means the private engine leaked back into src/.
const MOVED_PATHS = [
  'src/backtest',
  'src/worker/backtest-job.ts',
  'src/worker/backtest-read.ts',
  'src/worker/strategy-read.ts',
  'src/main/intraday/scan.ts',
];

for (const rel of MOVED_PATHS) {
  const target = resolve(coreRoot, rel);
  if (existsSync(target)) {
    errors.push(`Moved private-engine path still exists in open core: ${displayPath(target)}`);
  }
}

// The private trees a public `src/` or `test/` file must never import from.
const PRIVATE_ROOTS = [
  ['server', serverRoot],
  ['addons-pro', addonsProRoot],
  ['scripts/addons', resolve(root, 'scripts', 'addons')],
  ['scripts/dev', resolve(root, 'scripts', 'dev')],
  ['tools', resolve(root, 'tools')],
  ['test-private', resolve(root, 'test-private')],
];

/** The private tree a specifier points into, if any. A path built at runtime is not a specifier. */
function privateTarget(spec, fromFile) {
  const normalized = spec.replace(/\\/g, '/');
  if (normalized.startsWith('.') || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    const resolved = resolve(dirname(fromFile), normalized);
    return PRIVATE_ROOTS.find(([, base]) => isInside(resolved, base))?.[0];
  }
  return PRIVATE_ROOTS.find(([name]) => normalized === name || normalized.startsWith(`${name}/`))?.[0];
}

// The public repo has no private trees, so none of their paths may exist there.
const PUBLIC_FORBIDDEN_PATHS = ['server', 'addons-pro', 'test-private', 'tools', 'deploy', 'scripts/addons', 'scripts/dev'];
if (!platformMode) {
  for (const rel of PUBLIC_FORBIDDEN_PATHS) {
    const target = resolve(coreRoot, rel);
    if (existsSync(target)) {
      errors.push(`Private path must not exist in the public tree: ${displayPath(target)}`);
    }
  }
}

// The governance files ship with the public tree; the proprietary licences live with the private trees, which may be absent.
const REQUIRED_FILES = [
  'LICENSE',
  'NOTICE',
  'TRADEMARK.md',
  'CONTRIBUTING.md',
  'THIRD_PARTY_NOTICES.md',
  'OPEN_CORE_BOUNDARY.md',
].map(rel => [rel, coreRoot]);
if (existsSync(addonsProRoot)) REQUIRED_FILES.push(['addons-pro/LICENSE', root]);
if (existsSync(serverRoot)) REQUIRED_FILES.push(['server/LICENSE', root]);

for (const [rel, base] of REQUIRED_FILES) {
  const target = resolve(base, rel);
  if (!existsSync(target)) {
    errors.push(`Missing required governance/license file: ${displayPath(target)}`);
  }
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function walkSources(dir) {
  return walkFiles(dir).filter(file => /\.(ts|tsx|mts|js|mjs)$/.test(basename(file)));
}

// The marker is a whole line of its own, so a JSDoc `@private` on a class member never matches.
const PRIVATE_MARKER_LINES = ['// @private', '/* @private */'];
const SOURCE_EXTS = ['.ts', '.tsx', '.mts', '.js', '.mjs'];
const markedFiles = new Map();

/** True when the source file carries the `@private` marker in its first ten lines (BOM and shebang dropped). */
function isPrivateMarked(file) {
  if (!/\.(ts|tsx|mts|js|mjs)$/.test(basename(file))) return false;
  if (!existsSync(file) || !statSync(file).isFile()) return false;
  if (!markedFiles.has(file)) {
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/);
    if (lines[0]?.startsWith('#!')) lines.shift();
    markedFiles.set(file, lines.slice(0, 10).some(line => PRIVATE_MARKER_LINES.includes(line.trim())));
  }
  return markedFiles.get(file);
}

/** The file an import specifier names, probing the source extensions the way the bundler resolves them. */
function importedFile(spec, fromFile) {
  const normalized = spec.replace(/\\/g, '/');
  if (!normalized.startsWith('.') && !normalized.startsWith('/') && !/^[a-zA-Z]:/.test(normalized)) return undefined;
  const base = resolve(dirname(fromFile), normalized);
  const candidates = [
    base,
    ...SOURCE_EXTS.map(ext => `${base}${ext}`),
    ...SOURCE_EXTS.map(ext => join(base, `index${ext}`)),
  ];
  return candidates.find(candidate => existsSync(candidate) && statSync(candidate).isFile());
}

// `import ... from`, `export ... from` and side-effect `import` start a line in this codebase. Dynamic `import('...')` may
// appear anywhere; a path assembled at runtime (`import(pathToFileURL(entry).href)`) is not a string literal and stays allowed.
const STATIC_IMPORT_RE = /(?:^|\r?\n)[ \t]*(?:import|export)\s+(?:(?!\()[^'"]*?\bfrom\s+)?['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
// A static `import ... from` whose clause does not start with `type` is a value import.
// `import { a, type B }` also matches (and is a value import), while `import type { B }` does not.
const ENGINE_IMPORT_RE = /(?:^|\r?\n)[ \t]*import\s+(?!type\b)[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g;
// An `export ... from` is a re-export and follows the same rule: a value re-export is a value dependency.
// `export type { B } from` is a type re-export and stays allowed; `export { a, type B } from` is a value re-export.
const ENGINE_EXPORT_RE = /(?:^|\r?\n)[ \t]*export\s+(?!type\b)(?:\{[^}]*\}|\*[^'"\r\n]*?)\s*from\s*['"]([^'"]+)['"]/g;

const srcFiles = walkSources(srcRoot);
const publicFiles = [...srcFiles, ...walkSources(testRoot)];
for (const file of publicFiles) {
  if (isPrivateMarked(file)) {
    errors.push(`Private-marked file in the public tree: ${displayPath(file)}`);
  }
  const text = readFileSync(file, 'utf8');
  const rel = displayPath(file);
  for (const re of [STATIC_IMPORT_RE, DYNAMIC_IMPORT_RE]) {
    for (const match of text.matchAll(re)) {
      const spec = match[1] ?? '';
      if (!spec) continue;
      if (spec.startsWith('@private/') || privateTarget(spec, file)) {
        errors.push(`Boundary violation in ${rel}: public file imports private path "${spec}"`);
      }
      const imported = importedFile(spec, file);
      if (imported && isPrivateMarked(imported)) {
        errors.push(`Boundary violation in ${rel}: public file imports private-marked file "${spec}"`);
      }
      if (
        FLAVOR_FILES.includes(file)
        && spec.startsWith('.')
        && isInside(resolve(dirname(file), spec), communityRoot)
      ) {
        errors.push(`Flavor violation in ${rel}: partner/commercial flavor imports community scraper "${spec}"`);
      }
    }
  }
}

// A recorded vendor OpenAPI document is private data, never a fixture.
for (const file of walkFiles(testFixturesRoot)) {
  if (basename(file) === 'openapi.json') {
    errors.push(`Private recording must not exist in the public tree: ${displayPath(file)}`);
  }
}

const engineFiles = platformMode ? walkSources(proEngineRoot) : [];
for (const file of engineFiles) {
  const text = readFileSync(file, 'utf8');
  const rel = displayPath(file);
  for (const re of [ENGINE_IMPORT_RE, ENGINE_EXPORT_RE]) {
    for (const match of text.matchAll(re)) {
      const spec = match[1];
      if (!spec.startsWith('.')) continue;
      const resolved = resolve(dirname(file), spec);
      if (!isInside(resolved, srcRoot)) continue;
      if (isInside(resolved, sharedRoot) || isInside(resolved, engineRoot)) continue;
      errors.push(`Private engine violation in ${rel}: non-type import or re-export from open-core path "${spec}"`);
    }
  }
}

if (errors.length > 0) {
  console.error(`Open-core boundary audit (${mode} mode) FAILED:`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`Open-core boundary audit (${mode} mode) PASSED (${srcFiles.length} src files checked, ${engineFiles.length} private engine files checked, ${REQUIRED_FILES.length} license/governance files verified).`);
