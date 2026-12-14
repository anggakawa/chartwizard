import { buildContext, type Detector } from '../../src/engine/context';
import type { Bar, PatternHit } from '../../src/shared/types';

/** Runs one detector over `bars` with a default-config context. */
export function run(d: Detector, bars: Bar[]): PatternHit[] {
  return d.detect(bars, buildContext(bars));
}
