// The foreign-flow step (spec 2026-11-10 §3.4): the last step of a sync. It downloads the trading days idx.co.id has not given yet,
// newest first, and never changes the run's status, kind, failures or price data: all it leaves is a note for the run message.
import { FLOW_EMPTY_DAYS, FLOW_MAX_PER_RUN, FLOW_PAUSE_MS } from '../../shared/foreign-flow';
import type { FlowAttempt, FlowDayResult } from '../../shared/foreign-flow';
import { flowDayStatuses, indexDatesFrom, storeFlowDay } from '../db/foreign-flow';
import { ensureFlowStart, isFlowOn, recordFlowAttempt } from '../flow/settings';
import { report } from './context';
import type { SyncCtx } from './context';
import { addDaysYmd, wibDate } from './dates';

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const days = (n: number): string => (n === 1 ? '1 day' : `${n} days`);

/** The wanted dates still without a flow day, newest first. */
function missingDates(ctx: SyncCtx, start: number): number[] {
  const have = flowDayStatuses(ctx.db, start);
  return indexDatesFrom(ctx.db, start).filter((d) => !have.has(d)).reverse();
}

/** How many wanted days are still without a flow day; 0 when that cannot be read. */
function stillMissing(ctx: SyncCtx, start: number): number {
  try {
    return missingDates(ctx, start).length;
  } catch {
    return 0;
  }
}

function finish(ctx: SyncCtx, attempt: Omit<FlowAttempt, 'at'>, note: string | null): void {
  ctx.flowNote = note;
  try {
    recordFlowAttempt(ctx.db, { at: Math.floor(ctx.now().getTime() / 1000), ...attempt });
  } catch (e) {
    ctx.log.warn(`foreign flow: could not record the attempt: ${messageOf(e)}`);
  }
}

/**
 * Downloads up to `FLOW_MAX_PER_RUN` missing flow days when the feature is on. A refused or failed download ends the loop and keeps
 * what was stored; nothing is retried. It sets `ctx.flowNote` and records the attempt, and it never throws.
 */
export async function flowUpdate(ctx: SyncCtx): Promise<void> {
  if (ctx.flow === undefined || ctx.opts.codes !== undefined) return;
  const source = ctx.flow;
  let start: number | null = null;
  let stored = 0;
  try {
    if (!isFlowOn(ctx.db)) return;
    start = ensureFlowStart(ctx.db);
    if (start === null) return;
    const wanted = missingDates(ctx, start).slice(0, FLOW_MAX_PER_RUN);
    if (wanted.length === 0) {
      finish(ctx, { outcome: 'idle', stored: 0, message: 'nothing to download' }, null);
      return;
    }
    const sleep = ctx.sleep ?? defaultSleep;
    const recentFrom = addDaysYmd(wibDate(ctx.now()), -FLOW_EMPTY_DAYS);
    let stop: FlowDayResult | null = null;
    for (const [i, date] of wanted.entries()) {
      if (i > 0) {
        // Switched off during the step (checked above for the first day): no further request, and the loop ends as after its last day.
        if (!isFlowOn(ctx.db)) break;
        await sleep(FLOW_PAUSE_MS);
        if (!isFlowOn(ctx.db)) break;
      }
      const result = await source.day(date);
      if (result.kind === 'rows') {
        storeFlowDay(ctx.db, date, result.rows, ctx.now().toISOString());
        stored++;
      } else if (result.kind === 'empty') {
        // A recent day's summary may not be published yet: store nothing, so a later run asks again.
        if (date < recentFrom) {
          storeFlowDay(ctx.db, date, [], ctx.now().toISOString());
          stored++;
        }
      } else {
        stop = result;
      }
      report(ctx, 'flow', i + 1, wanted.length);
      if (stop !== null) break;
    }
    if (stop === null) {
      if (stored > 0) finish(ctx, { outcome: 'ok', stored, message: `stored ${days(stored)}` }, `foreign flow: ${days(stored)} stored`);
      else finish(ctx, { outcome: 'ok', stored, message: 'not published yet' }, 'foreign flow: not published yet');
      return;
    }
    const missing = days(stillMissing(ctx, start));
    if (stop.kind === 'refused') {
      finish(ctx, { outcome: 'refused', stored, message: `refused by idx.co.id (HTTP ${stop.status})` }, `foreign flow: refused by idx.co.id, ${missing} still missing`);
    } else if (stop.kind === 'failed') {
      finish(ctx, { outcome: 'failed', stored, message: stop.message }, `foreign flow: ${stop.message}, ${missing} still missing`);
    }
  } catch (e) {
    const message = messageOf(e);
    ctx.log.warn(`foreign flow: ${message}`);
    const missing = start === null ? '' : `, ${days(stillMissing(ctx, start))} still missing`;
    finish(ctx, { outcome: 'failed', stored, message }, `foreign flow: ${message}${missing}`);
  }
}
