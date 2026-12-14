// Broker rotation's arithmetic: the windows, each stock's sums, and one broker's exits, entries, held-back stocks and tiers.
import { describe, expect, it } from 'vitest';
import {
  ROTATION, aggregateFlows, brokerReport, conviction, delta, entryTiming, exitTiming, footprint, heldStatus, isHeldBack, net15, net5,
  rotationWindows, stockViews, tierOf, volumeState, type FlowRow, type StockState,
} from '../../src/shared/broker-rotation';

const BN = 1e9;
/** Twenty sessions, 20261001..20261020. */
const SESSIONS = Array.from({ length: 20 }, (_, i) => 20261001 + i);
const W = rotationWindows(SESSIONS);
const flat = (n = 10): number[] => Array.from({ length: n }, () => 0);

/** A stock that fell and stopped: held back, basing. */
const basing: StockState = {
  close: 1000, r1: 0, r5: 0.01, r20: -0.04, rsi14: 42, pos52: 0.1, volRatio: 1.3, volRatioPrev: 1.1,
  vs20: -0.02, vs50: -0.08, vs200: -0.3, ma20: 1020, returns: flat(),
};
/** A stock that has run. */
const strong: StockState = {
  close: 5000, r1: 0.01, r5: 0.06, r20: 0.18, rsi14: 68, pos52: 0.9, volRatio: 1, volRatioPrev: 1,
  vs20: 0.05, vs50: 0.1, vs200: 0.2, ma20: 4760, returns: flat(),
};

const row = (code: string, date: number, broker: string, buy: number, sell: number): FlowRow => ({ code, date, broker, buyVal: buy * BN, sellVal: sell * BN });

describe('rotationWindows', () => {
  it('takes the last 5, the 15 before them and the last 10, oldest first', () => {
    const w = rotationWindows([...SESSIONS].reverse());
    expect(w.recent).toEqual(SESSIONS.slice(15));
    expect(w.base).toEqual(SESSIONS.slice(0, 15));
    expect(w.timing).toEqual(SESSIONS.slice(10));
  });

  it('leaves the base empty and the timing short while history is thin', () => {
    const w = rotationWindows(SESSIONS.slice(0, 4));
    expect(w.recent).toHaveLength(4);
    expect(w.base).toEqual([]);
    expect(w.timing).toHaveLength(4);
    expect(rotationWindows([...SESSIONS.slice(0, 8), SESSIONS[7]]).base).toEqual(SESSIONS.slice(0, 3));
  });
});

describe('aggregateFlows', () => {
  const last = SESSIONS[19], inBase = SESSIONS[2];
  const flows = aggregateFlows([
    row('AAAA', last, 'XX', 3, 1), row('AAAA', last, 'XX', 1, 0),   // two desks of one broker
    row('AAAA', last, 'YY', 1, 4),
    row('AAAA', inBase, 'XX', 2, 5), row('AAAA', inBase, 'YY', 5, 2),
    row('AAAA', 20250101, 'XX', 9, 9),                                // outside every window
  ], W);
  const a = flows.get('AAAA')!;

  it('sums a broker over its desks and windows', () => {
    const xx = a.brokers.get('XX')!;
    expect([xx.buy5, xx.sell5, xx.buy15, xx.sell15]).toEqual([4 * BN, 1 * BN, 2 * BN, 5 * BN]);
    expect(net5(xx)).toBe(3 * BN);
    expect(net15(xx)).toBe(-3 * BN);
    expect(xx.daily).toEqual([...flat(9), 3 * BN]);
  });

  it('counts turnover once, and the nets of a stock sum to zero', () => {
    expect(a.turnover5).toBe(5 * BN);
    expect(a.turnover15).toBe(7 * BN);
    expect([...a.brokers.values()].reduce((s, f) => s + net5(f), 0)).toBe(0);
  });
});

describe('the ratios', () => {
  it('conviction is net over gross, null without trading', () => {
    expect(conviction(3, 1)).toBe(0.5);
    expect(conviction(0, 2)).toBe(-1);
    expect(conviction(0, 0)).toBeNull();
  });

  it('footprint is the share of turnover', () => {
    expect(footprint(2, 10)).toBe(0.2);
    expect(footprint(2, 0)).toBeNull();
  });

  it('delta sets the recent net against the base scaled to the same length', () => {
    expect(delta(10, 15, 5, 15)).toBe(5);
    expect(delta(10, -30, 5, 15)).toBe(20);
    expect(delta(10, 6, 5, 3)).toBe(0);
    expect(delta(10, 0, 5, 0)).toBeNull();
  });
});

