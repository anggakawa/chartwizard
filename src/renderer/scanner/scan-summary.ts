// The Scanner tab's intraday scan button and the line under it: what the last scan covered and how it ended. Pure: no DOM, no window.
import type { AppStatus, IntradayScanInfo, IntradayScanOutcome, ScannerTf } from '../../shared/ipc';
import { isScanIntradayTf, type ScanIntradayTf } from '../../shared/intraday';
import { wibHhMm } from '../../shared/live';
import { SCAN_ABORTED, SCAN_NOTHING, SCAN_RUNNING_TITLE, SCAN_SYNC_TITLE } from '../copy';
import { fmtRp } from '../format';

/** The lowest traded-value floor a scan runs with, in rupiah, whatever the box says. */
const MIN_SCAN_FLOOR = 1e9;
const WIB_OFFSET_S = 7 * 3600;

/** The Jakarta calendar day of a Unix-seconds time as yyyy-mm-dd, from UTC plus seven hours (never the machine's time zone). */
function wibDay(unixSeconds: number): string {
  return new Date((unixSeconds + WIB_OFFSET_S) * 1000).toISOString().slice(0, 10);
}

/**
 * The summary of the last `tf` scan: `info` is null before the first one, `boxValue` the box's traded value in rupiah and `now`
 * the clock. A scan on other pattern settings or an older engine version is only asked to be redone. The time reads `HH:MM WIB` on the day of `now` and
 * carries its date before that.
 */
export function scanSummary(tf: ScanIntradayTf, info: IntradayScanInfo | null, boxValue: number, now: Date): string {
  const floor = Math.max(boxValue, MIN_SCAN_FLOOR);
  if (info === null) return `No ${tf} scan yet. One runs after each sync, or press Scan ${tf} for stocks trading ${fmtRp(floor)} a day and up.`;
  if (!info.current) return `The last ${tf} scan was made with other pattern settings or an older app version. Scan again.`;
  const day = wibDay(info.at);
  const when = `${day === wibDay(now.getTime() / 1000) ? '' : `${day} `}${wibHhMm(info.at)} WIB`;
  const reached = info.scanned + info.failed;
  const at = fmtRp(info.minAvgValue);
  let line: string;
  if (info.ended === 'done') line = `Scanned ${when} · ${info.total} stocks at ${at} a day and up${info.failed > 0 ? ` · ${info.failed} failed` : ''}`;
  else if (info.ended === 'stopped') line = `Scan stopped at ${reached} of ${info.total} stocks · ${when} · ${at} a day and up`;
  else line = `Yahoo Finance stopped answering at ${reached} of ${info.total} stocks · ${when} · ${at} a day and up`;
  return floor < info.minAvgValue ? `${line} · Stocks under ${at} are not scanned yet` : line;
}

/** The Scan button (null when Stop takes its place, and on 1D and 1W), the Stop button (null when no scan runs), and the progress text beside them. */
export type ScanControls = {
  scan: { label: string; disabled: boolean; title?: string } | null; stop: { label: string; disabled: boolean } | null; progress: string | null;
};

/**
 * The scan controls beside the timeframe switch on `tf`, or null for none. While a scan of `tf` runs, Stop takes the Scan
 * button's place; a scan of another timeframe is named in the progress, with Stop beside it so any timeframe can stop it, and
 * leaves an intraday timeframe's Scan button disabled. On 1D and 1W there is no Scan button, so they show only a running scan.
 * `starting` holds from the click until the scan call settles, so a double click starts one scan; `stopping` from the Stop click
 * until the scan ends, while the requests in flight finish.
 */
export function scanControls(
  tf: ScannerTf, run: AppStatus['intradayScan'], syncing: boolean, boxValid: boolean, starting: boolean, stopping: boolean,
): ScanControls | null {
  const intraday = isScanIntradayTf(tf);
  if (run.running) {
    const own = run.tf === null || run.tf === tf;
    return {
      scan: own || !intraday ? null : { label: `Scan ${tf}`, disabled: true, title: SCAN_RUNNING_TITLE },
      stop: stopping ? { label: 'Stopping…', disabled: true } : { label: 'Stop', disabled: false },
      progress: own ? `Scanning ${run.done} of ${run.total}` : `Scanning ${run.tf}: ${run.done} of ${run.total}`,
    };
  }
  if (!intraday) return null;
  return { scan: { label: `Scan ${tf}`, disabled: syncing || !boxValid || starting, title: syncing ? SCAN_SYNC_TITLE : undefined }, stop: null, progress: null };
}

/** What the tab says about how its scan ended, or null for nothing: a scan Yahoo cut off, or one that fetched no stock at all. */
export function scanOutcomeMessage(outcome: IntradayScanOutcome): string | null {
  if (outcome.ended === 'aborted') return SCAN_ABORTED;
  return outcome.scanned === 0 && outcome.failed > 0 ? SCAN_NOTHING : null;
}
