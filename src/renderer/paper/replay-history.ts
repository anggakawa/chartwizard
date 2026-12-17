// Bounded snapshot stack for Bar Replay Rewind.
import type { PaperState } from '../../shared/paper';

export const MAX_REWIND_STEPS = 200;

/** Immutable state captured before stepping forward, restored atomically by stepBack. */
export type ReplaySnapshot = {
  cutIdx: number;
  paperState: PaperState;
  equityLen: number;
};

/** Returns a new stack with `snap` appended, discarding the oldest entries past `max`. */
export function pushRewind(
  stack: readonly ReplaySnapshot[],
  snap: ReplaySnapshot,
  max = MAX_REWIND_STEPS,
): ReplaySnapshot[] {
  const next = [...stack, snap];
  return next.length > max ? next.slice(next.length - max) : next;
}

/** Returns the stack without its top snapshot and the popped snapshot (null when empty). */
export function popRewind(stack: readonly ReplaySnapshot[]): { stack: ReplaySnapshot[]; snap: ReplaySnapshot | null } {
  if (stack.length === 0) return { stack: [], snap: null };
  return { stack: stack.slice(0, -1), snap: stack[stack.length - 1] };
}
