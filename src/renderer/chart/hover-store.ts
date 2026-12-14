// The bar under a chart's crosshair, held outside React state so a mouse move re-renders only what reads it (the legend,
// through useSyncExternalStore), not the whole chart.

export type HoverStore = { get(): number | null; set(i: number | null): void; subscribe(fn: () => void): () => void };

export function createHoverStore(): HoverStore {
  let value: number | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(i) {
      if (i === value) return;
      value = i;
      for (const fn of listeners) fn();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
