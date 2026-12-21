// Reordering the indicators by dragging their legend rows: where a dragged row lands, the saved list's new order, and the
// pane moves that bring the indicator panes into that order. Pure: the legend, `useIndicators` and the chart view apply them.

/** `list` with item `uid` moved to index `to` (clamped); `list` itself when it does not move or is not there. */
export function moveInstance<T extends { uid: string }>(list: readonly T[], uid: string, to: number): T[] {
  const from = list.findIndex(i => i.uid === uid);
  const at = Math.max(0, Math.min(list.length - 1, to));
  if (from < 0 || from === at) return list as T[];
  const next = [...list];
  next.splice(at, 0, ...next.splice(from, 1));
  return next;
}

/** `list` with `uid` moved to where `shown[to]` (clamped) is: `shown` is the part of `list` the user sees and drags in. */
export function moveAmongShown<T extends { uid: string }>(list: readonly T[], shown: readonly { uid: string }[], uid: string, to: number): T[] {
  const target = shown[Math.max(0, Math.min(shown.length - 1, to))];
  return target ? moveInstance(list, uid, list.findIndex(i => i.uid === target.uid)) : list as T[];
}

/** The gap a row dropped at `y` goes into: how many rows' midpoints are above it (0 is before the first row). */
export function dropSlot(mids: readonly number[], y: number): number {
  return mids.filter(m => m < y).length;
}

/** The index a row dragged from `from` ends at when dropped into gap `slot`: the gaps after it shift up by one. */
export const slotToIndex = (from: number, slot: number) => (slot > from ? slot - 1 : slot);

/**
 * The moves (each an array move: take `uid` out, put it at `to`) that turn the panes' order `current` into `wanted`, both as
 * uids from the first indicator pane down, in the order they are to be made.
 */
export function paneMoves(current: readonly string[], wanted: readonly string[]): { uid: string; to: number }[] {
  const sim = [...current];
  const moves: { uid: string; to: number }[] = [];
  wanted.forEach((uid, to) => {
    const from = sim.indexOf(uid);
    if (from < 0 || from === to) return;
    sim.splice(to, 0, ...sim.splice(from, 1));
    moves.push({ uid, to });
  });
  return moves;
}
