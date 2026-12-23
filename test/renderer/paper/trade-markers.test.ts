import { describe, expect, it } from 'vitest';
import { buildTradeMarkers } from '../../../src/renderer/paper/trade-markers';
import type { PaperTrade } from '../../../src/shared/paper';

const bars = [
  { t: 20261101, o: 100, h: 105, l: 99, c: 104, v: 10 },
  { t: 20261102, o: 104, h: 108, l: 102, c: 106, v: 10 },
  { t: 20261103, o: 106, h: 110, l: 104, c: 109, v: 10 },
  { t: 20261104, o: 109, h: 112, l: 107, c: 108, v: 10 },
];

const trade = (over: Partial<PaperTrade>): PaperTrade => ({
  id: 't1', currency: 'USD', code: 'AAPL.US', side: 'long', qty: 10,
  entryPrice: 100, exitPrice: 110, entryTime: 20261101, exitTime: 20261103,
  grossPnl: 100, fees: 0, netPnl: 100, returnPct: 4.2, exitReason: 'tp',
  ...over,
});

describe('trade-markers', () => {
  it('marks long entry below and exit above, colored by P&L, with compact percentage text', () => {
    const specs = buildTradeMarkers([trade({})], bars);
    const entry = specs.find(s => s.kind === 'entry')!;
    const exit = specs.find(s => s.kind === 'exit')!;
    expect(entry).toMatchObject({ idx: 0, position: 'belowBar', shape: 'arrowUp', color: 'bull', text: 'B' });
    expect(exit).toMatchObject({ idx: 2, position: 'aboveBar', shape: 'arrowDown', color: 'bull', text: '+4.2% TP' });
    expect(specs.map(s => s.idx)).toEqual([0, 2]);
  });

  it('marks short entries above and losing exits below with bear color and reason suffix', () => {
    const specs = buildTradeMarkers([trade({
      id: 't2', side: 'short', entryTime: 20261102, exitTime: 20261104, netPnl: -20, returnPct: -2, exitReason: 'sl',
    })], bars);
    expect(specs).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'entry', idx: 1, position: 'aboveBar', shape: 'arrowDown', color: 'bear', text: 'S' }),
      expect.objectContaining({ kind: 'exit', idx: 3, position: 'belowBar', shape: 'arrowUp', color: 'bear', text: '−2.0% SL' }),
    ]));
  });

  it('skips trades outside visible bars and keeps markers strictly ordered by bar index', () => {
    const later = trade({ id: 't3', entryTime: 20261110, exitTime: 20261111 });
    const early = trade({ id: 't4', entryTime: 20261001, exitTime: 20261002 });
    expect(buildTradeMarkers([later, early], bars)).toEqual([]);
    const sorted = buildTradeMarkers([
      trade({ id: 'b', entryTime: 20261103, exitTime: 20261104 }),
      trade({ id: 'a', entryTime: 20261101, exitTime: 20261102 }),
    ], bars);
    expect(sorted.map(s => s.idx)).toEqual([0, 1, 2, 3]);
  });

  it('preserves same-bar entry and exit markers and keeps trades in chronological order', () => {
    // state.trades is newest-first: tNew closed on same bar it opened, tOld also traded on that bar.
    const tNew = trade({ id: 'new', entryTime: 20261102, exitTime: 20261102, returnPct: 3.0, exitReason: 'tp' });
    const tOld = trade({ id: 'old', entryTime: 20261101, exitTime: 20261102, returnPct: -1.5, netPnl: -15, exitReason: 'sl' });
    const specs = buildTradeMarkers([tNew, tOld], bars);
    expect(specs.map(s => `${s.id}@${s.idx}`)).toEqual(['old:entry@0', 'new:entry@1', 'old:exit@1', 'new:exit@1']);
  });

  describe('on an hourly chart', () => {
    const hour = (t: number, h: number, l: number) => ({ t, h, l });
    const hours = [
      hour(202612221500, 595, 585), hour(202612221600, 595, 595),
      hour(202612230900, 615, 595), hour(202612231000, 610, 600), hour(202612231100, 605, 600),
    ];
    const exitAt = (exitTime: number, on: typeof hours, exitPrice = 610) => buildTradeMarkers(
      [trade({ code: 'ENRG', entryTime: 202612221500, exitTime, exitPrice })], on,
    ).find(s => s.kind === 'exit')?.timeKey;

    it('puts an exit known only by its day on the first bar of that day that reached the price', () => {
      expect(exitAt(20261223, hours)).toBe(202612230900);
      expect(exitAt(20261223, hours, 600)).toBe(202612230900);
      // No bar holds the price: the day's last bar, as before.
      expect(exitAt(20261223, hours, 700)).toBe(202612231100);
    });

    it('shows an exit inside the newest bar at once, but not one after that bar', () => {
      expect(exitAt(202612230916, hours.slice(0, 3))).toBe(202612230900);
      expect(exitAt(202612231000, hours.slice(0, 3))).toBeUndefined();
    });
  });
});
