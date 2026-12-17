import { describe, expect, it } from 'vitest';
import { createEmptyPaperState } from '../../../src/shared/paper-engine';
import { defaultReplaySessionName, resolveReplayBarIndex } from '../../../src/renderer/paper/replay';
import {
  MAX_REWIND_STEPS, popRewind, pushRewind, type ReplaySnapshot,
} from '../../../src/renderer/paper/replay-history';

describe('replay history helpers', () => {
  it('pushes bounded rewind snapshots and pops them atomically', () => {
    const state = createEmptyPaperState(1000);
    let stack: ReplaySnapshot[] = [];
    for (let i = 0; i < MAX_REWIND_STEPS + 5; i++) {
      stack = pushRewind(stack, { cutIdx: i, paperState: state, equityLen: i + 1 });
    }
    expect(stack).toHaveLength(MAX_REWIND_STEPS);
    expect(stack[0].cutIdx).toBe(5);
    expect(stack[stack.length - 1].cutIdx).toBe(MAX_REWIND_STEPS + 4);
    const popped = popRewind(stack);
    expect(popped.snap).toMatchObject({ cutIdx: MAX_REWIND_STEPS + 4, equityLen: MAX_REWIND_STEPS + 5 });
    expect(popped.stack).toHaveLength(MAX_REWIND_STEPS - 1);
    expect(popRewind([])).toEqual({ stack: [], snap: null });
  });

  it('names default replay sessions from code, timeframe and start date', () => {
    expect(defaultReplaySessionName('BBCA', 'D', 20261102)).toBe('BBCA D · 2026-11-02');
    expect(defaultReplaySessionName('AAPL.US', '1h', 202611021015)).toBe('AAPL 1h · 2026-11-02');
  });

  it('resolves a saved bar time to an exact index or the preceding bar day', () => {
    const bars = [
      { t: 20261102, o: 1, h: 1, l: 1, c: 1, v: 1 },
      { t: 20261103, o: 1, h: 1, l: 1, c: 1, v: 1 },
      { t: 20261106, o: 1, h: 1, l: 1, c: 1, v: 1 },
    ];
    expect(resolveReplayBarIndex(bars, 20261103)).toBe(1);
    expect(resolveReplayBarIndex(bars, 20261105)).toBe(1);
    expect(resolveReplayBarIndex(bars, 20261001)).toBe(0);
    expect(resolveReplayBarIndex(bars, 20261201)).toBe(2);
    const intraday = [
      { t: 202611021000, o: 1, h: 1, l: 1, c: 1, v: 1 },
      { t: 202611021005, o: 1, h: 1, l: 1, c: 1, v: 1 },
      { t: 202611021010, o: 1, h: 1, l: 1, c: 1, v: 1 },
    ];
    expect(resolveReplayBarIndex(intraday, 202611021005)).toBe(1);
    expect(resolveReplayBarIndex(intraday, 202611021006)).toBe(1);
  });
});
