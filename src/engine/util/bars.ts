import type { Bar } from '../../shared/types';

/** Throws unless `t` is strictly ascending, which also rules out duplicate dates. */
export function assertAscending(bars: Bar[]): void {
  for (let i = 1; i < bars.length; i++) {
    if (bars[i].t <= bars[i - 1].t) throw new Error('bars must be in strictly ascending t order');
  }
}
