// The Pro Research engine as main hands it to the pattern worker: the entry file, the cache key and the SHA-256 of the entry's
// bytes. The add-on's sources live in the private `addons-pro/` tree, which the public repository does not carry, so a test that
// needs the engine skips when it is absent.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ProResearchRuntime } from '../../src/main/addons/research-contract';

const ENGINE_ENTRY = resolve('addons-pro/pro-research/engine/index.ts');

/** What `worker.setProResearchModule` takes for the add-on's engine, or null when this checkout has no `addons-pro/`. */
export function proEngineModule(): { modulePath: string; cacheKey: string; sha256: string } | null {
  if (!existsSync(ENGINE_ENTRY)) return null;
  return {
    modulePath: ENGINE_ENTRY,
    cacheKey: 'test',
    sha256: createHash('sha256').update(readFileSync(ENGINE_ENTRY)).digest('hex'),
  };
}

/**
 * The add-on's main-process runtime, as `src/main/index.ts` hands it to the controller: the intraday scan and the rules' version.
 * Loaded only when this checkout has the add-on's sources; a test that needs it reads it once at the top of the file and guards
 * itself with `it.skipIf(realProRuntime === null)`, passing `proResearch: () => realProRuntime`.
 */
export async function proRuntime(): Promise<ProResearchRuntime | null> {
  if (!existsSync(ENGINE_ENTRY)) return null;
  const mod = (await import(/* @vite-ignore */ pathToFileURL(ENGINE_ENTRY).href)) as { runtime: ProResearchRuntime };
  return mod.runtime;
}

/** A runtime for the tests that watch only the controller's wiring: a fixed rules version and a scan that is never run. */
export function fakeProRuntime(backtestVersion = 'bt-7'): ProResearchRuntime {
  return {
    apiVersion: 2,
    backtestVersion,
    createIntradayScan: () => ({
      run: () => Promise.reject(new Error('the fake runtime runs no scans')),
      stop: () => {},
      running: false,
    }),
  };
}