describe('heldStatus', () => {
  it('names a flat stock off its low as basing and a washed-out one as bottom', () => {
    expect(heldStatus(basing)).toBe('basing');
    expect(heldStatus({ ...basing, rsi14: 30, pos52: 0.05, r20: -0.3 })).toBe('bottom');
    expect(heldStatus({ ...basing, rsi14: 30, pos52: 0.4 })).toBe('held');
  });

  it('never calls a stock that has run held back', () => {
    expect(heldStatus(strong)).toBe('extended');
    expect(heldStatus({ ...basing, r20: 0.16 })).toBe('extended');
    expect(heldStatus({ ...basing, pos52: 0.71 })).toBe('extended');
    expect(isHeldBack('extended')).toBe(false);
  });

  it('is null when any one condition fails or the history is short', () => {
    expect(heldStatus({ ...basing, r20: 0.06 })).toBeNull();
    expect(heldStatus({ ...basing, rsi14: 51 })).toBeNull();
    expect(heldStatus({ ...basing, vs50: 0.01 })).toBeNull();
    expect(heldStatus({ ...basing, pos52: 0.51 })).toBeNull();
    expect(heldStatus({ ...basing, r5: 0.11 })).toBeNull();
    expect(heldStatus({ ...basing, pos52: null })).toBeNull();
    expect(isHeldBack(null)).toBe(false);
  });
});

describe('volumeState', () => {
  it('reads demand, quiet and euphoria off the ratio', () => {
    expect(volumeState(1.3, 1.1)).toBe('rising');
    expect(volumeState(1.3, 1.5)).toBe('present');
    expect(volumeState(1.3, null)).toBe('present');
    expect(volumeState(1, 1)).toBe('normal');
    expect(volumeState(0.69, 1)).toBe('quiet');
    expect(volumeState(5.1, 1)).toBe('euphoric');
    expect(volumeState(null, 1)).toBeNull();
  });
});

describe('timing', () => {
  const returns = [0, 0, 0, 0, 0, 0.08, 0, 0, 0, 0];

  it('a buyer positioned before the surge is early, one buying on or after it is chasing', () => {
    expect(entryTiming([0, 0, 6, 0, 0, 1, 0, 0, 2, 0], returns)).toEqual({ label: 'early', buyAt: 2, buyNet: 6, surgeAt: 5, surge: 0.08 });
    expect(entryTiming([0, 0, 1, 0, 0, 4, 0, 0, 2, 0], returns).label).toBe('chasing');
    expect(entryTiming([0, 0, 3, 0, 0, 3, 0, 0, 0, 0], returns).label).toBe('chasing');
  });

  it('sales before the surge do not count as a position', () => {
    expect(entryTiming([0, -9, 2, 0, 0, 3, 0, 0, 0, 0], returns).label).toBe('chasing');
  });

  it('is noSurge while the best day stays under the threshold', () => {
    expect(entryTiming([5, 0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 0, 0.029, 0, 0, 0, 0, 0, 0, 0]).label).toBe('noSurge');
    expect(ROTATION.surge).toBe(0.03);
  });

  it('a seller on up days distributes, one on down days sells weakness', () => {
    const r = [0.02, -0.01, 0.03, -0.02, 0, 0, 0, 0, 0, 0];
    expect(exitTiming([-5, -1, -4, 0, 0, 0, 0, 0, 0, 0], r)).toEqual({ label: 'distribution', sellAt: 0, sellNet: -5, surgeAt: 2, surge: 0.03 });
    expect(exitTiming([-1, -5, 0, -4, 0, 0, 0, 0, 0, 0], r).label).toBe('weakness');
  });
});

describe('tierOf', () => {
  it('ranks by how many of other buyers, conviction and volume are met', () => {
    expect(tierOf(3, 0.5, 1.2)).toBe('A');
    expect(tierOf(3, 0.5, 1.19)).toBe('B');
    expect(tierOf(2, 0.5, 1.2)).toBe('B');
    expect(tierOf(3, 0.49, 1)).toBe('C');
    expect(tierOf(0, null, null)).toBe('C');
  });

  it('euphoric volume does not confirm', () => {
    expect(tierOf(3, 0.5, 5.1)).toBe('B');
  });
});

