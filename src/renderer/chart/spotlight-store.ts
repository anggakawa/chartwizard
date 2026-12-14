// Clear lines' spotlight for one chart: the moving average under the mouse (on the chart or in the legend) and the one
// clicked to keep it. Held outside React state, like the hover store, so a mouse move restyles series without a render.

/**
 * Lines by `maKey`; the spotlit one is `pinned ?? legend ?? hover`. The legend's hover is its own: lightweight-charts
 * clears the chart's crosshair (and so `hover`) on mouseleave, which fires after the legend value's pointerenter.
 */
export type Spotlight = { hover: string | null; legend: string | null; pinned: string | null };

export type SpotlightStore = {
  /** The same object until something changes, as `useSyncExternalStore` needs. */
  get(): Spotlight;
  spot(): string | null;
  /** The line under the mouse on the chart. */
  setHover(key: string | null): void;
  /** The legend value under the mouse. */
  setLegendHover(key: string | null): void;
  /** Pins `key`, or releases it when it is the one pinned. */
  togglePin(key: string): void;
  clearPin(): void;
  /** Lets go of a hovered or pinned line that is no longer drawn. */
  prune(keys: ReadonlySet<string>): void;
  subscribe(fn: () => void): () => void;
};

export function createSpotlightStore(): SpotlightStore {
  let value: Spotlight = { hover: null, legend: null, pinned: null };
  const listeners = new Set<() => void>();
  const set = (next: Spotlight) => {
    if (next.hover === value.hover && next.legend === value.legend && next.pinned === value.pinned) return;
    value = next;
    for (const fn of listeners) fn();
  };
  const kept = (k: string | null, keys: ReadonlySet<string>) => (k !== null && keys.has(k) ? k : null);
  return {
    get: () => value,
    spot: () => value.pinned ?? value.legend ?? value.hover,
    setHover: hover => set({ ...value, hover }),
    setLegendHover: legend => set({ ...value, legend }),
    togglePin: key => set({ ...value, pinned: value.pinned === key ? null : key }),
    clearPin: () => set({ ...value, pinned: null }),
    prune: keys => set({ hover: kept(value.hover, keys), legend: kept(value.legend, keys), pinned: kept(value.pinned, keys) }),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
