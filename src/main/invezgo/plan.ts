// Which sessions an Invezgo run reads and in what order, and how a finished session widens a stock's coverage (spec §4.1, §4.5, §4.6). Pure.
import type { Coverage } from '../db/arthara';

/** The done run: a range of consecutive done sessions, both ends included. */
export type DoneRun = { first: number; last: number };

/**
 * The sessions every one of `codes` holds inside its coverage, in each of `coverages` (one map a dataset): sessions that need no
 * download. None when a code has no coverage in a map, or when `codes` is empty.
 */
export function coveredSessions(
  sessions: readonly number[], codes: readonly string[], coverages: readonly ReadonlyMap<string, Coverage>[],
): Set<number> {
  if (codes.length === 0) return new Set();
  let lo = Number.NEGATIVE_INFINITY, hi = Number.POSITIVE_INFINITY;
  for (const coverage of coverages) {
    for (const code of codes) {
      const cov = coverage.get(code);
      if (!cov || cov.first === null || cov.through === null) return new Set();
      lo = Math.max(lo, cov.first);
      hi = Math.min(hi, cov.through);
    }
  }
  return new Set(sessions.filter((s) => s >= lo && s <= hi));
}

/** The newest done session and every done session reached from it through consecutive sessions; null with none done. `sessions`: oldest first. */
export function doneRun(sessions: readonly number[], done: ReadonlySet<number>): DoneRun | null {
  let last = sessions.length - 1;
  while (last >= 0 && !done.has(sessions[last])) last--;
  if (last < 0) return null;
  let first = last;
  while (first > 0 && done.has(sessions[first - 1])) first--;
  return { first: sessions[first], last: sessions[last] };
}

/**
 * The window's sessions that are not done, in the order a run takes them. With a done run: `up`, those newer than it, oldest first,
 * then `down`, those older than it, newest first. Without one, `up` is empty and `down` starts at the newest session.
 */
export function sessionOrder(window: readonly number[], run: DoneRun | null, done: ReadonlySet<number>): { up: number[]; down: number[] } {
  const open = window.filter((s) => !done.has(s));
  if (run === null) return { up: [], down: open.reverse() };
  return { up: open.filter((s) => s > run.last), down: open.filter((s) => s < run.first).reverse() };
}

/**
 * A stock's coverage once the done run is `run`; null when it stays as it is. `clearFloor`: the range was replaced, so what Arthara
 * said about its depth no longer describes it.
 *  - no coverage, or a row that only holds a skip: the run;
 *  - coverage that overlaps the run or touches it (no session lies between them): both, joined;
 *  - coverage that ends before the run with a session between them: the run. The newer range wins, and the older rows are outside
 *    coverage until the run, growing backward, touches them;
 *  - coverage that starts after the run with a session between them: unchanged.
 */
export function widen(
  cov: Coverage | null | undefined, run: DoneRun, sessions: readonly number[],
): { first: number; through: number; clearFloor: boolean } | null {
  if (!cov || cov.first === null || cov.through === null) return { first: run.first, through: run.last, clearFloor: false };
  const { first, through } = cov;
  const between = (a: number, b: number): boolean => sessions.some((s) => s > a && s < b);
  if (through < run.first && between(through, run.first)) return { first: run.first, through: run.last, clearFloor: true };
  if (first > run.last && between(run.last, first)) return null;
  const joined = { first: Math.min(first, run.first), through: Math.max(through, run.last), clearFloor: false };
  return joined.first === first && joined.through === through ? null : joined;
}
