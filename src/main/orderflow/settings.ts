// Order flow's collection settings: rows of the market database's `settings` table (spec §4.7). The key and its notice are Invezgo's.
import {
  ORDERFLOW_DEFAULTS, ORDERFLOW_LIQUID_COUNTS, ORDERFLOW_ON_MODE, isOrderflowMode, isOrderflowSource, type OrderflowLiquidCount, type OrderflowSettings,
  type OrderflowSource,
} from '../../shared/orderflow';
import type { Db } from '../db/open';
import { getSetting, setSetting } from '../db/settings';
import { KEYS } from '../settings-keys';

const isLiquidCount = (v: unknown): v is OrderflowLiquidCount => (ORDERFLOW_LIQUID_COUNTS as readonly unknown[]).includes(v);

export { ORDERFLOW_SOURCES, type OrderflowSource } from '../../shared/orderflow';

/** Who collects order flow: the add-on when stored so; anything else, or nothing, is Invezgo. */
export function readOrderflowSource(db: Db): OrderflowSource {
  return getSetting(db, KEYS.orderflowSource) === 'artharaAddon' ? 'artharaAddon' : 'invezgo';
}

/**
 * Stores who collects order flow (R17). Picking a source while order flow is off turns it on with `ORDERFLOW_ON_MODE`. Throws
 * `Error` with a sentence for the user on a value that is no source.
 */
export function writeOrderflowSource(db: Db, source: OrderflowSource): void {
  if (!isOrderflowSource(source)) throw new Error('Order flow comes from Invezgo or the Arthara add-on.');
  db.transaction(() => {
    setSetting(db, KEYS.orderflowSource, source);
    if (readOrderflowSettings(db).mode === 'off') setSetting(db, KEYS.orderflowMode, ORDERFLOW_ON_MODE);
  })();
}

/** A stored value that is missing or not valid reads as its default. */
export function readOrderflowSettings(db: Db): OrderflowSettings {
  const mode = getSetting(db, KEYS.orderflowMode);
  const stored = getSetting(db, KEYS.orderflowLiquidCount);
  const count = stored !== null && /^\d+$/.test(stored) ? Number(stored) : NaN;
  return {
    mode: isOrderflowMode(mode) ? mode : ORDERFLOW_DEFAULTS.mode,
    liquidCount: isLiquidCount(count) ? count : ORDERFLOW_DEFAULTS.liquidCount,
  };
}

/** Validates and stores the given fields; throws `Error` with a sentence for the user on an invalid one. Returns the settings after the write. */
export function writeOrderflowSettings(db: Db, patch: Partial<OrderflowSettings>): OrderflowSettings {
  if (patch.mode !== undefined && !isOrderflowMode(patch.mode)) throw new Error('That is not an order flow collection mode.');
  if (patch.liquidCount !== undefined && !isLiquidCount(patch.liquidCount)) {
    throw new Error(`The most traded stocks to collect are ${ORDERFLOW_LIQUID_COUNTS.join(', ')}.`);
  }
  db.transaction(() => {
    if (patch.mode !== undefined) setSetting(db, KEYS.orderflowMode, patch.mode);
    if (patch.liquidCount !== undefined) setSetting(db, KEYS.orderflowLiquidCount, String(patch.liquidCount));
  })();
  return readOrderflowSettings(db);
}
