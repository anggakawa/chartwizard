import { expect, it } from 'vitest';
import type { PaperPosition } from '../../src/shared/paper';
import type { Drawing } from '../../src/renderer/chart/drawings';
import { captureDrawings, drawingsOfTrade, drawnLevels, parseTradeDrawings } from '../../src/renderer/journal/trade-drawings';

const made = (iso: string, o: Partial<Drawing> = {}): Drawing =>
  ({ id: `${Date.parse(iso).toString(36)}-abc123`, tool: 'hline', points: [{ t: 20261201, dx: 0, price: 1600 }], ...o });
const before = made('2026-12-16T03:00:00Z'), later = made('2026-12-20T03:00:00Z'), hidden = made('2026-12-15T03:00:00Z', { hidden: true });
const position = (o: Partial<PaperPosition> = {}) =>
  ({ id: 'p1', tradeId: 't1', code: 'WIIM', side: 'long', openedAt: 202612171600, ...o }) as PaperPosition;
const trade = { id: 't1', code: 'WIIM', entryTime: 202612171600 };

it('copies the visible drawings when a position opens, once, and later edits do not change the copy', () => {
  const saved = captureDrawings({}, [position()], { WIIM: [before, hidden], ENRG: [later] }, false)!;
  expect(saved).toEqual({ t1: [before] });
  expect(captureDrawings(saved, [position()], { WIIM: [later] }, false)).toBeNull();
  expect(drawingsOfTrade(trade, saved, { WIIM: [later] })).toEqual({ drawings: [before], kept: true });
});

it('on the first run, a position already open only gets the drawings made by its entry day', () => {
  expect(captureDrawings({}, [position()], { WIIM: [before, later] }, true)).toEqual({ t1: [before] });
});

it('leaves out a replay position, which has no trade id', () => {
  expect(captureDrawings({}, [position({ tradeId: undefined })], { WIIM: [before] }, false)).toBeNull();
});

it('a trade without a copy falls back to the drawings made by its entry day', () => {
  expect(drawingsOfTrade(trade, {}, { WIIM: [before, later, hidden] })).toEqual({ drawings: [before], kept: false });
});

it('remembers that a trade was opened with no drawings', () => {
  const saved = parseTradeDrawings(JSON.stringify(captureDrawings({}, [position()], {}, false)));
  expect(drawingsOfTrade(trade, saved, { WIIM: [before] })).toEqual({ drawings: [], kept: true });
  expect(parseTradeDrawings('nope')).toEqual({});
});

it('gives the prices of a drawn fib as the chart labels them', () => {
  const at = (price: number) => ({ t: 20261201, dx: 0, price });
  const level = (d: Drawing, l: string) => drawnLevels(d).find(x => x.label.endsWith(` ${l}`))!.price;
  expect(level(made('2026-12-16', { tool: 'fib', points: [at(1000), at(2000)] }), '0.618')).toBeCloseTo(1382);
  expect(level(made('2026-12-16', { tool: 'fibext', points: [at(1200), at(1575), at(1425)] }), '1')).toBeCloseTo(1800);
  expect(drawnLevels(made('2026-12-16', { tool: 'trend', points: [at(1), at(2)] }))).toEqual([]);
});
