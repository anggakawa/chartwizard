// Foreign flow's switch, agreement, start date and last attempt, kept in the settings table.
import { FLOW_NOTICE_VERSION } from '../../shared/data-notice';
import { FLOW_BACKFILL_DAYS, type FlowAttempt, type FlowView } from '../../shared/foreign-flow';
import { flowDayStatuses, indexDatesFrom, newestIndexDates } from '../db/foreign-flow';
import type { Db } from '../db/open';
import { deleteSetting, getJson, getSetting, setJson, setSetting } from '../db/settings';
import { KEYS } from '../settings-keys';

/** Enabled ('on') and the current notice agreed to. */
export function isFlowOn(db: Db): boolean {
  return getSetting(db, KEYS.flowEnabled) === 'on' && getSetting(db, KEYS.flowNotice) === FLOW_NOTICE_VERSION;
}

/** The 60th-newest final index date (the oldest when fewer exist), or null with none. */
function freshStart(db: Db): number | null {
  return newestIndexDates(db, FLOW_BACKFILL_DAYS)[0] ?? null;
}

/** Agrees to the notice, turns on, and resets the start date (left unset with no final index date yet). */
export function enableFlow(db: Db): void {
  db.transaction(() => {
    setSetting(db, KEYS.flowNotice, FLOW_NOTICE_VERSION);
    setSetting(db, KEYS.flowEnabled, 'on');
    const start = freshStart(db);
    if (start !== null) setSetting(db, KEYS.flowStart, String(start));
    else deleteSetting(db, KEYS.flowStart);
  }).immediate();
}

/** Turns off; stored days, the agreement and the start date stay. */
export function disableFlow(db: Db): void {
  setSetting(db, KEYS.flowEnabled, 'off');
}

function storedStart(db: Db): number | null {
  const raw = getSetting(db, KEYS.flowStart);
  const n = raw === null ? NaN : Number(raw);
  return Number.isInteger(n) ? n : null;
}

/** The stored start date, set first when unset; null while there is no final index date. */
export function ensureFlowStart(db: Db): number | null {
  const stored = storedStart(db);
  if (stored !== null) return stored;
  const start = freshStart(db);
  if (start !== null) setSetting(db, KEYS.flowStart, String(start));
  return start;
}

export function recordFlowAttempt(db: Db, a: FlowAttempt): void {
  setJson(db, KEYS.flowAttempt, a);
}

export function flowView(db: Db): FlowView {
  const enabled = isFlowOn(db);
  const lastAttempt = getJson<FlowAttempt>(db, KEYS.flowAttempt);
  const start = storedStart(db);
  if (start === null) return { enabled, stored: 0, wanted: 0, through: null, lastAttempt };
  const statuses = flowDayStatuses(db, start);
  const wanted = indexDatesFrom(db, start);
  let stored = 0;
  let through: number | null = null;
  for (const d of wanted) {
    const s = statuses.get(d);
    if (s === undefined) continue;
    stored++;
    if (s === 'ok') through = d;
  }
  return { enabled, stored, wanted: wanted.length, through, lastAttempt };
}
