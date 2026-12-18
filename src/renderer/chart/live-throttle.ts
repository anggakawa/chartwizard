// Live quotes and order-book frames can arrive several times a second. Each one rebuilds the chart's payload, which
// recomputes the indicators that read it, so the chart takes them at most every LIVE_CHART_MS: the newest value always
// arrives, only the ones in between are skipped.
import { useEffect, useRef, useState } from 'react';

/** The shortest gap between two live updates of a chart, in milliseconds. */
export const LIVE_CHART_MS = 500;

/** How long to wait before showing a new value, given when the last one was shown: 0 shows it now. */
export const throttleWait = (lastShownAt: number, now: number, ms: number): number => Math.max(0, lastShownAt + ms - now);

/** `value`, changing at most once every `ms`: the first change shows at once, later ones on the trailing edge. */
export function useThrottled<T>(value: T, ms = LIVE_CHART_MS): T {
  const [shown, setShown] = useState(value);
  const lastAt = useRef(-Infinity);
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const show = () => {
      lastAt.current = Date.now();
      setShown(value);
    };
    const wait = throttleWait(lastAt.current, Date.now(), ms);
    if (wait === 0) {
      show();
      return;
    }
    const id = window.setTimeout(show, wait);
    return () => window.clearTimeout(id);
  }, [value, shown, ms]);
  return shown;
}
