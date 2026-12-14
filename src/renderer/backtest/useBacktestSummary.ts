// The backtest's per-pattern records for the Scanner and the chart sidebar: loaded on a Pro licence and again each time a build ends
// or the engine settings change.
import { useEffect, useRef, useState } from 'react';
import type { BacktestSummary } from '../../shared/backtest';
import type { AppStatus } from '../../shared/ipc';
import { isProState } from '../../shared/license';
import { api } from '../api';

/**
 * The summary on a Pro licence, loaded once and again each time a build ends or the engine version changes; null on a free licence,
 * before the load and after a failed one. An engine change drops the summary held at once, so no record from the old settings shows
 * while the new one loads.
 */
export function useBacktestSummary(status: AppStatus | null): BacktestSummary | null {
  const pro = status?.proResearch ?? isProState(status?.license.state ?? 'none');
  const running = status?.backtest.running ?? false;
  const engineVersion = status?.engineVersion ?? null;
  const [summary, setSummary] = useState<BacktestSummary | null>(null);
  // A build that ends is a new summary to read: counted here so the load effect reruns.
  const [builds, setBuilds] = useState(0);
  const wasRunning = useRef(running);

  useEffect(() => {
    if (wasRunning.current && !running) setBuilds(n => n + 1);
    wasRunning.current = running;
  }, [running]);

  // Drops the summary as the engine version changes (not on the first render), before the reload below answers.
  const shownVersion = useRef(engineVersion);
  useEffect(() => {
    if (shownVersion.current !== engineVersion) setSummary(null);
    shownVersion.current = engineVersion;
  }, [engineVersion]);

  useEffect(() => {
    if (!pro) { setSummary(null); return; }
    let live = true;   // a response arriving after a newer load started, a licence change or an unmount is not wanted
    api.getBacktestSummary().then(
      s => { if (live) setSummary(s); },
      () => { if (live) setSummary(null); },
    );
    return () => { live = false; };
  }, [pro, builds, engineVersion]);

  return pro ? summary : null;
}
