// The on-disk layout of an installed add-on: `<installRoot>/<id>/versions/<version>/` beside a `current.json` that names
// the version to load and the one to roll back to. Every switch writes a temp file and renames it over current.json, so a
// crash leaves either the old or the new pointer, never half a file. Imports no `electron`.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { AddonManifest } from '../../shared/addon-sdk';

/** A folder or file name that cannot leave its parent: everything but letters, digits, dot, dash and underscore becomes `_`. */
export function safeSegment(name: string): string {
  return name.replace(/[^a-z0-9._-]/gi, '_') || '_';
}

/** The version as a directory name: a semver survives unchanged; anything else is made safe and cannot be `.` or `..`. */
export function versionSegment(version: string): string {
  const cleaned = version.replace(/[^0-9A-Za-z._+-]/g, '_');
  return cleaned === '' || /^\.+$/.test(cleaned) ? '_' : cleaned;
}

/** `current.json` as written: the version to load and the one a rollback returns to. */
type CurrentRecord = { version: string | null; previous: string | null };

function readRecord(addonRoot: string): CurrentRecord {
  const file = join(addonRoot, 'current.json');
  if (!existsSync(file)) return { version: null, previous: null };
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; previous?: unknown } | null;
    const name = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
    return { version: name(raw?.version), previous: name(raw?.previous) };
  } catch {
    return { version: null, previous: null };
  }
}

/** The version `current.json` names, or null when there is none (or it is unreadable). */
export function readCurrent(addonRoot: string): string | null {
  return readRecord(addonRoot).version;
}

/** The version recorded for a rollback, or null when there is none. */
export function previousVersion(addonRoot: string): string | null {
  return readRecord(addonRoot).previous;
}

/** The directory one version of an add-on lives in. */
export function versionDir(addonRoot: string, version: string): string {
  return join(addonRoot, 'versions', versionSegment(version));
}

/**
 * Writes `files` and `manifest.json` into `versions/.stage-<random>`, then renames it to `versions/<version>`, replacing a
 * directory of the same version. Returns the version directory. `files` are package-relative forward-slash paths, already
 * checked by `decodePackageFiles`; the resolve check here keeps a caller that skipped it from writing outside too.
 */
export function stageVersion(
  addonRoot: string,
  version: string,
  files: Readonly<Record<string, Buffer | Uint8Array>>,
  manifest: AddonManifest,
): string {
  const versionsRoot = join(addonRoot, 'versions');
  const stage = join(versionsRoot, `.stage-${randomBytes(6).toString('hex')}`);
  const target = versionDir(addonRoot, version);
  const root = resolve(stage);
  mkdirSync(stage, { recursive: true });
  try {
    writeFileSync(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    for (const [path, content] of Object.entries(files)) {
      const file = resolve(stage, path);
      if (!file.startsWith(root + sep)) throw new Error(`Unsafe file path in add-on package: ${path}`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    rmSync(target, { recursive: true, force: true });
    renameSync(stage, target);
    return target;
  } catch (e) {
    rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

/**
 * Points `current.json` at `version`. `previous` defaults to the version it named before (unless that is `version`
 * itself); a caller passing it explicitly records that instead — `null` for a rollback, so it cannot bounce back.
 */
export function switchCurrent(addonRoot: string, version: string, previous?: string | null): void {
  const record = readRecord(addonRoot);
  const next = versionSegment(version);
  const back = previous !== undefined
    ? previous
    : record.version !== null && record.version !== next ? record.version : record.previous;
  mkdirSync(addonRoot, { recursive: true });
  const file = join(addonRoot, 'current.json');
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: next, previous: back === null ? null : versionSegment(back) }, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

/** Deletes every version directory except the current one and the one a rollback would use. */
export function pruneVersions(addonRoot: string): void {
  const versionsRoot = join(addonRoot, 'versions');
  if (!existsSync(versionsRoot)) return;
  const record = readRecord(addonRoot);
  const keep = new Set([record.version, record.previous].filter((v): v is string => v !== null));
  for (const dirent of readdirSync(versionsRoot, { withFileTypes: true })) {
    if (!dirent.isDirectory() || keep.has(dirent.name)) continue;
    rmSync(join(versionsRoot, dirent.name), { recursive: true, force: true });
  }
}
