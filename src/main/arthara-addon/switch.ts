// Moves the user's data-source picks to the add-on when it starts serving, and back when it stops (spec §6.5, §6.6).
// The picks are kept as JSON under KEYS.artharaAddonPrevious while the add-on serves.
import { addonServes, type AddonState } from '../../shared/arthara-addon';
import type { DataKind } from '../../shared/data-sources';
import type { Db } from '../db/open';
import { deleteSetting, getSetting, setSetting } from '../db/settings';
import { invezgoReadyKey } from '../invezgo/settings';
import { readOrderflowSettings } from '../orderflow/settings';
import { ORDERFLOW_ON_MODE } from '../../shared/orderflow';
import type { SafeStorageLike } from '../secrets';
import { KEYS } from '../settings-keys';

/** On unless stored as exactly '0', so the Arthara live data add-on is open to everyone by default. */
export function readAddonEnabled(db: Db): boolean {
  return getSetting(db, KEYS.artharaAddonEnabled) !== '0';
}

/**
 * What was stored under a pick before the add-on took over; null when nothing was. `orderflowMode` is there only when the switch
 * turned order flow on (its mode was `off`): what the mode was stored as, null when it was unset.
 */
type Saved = { brokers: string | null; orderflow: string | null; intraday: string | null; orderflowMode?: string | null };

/** The picks the add-on takes over. Intraday prices belong to the `prices` kind. */
const PICKS: { field: 'brokers' | 'orderflow' | 'intraday'; kind: DataKind; key: string; addon: string }[] = [
  { field: 'brokers', kind: 'brokers', key: KEYS.extraSource, addon: 'artharaAddon' },
  { field: 'orderflow', kind: 'orderflow', key: KEYS.orderflowSource, addon: 'artharaAddon' },
  { field: 'intraday', kind: 'prices', key: KEYS.intradaySource, addon: 'artharaAddon' },
];

function readSaved(db: Db): Saved | null {
  const raw = getSetting(db, KEYS.artharaAddonPrevious);
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<Record<keyof Saved, unknown>>;
    const pick = (x: unknown): string | null => (typeof x === 'string' ? x : null);
    return {
      brokers: pick(v.brokers), orderflow: pick(v.orderflow), intraday: pick(v.intraday),
      ...('orderflowMode' in v ? { orderflowMode: pick(v.orderflowMode) } : {}),
    };
  } catch {
    // An unreadable record restores nothing, and is cleared like any other.
    return { brokers: null, orderflow: null, intraday: null };
  }
}

/**
 * Applies what a change of the add-on's state means for the picks. Entering `active` or `grace` saves the current picks and
 * picks the add-on, except for order flow while an Invezgo key is saved; order flow moved to the add-on while its mode is `off`
 * is turned on too. Leaving them restores each pick that is still the add-on (one the user changed by hand is kept), with the
 * order-flow mode the switch changed, and clears the record. Idempotent: while a record exists, serving again changes
 * nothing, and with no record there is nothing to restore. `_from` is the last decisive state, kept for the caller's sake: the
 * record, not the state, tells whether the picks were switched.
 */
export function applyAddonSwitch(db: Db, safe: SafeStorageLike, _from: AddonState, to: AddonState): { switched: DataKind[]; restored: DataKind[] } {
  const switched: DataKind[] = [];
  const restored: DataKind[] = [];
  const saved = readSaved(db);
  db.transaction(() => {
    if (addonServes(to)) {
      if (saved !== null) return;
      const keep = invezgoReadyKey(db, safe) !== null;
      const record: Saved = { brokers: null, orderflow: null, intraday: null };
      for (const p of PICKS) {
        if (p.field === 'orderflow' && keep) continue;
        const now = getSetting(db, p.key);
        // A pick that already is the add-on is saved as unset, so leaving it falls back to the provider's own.
        record[p.field] = now === p.addon ? null : now;
        setSetting(db, p.key, p.addon);
        switched.push(p.kind);
        // Order flow from the add-on is drawn only while order flow is on (R17).
        if (p.field === 'orderflow' && readOrderflowSettings(db).mode === 'off') {
          record.orderflowMode = getSetting(db, KEYS.orderflowMode);
          setSetting(db, KEYS.orderflowMode, ORDERFLOW_ON_MODE);
        }
      }
      setSetting(db, KEYS.artharaAddonPrevious, JSON.stringify(record));
    } else if (saved !== null) {
      for (const p of PICKS) {
        if (getSetting(db, p.key) !== p.addon) continue;
        const before = saved[p.field];
        if (before === null) deleteSetting(db, p.key);
        else setSetting(db, p.key, before);
        restored.push(p.kind);
        if (p.field === 'orderflow' && saved.orderflowMode !== undefined) {
          if (saved.orderflowMode === null) deleteSetting(db, KEYS.orderflowMode);
          else setSetting(db, KEYS.orderflowMode, saved.orderflowMode);
        }
      }
      deleteSetting(db, KEYS.artharaAddonPrevious);
    }
  })();
  return { switched, restored };
}

/**
 * The function for the status service's `onChange`. It remembers the last decisive state and passes it as `from`. An
 * `unreachable` state is skipped whole: a network blip never flips the user's sources. `initial` is the state a fresh service
 * reports before its first refresh, so a first `active` after start-up applies the switch. It never throws: a failure goes to
 * `warn`, so the caller's status push and stream sync after it still run.
 */
export function createAddonSwitcher(
  db: Db, safe: SafeStorageLike, initial: AddonState = 'none', apply: typeof applyAddonSwitch = applyAddonSwitch,
  warn: (message: string) => void = () => {},
): (to: AddonState) => void {
  let last = initial;
  return to => {
    if (to === 'unreachable') return;
    const from = last;
    last = to;
    try {
      apply(db, safe, from, to);
    } catch (e) {
      warn(`the add-on could not switch the data sources: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
}
