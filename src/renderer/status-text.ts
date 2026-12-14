import { TF_LABEL, type AppStatus } from '../shared/ipc';
import { wibHhMm } from '../shared/live';
import { ymdToIso } from './format';

/** The status bar's text pieces, left to right; the bar joins them with ' · '. */
export function statusSegments(s: AppStatus): string[] {
  const out = [s.latestDate === null ? 'No data yet' : `Data through ${ymdToIso(s.latestDate)}`];
  // The whole market's delayed snapshot, named as such: a chart on a real-time feed shows a later time in its legend.
  if (s.live !== null) out.push(`Delayed quotes ${wibHhMm(s.live.asOf)} WIB · ${s.live.count} stock${s.live.count === 1 ? '' : 's'}`);
  // A sync reports no phase until its first step is done.
  if (s.sync.running) {
    const phase = s.sync.phase === 'flow' ? 'Foreign flow' : s.sync.phase;
    out.push(phase === null ? 'Syncing…' : s.sync.total === 0 ? `Sync (${phase})…` : `Sync (${phase}) ${s.sync.done}/${s.sync.total}`);
  }
  if (s.scan.running) out.push(`Patterns ${s.scan.done}/${s.scan.total}`);
  // Not before the build has counted its stocks: "Backtest 0/0" says nothing.
  if (s.backtest.running && s.backtest.total > 0) out.push(`Backtest ${s.backtest.done}/${s.backtest.total}`);
  if (s.arthara.running) out.push(s.arthara.total === 0 ? 'Arthara…' : `Arthara ${s.arthara.done}/${s.arthara.total}`);
  // Order flow counts stock-sessions; its history part says so, as it can run for a long time.
  if (s.orderflow.running) {
    const what = s.orderflow.part === 'history' ? 'Order flow history' : 'Order flow';
    out.push(s.orderflow.total === 0 ? `${what}…` : `${what} ${s.orderflow.done}/${s.orderflow.total}`);
  }
  // Invezgo counts sessions, where Arthara counts stocks.
  if (s.invezgo.running) {
    // A session is about 190 calls, so the calls show it is working while the session count stands still.
    const calls = s.invezgo.calls > 0 ? ` · ${s.invezgo.calls.toLocaleString('en-US')} calls` : '';
    out.push(s.invezgo.total === 0 ? 'Invezgo…' : `Invezgo ${s.invezgo.done}/${s.invezgo.total} sessions${calls}`);
  }
  // Shown on every tab: a running intraday scan holds back Sync now, the auto-sync and the provider switch.
  const run = s.intradayScan;
  if (run.running) out.push(`Scan ${run.tf === null ? '' : `${TF_LABEL[run.tf]} `}${run.done}/${run.total}`);
  // Not named after the provider: a run before a switch of provider today counts too.
  out.push(`API calls today: ${s.callsToday}`);
  return out;
}
