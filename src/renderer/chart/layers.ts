// Photoshop-style chart background layer order: higher layers cleanly override lower layers inside their shape,
// while transparent areas let lower layers show through. Persisted in localStorage as top-to-bottom IDs.
import { indicatorDef, instanceLabel, type IndicatorInstance } from './indicators';

export const PAPER_ZONES_LAYER = 'paper:zones';
export const LAYER_ORDER_KEY = 'idx-chart.layer-order.v1';

/** Price indicators that paint shaded background areas via LevelsPrimitive. */
export const AREA_INDICATOR_IDS: ReadonlySet<string> = new Set([
  'vwapBands', 'autofib', 'autofibext', 'goldenpocket', 'autoElliott', 'autoChannel', 'autoTrendline',
]);

/** Wide, ultra-faint structural washes that default beneath Trade Zones unless the user moves them up. */
const LOW_PRIORITY_INDICATORS: ReadonlySet<string> = new Set(['autoChannel', 'autoTrendline']);

export const indicatorLayerId = (uid: string): string => `ind:${uid}`;

export type ChartLayerItem = {
  id: string;
  label: string;
  kind: 'paper' | 'indicator';
  uid?: string;
  hidden?: boolean;
};

export function parseLayerOrder(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Resolves the active top-to-bottom layer stack (`result[0]` is painted last / on top).
 * Keeps user-chosen relative order for existing layers and inserts newly added layers at sensible defaults:
 * focused envelopes (VWAP Bands, Fibs) above Trade Zones, and wide faint washes (Trend Channel) below Trade Zones.
 */
export function resolveLayerOrder(
  saved: readonly string[],
  indicators: readonly IndicatorInstance[],
): string[] {
  const areaInds = indicators.filter(i => AREA_INDICATOR_IDS.has(i.id));
  const activeIds = new Set<string>([PAPER_ZONES_LAYER, ...areaInds.map(i => indicatorLayerId(i.uid))]);

  // Preserve saved order for layers that still exist.
  const order: string[] = [];
  const placed = new Set<string>();
  for (const id of saved) {
    if (activeIds.has(id) && !placed.has(id)) {
      order.push(id);
      placed.add(id);
    }
  }

  // Insert Trade Zones if not yet in saved order.
  if (!placed.has(PAPER_ZONES_LAYER)) {
    order.push(PAPER_ZONES_LAYER);
    placed.add(PAPER_ZONES_LAYER);
  }

  // Insert any newly added area indicators: high-priority above Trade Zones, wide washes below Trade Zones.
  for (const inst of areaInds) {
    const id = indicatorLayerId(inst.uid);
    if (placed.has(id)) continue;
    placed.add(id);
    if (LOW_PRIORITY_INDICATORS.has(inst.id)) {
      order.push(id);
    } else {
      const paperIdx = order.indexOf(PAPER_ZONES_LAYER);
      if (paperIdx >= 0) order.splice(paperIdx, 0, id);
      else order.unshift(id);
    }
  }

  return order;
}

/** Moves `id` one slot up (`dir = -1`, toward top) or down (`dir = 1`, toward bottom) in `order`. */
export function moveLayer(order: readonly string[], id: string, dir: -1 | 1): string[] {
  const idx = order.indexOf(id);
  if (idx < 0) return [...order];
  const nextIdx = idx + dir;
  if (nextIdx < 0 || nextIdx >= order.length) return [...order];
  const next = [...order];
  const [item] = next.splice(idx, 1);
  next.splice(nextIdx, 0, item);
  return next;
}

/** Builds display items (top-to-bottom) for the Object Tree Layers section. */
export function buildLayerItems(
  order: readonly string[],
  indicators: readonly IndicatorInstance[],
): ChartLayerItem[] {
  const byUid = new Map(indicators.map(i => [i.uid, i]));
  const items: ChartLayerItem[] = [];
  for (const id of order) {
    if (id === PAPER_ZONES_LAYER) {
      items.push({ id, label: 'Trade Zones (SL / TP)', kind: 'paper' });
      continue;
    }
    if (id.startsWith('ind:')) {
      const uid = id.slice(4);
      const inst = byUid.get(uid);
      const def = inst ? indicatorDef(inst.id) : undefined;
      if (inst && def) {
        items.push({ id, label: instanceLabel(def, inst.params), kind: 'indicator', uid, hidden: inst.hidden });
      }
    }
  }
  return items;
}