describe('brokerReport', () => {
  // YP sells BANK (strong) and buys DEEP (basing) with three other buyers; ZP is the seller pressing DEEP and SOFT.
  const rows: FlowRow[] = [];
  const recent = W.recent, base = W.base;
  for (const d of recent) {
    rows.push(row('BANK', d, 'YP', 1, 5), row('BANK', d, 'AK', 5, 1));
    rows.push(row('DEEP', d, 'YP', 4, 0), row('DEEP', d, 'ZP', 0, 7), row('DEEP', d, 'XL', 1, 0), row('DEEP', d, 'CC', 1, 0), row('DEEP', d, 'AK', 1, 0));
    rows.push(row('SOFT', d, 'YP', 2, 1.5), row('SOFT', d, 'ZP', 0.5, 1.5), row('SOFT', d, 'XL', 0.5, 0));
    rows.push(row('FALL', d, 'YP', 0, 2), row('FALL', d, 'AK', 2, 0));
    rows.push(row('THIN', d, 'YP', 0.3, 0), row('THIN', d, 'AK', 0, 0.3));
    rows.push(row('GONE', d, 'YP', 3, 0), row('GONE', d, 'AK', 0, 3));
  }
  for (const d of base) rows.push(row('DEEP', d, 'YP', 0, 1), row('DEEP', d, 'AK', 1, 0), row('SOFT', d, 'YP', 1, 0), row('SOFT', d, 'AK', 0, 1));
  const flows = aggregateFlows(rows, W);
  const states = new Map<string, StockState>([
    ['BANK', { ...strong, returns: [0, 0, 0, 0, 0, 0.02, 0.02, 0.02, 0.02, 0.02] }],
    ['DEEP', { ...basing, returns: [0.05, 0, 0, 0, 0, 0, 0, 0, 0, 0] }],
    ['SOFT', { ...basing, volRatio: 0.8 }],
    ['FALL', { ...basing, r20: -0.2, r5: -0.05 }],
    ['THIN', basing],
    // GONE has rows but no price state.
  ]);
  const views = stockViews(flows, states);
  const R = brokerReport('YP', views, flows, W);

  it('reads only stocks with a price state and enough turnover', () => {
    expect([...views.keys()].sort()).toEqual(['BANK', 'DEEP', 'FALL', 'SOFT']);
  });

  it('lists a sale into strength as an exit and leaves a sale into a fall out', () => {
    expect(R.exits.map(e => e.code)).toEqual(['BANK']);
    expect(R.exits[0]).toMatchObject({ net5: -20 * BN, conviction: -4 / 6, footprint: -20 / 30, delta: -20 * BN });
    expect(R.exits[0].timing?.label).toBe('distribution');
  });

  it('lists entries largest first, tagged new or adding against the base window', () => {
    expect(R.entries.map(e => [e.code, e.tag])).toEqual([['DEEP', 'new'], ['SOFT', 'adding']]);
    expect(R.entries[0]).toMatchObject({ net5: 20 * BN, net15: -15 * BN, delta: 25 * BN, conviction: 1, cobuyers: 3, cobuyersNet: 15 * BN, status: 'basing', volume: 'rising' });
    expect(R.entries[0].footprint).toBeCloseTo(20 / 35);
  });

  it('gives a held-back stock its tier and what is still missing', () => {
    expect(R.entries[0].tier).toBe('A');
    expect(R.entries[0].triggers).toEqual([{ kind: 'reclaimMa20', price: 1020 }, { kind: 'sellerStops', broker: 'ZP' }]);
    expect(R.entries[0].timing?.label).toBe('chasing');
    const soft = R.entries[1];
    expect(soft.tier).toBe('C');
    expect(soft.triggers.map(t => t.kind)).toEqual(['volume', 'reclaimMa20', 'sellerStops', 'cobuyers', 'conviction']);
    expect(R.held).toEqual(['DEEP', 'SOFT']);
  });

  it('names a seller pressing several held-back stocks as the overhang', () => {
    expect(R.overhang).toEqual([{ broker: 'ZP', codes: ['DEEP', 'SOFT'] }]);
  });

  it('totals the broker over every stock with rows, and its moves over the stocks read', () => {
    expect(R.gross5).toBe((30 + 20 + 17.5 + 10 + 1.5 + 15) * BN);
    expect(R.net5).toBe((-20 + 20 + 2.5 - 10 + 1.5 + 15) * BN);
    expect(R.topBuys).toEqual([{ code: 'DEEP', net: 20 * BN }, { code: 'SOFT', net: 2.5 * BN }]);
    expect(R.topSells).toEqual([{ code: 'BANK', net: -20 * BN }, { code: 'FALL', net: -10 * BN }]);
  });

  it('skips tags, deltas and timing when only the recent window is stored', () => {
    const w = rotationWindows(recent);
    const f = aggregateFlows(rows, w);
    const r = brokerReport('YP', stockViews(f, states), f, w);
    expect(r.entries[0]).toMatchObject({ code: 'DEEP', tag: null, delta: null, timing: null });
    expect(r.exits[0].timing).toBeNull();
  });

  it('a broker with no rows has an empty report', () => {
    expect(brokerReport('QQ', views, flows, W)).toEqual({ broker: 'QQ', gross5: 0, net5: 0, exits: [], entries: [], held: [], overhang: [], topBuys: [], topSells: [] });
  });
});
