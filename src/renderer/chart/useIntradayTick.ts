// The refresh tick of the intraday charts: a counter that goes up each minute while the window is visible inside the IDX
// session, once when the window comes back into view during it, and once when the session closes. A pane on an intraday
// timeframe adds it to its data version.
import { useEffect, useState } from 'react';
import { idxSessionOpen } from '../../shared/idx-session';
import { tickDue } from './intraday-tick';

const TICK_MS = 60_000;
const visible = () => document.visibilityState === 'visible';

/** `isOpen` says whether the market trades now: IDX's session by default, always for crypto, never when none is shown. */
export function useIntradayTick(isOpen: (now: Date) => boolean = idxSessionOpen): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    // Whether the session was open at the previous check, so its close ticks once.
    let wasOpen = isOpen(new Date());
    const check = () => {
      const open = isOpen(new Date());
      if (tickDue(wasOpen, open, visible())) setTick(t => t + 1);
      wasOpen = open;
    };
    const timer = window.setInterval(check, TICK_MS);
    // Coming back into view refreshes at once, rather than up to a minute later.
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [isOpen]);
  return tick;
}
