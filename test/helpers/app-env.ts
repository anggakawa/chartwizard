import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtharaClient } from '../../src/main/arthara/client';
import { saveArtharaKey } from '../../src/main/arthara/settings';
import type { InvezgoClient } from '../../src/main/invezgo/client';
import { createController, type Controller, type ControllerDeps } from '../../src/main/controller';
import { openArtharaDb } from '../../src/main/db/arthara';
import { openOrderflowDb } from '../../src/main/db/orderflow';
import type { Db } from '../../src/main/db/open';
import { acceptNotice } from '../../src/main/provider-settings';
import { createProvider } from '../../src/main/providers/registry';
import { saveToken } from '../../src/main/secrets';
import type { WorkerClient } from '../../src/main/worker-client';
import type { AppStatus } from '../../src/shared/ipc';
import type { ProviderId } from '../../src/shared/providers';
import { fakeSafe } from './fake-safe';
import { fakeProRuntime } from './pro-engine';
import { makeEnv, NOW, TOKEN, withoutForeignBars, type Env } from './sync-env';
import { inProcessWorker } from './worker';

/** The Arthara key `makeAppEnv({ arthara })` stores unless told otherwise. */
export const ARTHARA_KEY = 'ak_live_test';

export type AppEnv = Env & {
  /** The in-memory `arthara.sqlite` given to the controller; null without the `arthara` option. */
  ax: Db | null;
  /** The in-memory `orderflow.sqlite` given to the controller; null without the `invezgo` option. */
  of: Db | null;
  worker: WorkerClient;
  ctrl: Controller;
  /** Every status the controller pushed, in order. */
  statuses: AppStatus[];
  /** Every `log.setSecrets` call's argument, in order. */
  secrets: (readonly string[])[];
  backupDir: string;
  /** Moves the controller's clock, which starts at `NOW`. */
  setNow(d: Date): void;
  cleanup(): void;
};

/**
 * Plan 2's `makeEnv()` behind a controller: the token (default `TOKEN`; `null` stores none) saved with `fakeSafe`, the fake
 * EODHD as provider, the data notices of `accepted` (default both providers) agreed to, the in-process scan worker unless
 * `worker` is given, and a fresh backup folder. `deps` replaces controller dependencies (say, an `emit` or `log` that throws).
 * The default worker's backtest build is a no-op resolving `{ built: 0, failed: 0 }` (the controller runs one after every rescan);
 * `realBacktest` gives it the real build. Its backtest reads stay real. `arthara` gives the controller (and the in-process worker's
 * screener) an in-memory Arthara database and `client` for every key, with the key (default `ARTHARA_KEY`; `null` stores none) and its agreement stored.
 * `invezgo` (with `arthara`) gives the controller that Invezgo client for every key; the test stores the key and chooses the source.
 * The controller's Pro Research runtime defaults to `fakeProRuntime('2')` (the rules version the add-on records today, so version
 * strings read as they did before the split); `deps.proResearch` replaces it, with `proRuntime()` for the real engine and
 * `() => null` for the app without the add-on.
 */
export function makeAppEnv(o: {
  token?: string | null; accepted?: ProviderId[]; worker?: WorkerClient; realBacktest?: boolean; deps?: Partial<ControllerDeps>;
  arthara?: { client: ArtharaClient; key?: string | null };
  invezgo?: InvezgoClient;
} = {}): AppEnv {
  const env = makeEnv();
  let ax: Db | null = null;
  if (o.arthara) {
    ax = openArtharaDb(':memory:');
    const key = o.arthara.key === undefined ? ARTHARA_KEY : o.arthara.key;
    if (key !== null) saveArtharaKey(env.db, fakeSafe, key);
  }
  const of = o.invezgo !== undefined ? openOrderflowDb(':memory:') : null;
  const client = o.arthara?.client;
  const token = o.token === undefined ? TOKEN : o.token;
  if (token !== null) saveToken(env.db, fakeSafe, 'eodhd', token);
  for (const id of o.accepted ?? ['eodhd', 'yahoo']) acceptNotice(env.db, id);
  const statuses: AppStatus[] = [];
  const secrets: (readonly string[])[] = [];
  let clock = NOW;
  const backupDir = mkdtempSync(join(tmpdir(), 'idxc-ctrl-'));
  const inProcess = (): WorkerClient => {
    const real = inProcessWorker(env.db, env.deps.log, undefined, undefined, ax);
    return o.realBacktest ? real : { ...real, backtest: async () => ({ built: 0, failed: 0 }) };
  };
  const worker = o.worker ?? inProcess();
  const ctrl = createController({
    db: env.db,
    log: { ...env.deps.log, setSecrets: s => { secrets.push(s); } },
    safe: fakeSafe,
    makeProvider: (id, t) => withoutForeignBars(createProvider(id, { token: t, fetch: env.fake.fetch, sleep: async () => {} }), env.fake),
    makeFlow: () => ({ day: async () => ({ kind: 'failed', message: 'no flow source in tests' }) }),
    worker,
    now: () => clock,
    backupDir,
    emit: s => { statuses.push(s); },
    license: () => ({ state: 'active', paidUntil: null }),
    proResearch: () => fakeProRuntime('2'),
    update: () => ({ auto: true, current: '0.0.0', state: { kind: 'unsupported' } }),
    ...(ax !== null && client !== undefined ? { arthara: { ax, makeClient: () => client } } : {}),
    ...(o.invezgo !== undefined ? { invezgo: { makeClient: () => o.invezgo as InvezgoClient } } : {}),
    ...(of !== null ? { orderflow: { of } } : {}),
    ...o.deps,
  });
  return {
    ...env, ax, of, worker, ctrl, statuses, secrets, backupDir,
    setNow: d => { clock = d; },
    cleanup: () => { rmSync(backupDir, { recursive: true, force: true }); ax?.close(); of?.close(); },
  };
}
