// The `WorkerPort` contract over a utilityProcess-like child. It does not import Electron, so its rules (held messages,
// exactly one exit) are tested with a scripted child; worker-process.ts hands it the real `utilityProcess.fork`.
import { ARTHARA_KEY_ENV } from '../../shared/arthara';
import { PROVIDERS } from '../../shared/providers';
import type { FromWorker, ToWorker } from '../../worker/protocol';
import type { Log } from '../log';
import type { WorkerPort } from '../worker-client';

/** The part of Electron's `UtilityProcess` the port uses; the real one satisfies it structurally. */
export type ChildLike = {
  on(event: 'spawn', listener: () => void): unknown;
  on(event: 'message', listener: (message: any) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  on(event: 'error', listener: (type: string, location: string) => void): unknown;
  postMessage(message: unknown): void;
  kill(): boolean;
};

/**
 * The worker's environment: `env` without any provider's token or the Arthara key, under any spelling of its name (Windows names ignore case),
 * plus the market database file and the backtest store file to open, and the Arthara file to read when main has it open (left unset
 * for null, whatever `env` held). The worker never needs a token.
 */
export function workerEnv(
  env: Readonly<Record<string, string | undefined>>, dbFile: string, backtestFile: string, artharaFile: string | null,
  role?: 'interactive' | 'background',
): Record<string, string | undefined> {
  const dropped = new Set([
    ...PROVIDERS.flatMap(p => (p.tokenEnv === null ? [] : [p.tokenEnv.toUpperCase()])),
    ARTHARA_KEY_ENV,
    'IDX_CHART_ARTHARA_FILE',
    'IDX_CHART_WORKER_ROLE',
  ]);
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) if (!dropped.has(k.toUpperCase())) out[k] = v;
  out.IDX_CHART_DB_FILE = dbFile;
  out.IDX_CHART_BACKTEST_FILE = backtestFile;
  if (artharaFile !== null) out.IDX_CHART_ARTHARA_FILE = artharaFile;
  if (role !== undefined) out.IDX_CHART_WORKER_ROLE = role;
  return out;
}

/** The code `onExit` reports when there is no real one: `fork` threw, the child hit a fatal error, or `kill()` ended it. */
export const NO_EXIT_CODE = -1;

/** Structural port shared by pattern/compute workers and the dedicated DB/sync worker. */
export type GenericWorkerPort<TIn, TOut> = {
  post(m: TIn): void;
  onMessage(cb: (m: TOut) => void): void;
  onExit(cb: (code: number) => void): void;
  kill(): void;
};

/**
 * A port over the child `fork` starts, right away.
 * - `post` before the child's 'spawn' is held, then sent in order; after the exit it is dropped, never thrown.
 * - `onExit` listeners hear exactly one exit per child: the first of its 'exit', a fatal 'error' (Electron sends 'exit'
 *   after it), `fork` throwing, or `kill()`. They hear it on a later microtask, and a listener added after the exit still
 *   hears it, so `createWorkerClient` (which adds its listener after `spawn` returns) never waits on a child that never ran.
 * - Child messages after the exit are ignored.
 */
export function childWorkerPort<TIn = ToWorker, TOut = FromWorker>(fork: () => ChildLike, log?: Log): GenericWorkerPort<TIn, TOut> {
  const messageListeners: ((m: TOut) => void)[] = [];
  const exitListeners: ((code: number) => void)[] = [];
  let held: TIn[] = [];
  let spawned = false;
  let exitCode: number | null = null;

  const tell = (cb: (code: number) => void, code: number): void => queueMicrotask(() => cb(code));
  const exited = (code: number): void => {
    if (exitCode !== null) return;
    exitCode = code;
    for (const cb of exitListeners) tell(cb, code);
  };

  let child: ChildLike | null = null;
  try {
    child = fork();
  } catch (e) {
    log?.error('pattern worker could not start', e);
    exited(NO_EXIT_CODE);
  }
  const c = child;
  c?.on('spawn', () => {
    // Killed (or failed) before it had started: Electron cannot kill a child that has not spawned yet, so do it now.
    if (exitCode !== null) {
      c.kill();
      return;
    }
    spawned = true;
    for (const m of held) c.postMessage(m);
    held = [];
  });
  c?.on('message', m => {
    if (exitCode === null) for (const cb of messageListeners) cb(m as TOut);
  });
  c?.on('exit', code => exited(code));
  // The third argument, a Node diagnostic report, is large and lists the environment; it is never logged.
  c?.on('error', (type, location) => {
    log?.error(`pattern worker ${type} at ${location}`);
    exited(NO_EXIT_CODE);
  });

  return {
    post(m) {
      if (exitCode !== null) return;
      if (spawned) c!.postMessage(m);
      else held.push(m);
    },
    onMessage(cb) {
      messageListeners.push(cb);
    },
    onExit(cb) {
      exitListeners.push(cb);
      if (exitCode !== null) tell(cb, codeOrFallback(exitCode));
    },
    kill() {
      if (exitCode !== null) return;
      if (spawned) c!.kill();
      exited(NO_EXIT_CODE);
    },
  };
}

const codeOrFallback = (c: number): number => c;
