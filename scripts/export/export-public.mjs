// Allowlist export of the public Apache-2.0 tree (`node scripts/export/export-public.mjs --out <dir>`).
// Keeps the manifest's `include` from `git ls-files` minus `exclude`, copies the kept files into a fresh
// folder, rewrites package.json, and refuses to finish if the export carries a private recording, an
// openapi.json, a denied path, or a secret. Generated files are committed, so the public repo can rerun it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SECRET_PATTERNS = [
  { name: 'PEM private key', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'signing key', regex: /(REGISTRY_SIGNING_KEY|SIGNING_KEY)\s*[=:]\s*['"]?\S{8,}/ },
  { name: 'API token', regex: /\b(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/ },
  { name: 'vendor API key', regex: /(ARTHARA_API_KEY|INVEZGO_API_KEY)\s*[=:]\s*['"]?[A-Za-z0-9_-]{12,}/ },
];

export class ExportError extends Error {
  constructor(errors) {
    super(`Export check failed:\n${errors.map(error => `  - ${error}`).join('\n')}`);
    this.name = 'ExportError';
    this.errors = errors;
  }
}

function normalizePath(file) {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

// Small `**` / `*` matcher: `*` stops at `/`, `**` crosses it, and `**/` may match no directory at all.
function globToRegExp(pattern) {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === '*') {
      if (pattern[i + 1] === '*') {
        i += 1;
        if (pattern[i + 1] === '/') {
          i += 1;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if ('\\^$+.()|{}[]?'.includes(char)) {
      source += `\\${char}`;
    } else {
      source += char;
    }
  }
  return new RegExp(`^${source}$`);
}

function matchesAny(file, patterns) {
  return patterns.some(pattern => globToRegExp(pattern.endsWith('/') ? `${pattern}**` : pattern).test(file));
}

function selectFiles(files, manifest) {
  return [...new Set(files.map(normalizePath).filter(Boolean))]
    .filter(file => matchesAny(file, manifest.include) && !matchesAny(file, manifest.exclude));
}

function gitLsFiles(repoRoot) {
  const result = spawnSync('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`git ls-files failed in ${repoRoot}: ${result.stderr.trim()}`);
  }
  return result.stdout.split('\0').filter(Boolean);
}

function assertCleanWorkingTree(repoRoot) {
  const result = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`git status failed in ${repoRoot}: ${result.stderr.trim()}`);
  }
  if (result.stdout.trim()) {
    throw new Error('Refusing to export: the working tree has uncommitted changes to tracked files');
  }
}

function gitHead(repoRoot) {
  // A fake tree in a test may not be a checkout; the caller's checkout is then the source of the export.
  for (const cwd of [repoRoot, process.cwd()]) {
    const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' });
    if (result.status === 0 && result.stdout.trim()) return result.stdout.trim();
  }
  throw new Error(`Cannot determine the source commit for ${repoRoot}`);
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function recordingHashes(repoRoot) {
  const hashes = new Map();
  const fixtures = resolve(repoRoot, 'test-private', 'fixtures');
  for (const file of walkFiles(fixtures)) {
    const hash = sha256(readFileSync(file));
    if (!hashes.has(hash)) hashes.set(hash, relative(repoRoot, file).replace(/\\/g, '/'));
  }
  return hashes;
}

function rewritePackageJson(text, spec) {
  const pkg = JSON.parse(text);
  pkg.name = spec.name;
  if (!pkg.scripts || typeof pkg.scripts !== 'object' || Array.isArray(pkg.scripts)) pkg.scripts = {};
  for (const name of spec.deleteScripts ?? []) delete pkg.scripts[name];
  for (const [name, command] of Object.entries(spec.setScripts ?? {})) pkg.scripts[name] = command;
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

function secretHits(file, buffer) {
  if (buffer.subarray(0, 8192).includes(0)) return [];
  const hits = [];
  const lines = buffer.toString('utf8').split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    for (const { name, regex } of SECRET_PATTERNS) {
      if (regex.test(lines[index])) hits.push(`${file}:${index + 1}: ${name}`);
    }
  }
  return hits;
}

// The `@private` marker, read the same way the boundary audit reads it — copied rather than imported, because the export
// ships to the public repo and must not depend on the audit. A whole line `// @private` or `/* @private */` within the first
// ten lines of a source file marks it private; a UTF-8 BOM and a leading shebang are dropped before counting.
const PRIVATE_MARKER_LINES = ['// @private', '/* @private */'];

function carriesPrivateMarker(file, buffer) {
  if (!/\.(ts|tsx|mts|js|mjs)$/.test(basename(file))) return false;
  const lines = buffer.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.startsWith('#!')) lines.shift();
  return lines.slice(0, 10).some(line => PRIVATE_MARKER_LINES.includes(line.trim()));
}

function inspectExport({ repoRoot, manifest, selected }) {
  const recordings = recordingHashes(repoRoot);
  const outputs = [];
  const errors = [];

  for (const file of selected) {
    const source = join(repoRoot, ...file.split('/'));
    if (!existsSync(source) || !statSync(source).isFile()) {
      errors.push(`${file}: file is missing from the working tree`);
      continue;
    }

    let data = readFileSync(source);
    if (file === 'package.json' && manifest.packageJson) {
      try {
        data = Buffer.from(rewritePackageJson(data.toString('utf8'), manifest.packageJson), 'utf8');
      } catch (error) {
        errors.push(`${file}: cannot rewrite package.json (${error.message})`);
        continue;
      }
    }
    outputs.push({ file, data });

    if (basename(file) === 'openapi.json') errors.push(`${file}: openapi.json must never be exported`);
    if (matchesAny(file, manifest.denied ?? [])) errors.push(`${file}: denied path`);
    if (carriesPrivateMarker(file, data)) errors.push(`${file}: carries the @private marker`);
    const recording = recordings.get(sha256(data));
    if (recording) errors.push(`${file}: content matches private recording ${recording}`);
    errors.push(...secretHits(file, data));
  }

  return { outputs, errors };
}

function assertEmptyOutDir(outDir) {
  if (!existsSync(outDir)) return;
  if (!statSync(outDir).isDirectory()) throw new Error(`Output path is not a directory: ${outDir}`);
  if (readdirSync(outDir).length > 0) throw new Error(`Output directory is not empty: ${outDir}`);
}

function isOutside(parent, child) {
  const rel = relative(parent, child);
  // `relative` compares case-insensitively on Windows; a different drive comes back absolute.
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function assertOutDirOutsideRepo(root, out) {
  if (!isOutside(root, out) || !isOutside(out, root)) {
    throw new Error(`Refusing to export into ${out}: it overlaps the repository ${root}`);
  }
}

export function exportPublic({ repoRoot, outDir, manifest, files }) {
  const root = resolve(repoRoot);
  const out = resolve(outDir);
  assertOutDirOutsideRepo(root, out);
  let sourceFiles;
  if (files) {
    sourceFiles = files;
  } else {
    assertCleanWorkingTree(root);
    sourceFiles = gitLsFiles(root);
  }
  const selected = selectFiles(sourceFiles, manifest);
  const { outputs, errors } = inspectExport({ repoRoot: root, manifest, selected });
  if (errors.length > 0) throw new ExportError(errors);

  assertEmptyOutDir(out);
  const sourceCommit = gitHead(root);

  mkdirSync(out, { recursive: true });
  for (const { file, data } of outputs) {
    const target = join(out, ...file.split('/'));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  writeFileSync(join(out, 'EXPORT.txt'), `source ${sourceCommit}\nfiles ${outputs.length}\n`);
  return { files: outputs.map(output => output.file) };
}

function main() {
  const args = process.argv.slice(2);
  let outArg;
  let force = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--out') {
      outArg = args[i + 1];
      i += 1;
    } else if (args[i] === '--force') {
      force = true;
    } else {
      throw new Error(`Unknown argument: ${args[i]}`);
    }
  }
  if (!outArg) throw new Error('Usage: node scripts/export/export-public.mjs --out <dir> [--force]');

  const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
  const manifest = JSON.parse(readFileSync(new URL('./public-manifest.json', import.meta.url), 'utf8'));
  const outDir = resolve(outArg);
  assertOutDirOutsideRepo(resolve(repoRoot), outDir);
  if (force) rmSync(outDir, { recursive: true, force: true });
  const { files } = exportPublic({ repoRoot, outDir, manifest });
  console.log(`Exported ${files.length} files to ${outDir}`);
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
