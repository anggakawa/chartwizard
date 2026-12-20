import { describe, expect, it } from 'vitest';
import { indicatorDef, type IndicatorData } from '../../../src/renderer/chart/indicators';
import {
  binFlowRows, deltaInfo, deltaSeries, flowBarGamma, flowBarTooltip, flowProfile, markTooltip, orderflowNote, ORDERFLOW_NOTES,
  PARTIAL_CAUTION, profileInfo, THIN_CAUTION, tradeMarks, tradesInfo, zoneLabel,
} from '../../../src/renderer/chart/orderflow-indicators';
import { NO_CRYPTO_LEVELS } from '../../../src/shared/crypto-live';
import type { ChartOrderflow, OfChartTrade } from '../../../src/shared/orderflow';
import type { Bar } from '../../../src/shared/types';

type Ok = Extract<ChartOrderflow, { state: 'ok' }>;
const bar = (t: number, c = 1000, v = 1000): Bar => ({ t, o: c, h: c + 10, l: c - 10, c, v });
const of = (over: Partial<Ok> = {}): Ok => ({
  state: 'ok', fetching: false, thin: false, arthara: false, bars: [], levels: [], trades: [], daily: [], minLots: null, cut: false, ...over,
});
const trade = (t: number, lots: number, side: 1 | -1 = 1): OfChartTrade =>
  ({ t, date: 20261119, second: 9 * 3600 + 5 * 60 + 7, price: 5675, lots, side, buyer: 'CC', seller: 'ZP', buyerForeign: true, sellerForeign: false });
const data = (orderflow: ChartOrderflow | undefined, more: Partial<IndicatorData> = {}): IndicatorData => ({ flow: { state: 'off' }, orderflow, ...more });

describe('orderflowNote', () => {
  it('says why there is nothing to draw', () => {
    expect(orderflowNote({ state: 'off', fetching: false })).toBe(ORDERFLOW_NOTES.off);
    expect(orderflowNote({ state: 'notIdx', fetching: false })).toBe(ORDERFLOW_NOTES.notIdx);
    expect(orderflowNote({ state: 'none', fetching: false })).toBe(ORDERFLOW_NOTES.none);
    expect(orderflowNote({ state: 'none', fetching: true })).toBe(ORDERFLOW_NOTES.fetching);
    expect(orderflowNote(undefined)).toBe(ORDERFLOW_NOTES.noData);
    expect(orderflowNote(of())).toBeNull();
    expect(ORDERFLOW_NOTES.notIdx).toBe('Order flow is for IDX stocks and crypto.');
  });
});

describe('the Delta pane', () => {
  const bars = [bar(1), bar(2), bar(3), bar(4)];
  const flow = of({ bars: [{ t: 1, buy: 60000, sell: 20000 }, { t: 2, buy: 10000, sell: 30000 }, { t: 4, buy: 500, sell: 0 }] });

  it('is lots bought at the offer less lots sold at the bid, with a gap where a bar has no order flow', () => {
    const s = deltaSeries(bars, flow);
    expect(s.delta).toEqual([400, -200, NaN, 5]);
    expect(s.buy).toEqual([600, 100, NaN, 5]);
    expect(s.sell).toEqual([-200, -300, NaN, -0]);
  });

  it('restarts the cumulative line after a gap', () => {
    expect(deltaSeries(bars, flow).cumulative).toEqual([400, 200, NaN, 5]);
  });

  it('says what share of the last bar’s volume had an aggressor, and cautions on a thin stock', () => {
    const s = deltaSeries([bar(1, 1000, 100000)], of({ bars: [{ t: 1, buy: 40000, sell: 22000 }] }));
    expect(s.covered).toEqual([0.62]);
    expect(deltaInfo(s.covered, false)).toBe('Last bar: 62% of volume had an aggressor.');
    expect(deltaInfo(s.covered, true)).toBe(`Last bar: 62% of volume had an aggressor. ${THIN_CAUTION}`);
    expect(deltaInfo([NaN], false)).toBe('');
  });

  it('marks the delta partial when a drawn bar is from a session that was not read whole', () => {
    const s = deltaSeries([bar(1, 1000, 100000)], of({ bars: [{ t: 1, buy: 40000, sell: 22000, partial: true }] }));
    expect(deltaInfo(s.covered, false, true)).toBe(`Last bar: 62% of volume had an aggressor. ${PARTIAL_CAUTION}`);
    expect(deltaInfo(s.covered, false, false)).toBe('Last bar: 62% of volume had an aggressor.');
    const out = delta.compute([bar(1, 1000, 100000)], { style: 'Delta' }, data(of({ bars: [{ t: 1, buy: 40000, sell: 22000, partial: true }] })));
    expect(out.info).toContain(PARTIAL_CAUTION);
  });

  const delta = indicatorDef('delta')!;
  it('draws delta bars by default: green above zero, red below', () => {
    const out = delta.compute(bars, { style: 'Delta' }, data(flow));
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toMatchObject({ label: 'Delta', kind: 'histogram', values: [400, -200, NaN, 5] });
    expect(out.lines[0].colors?.[0]).not.toBe(out.lines[0].colors?.[1]);
    expect(out.levels).toEqual([0]);
    expect(out.note).toBeUndefined();
  });

  it('draws the cumulative line, or both sides with a net tick', () => {
    expect(delta.compute(bars, { style: 'Cumulative' }, data(flow)).lines.map(l => [l.label, l.kind])).toEqual([['Cumulative delta', 'line']]);
    expect(delta.compute(bars, { style: 'Buy vs sell' }, data(flow)).lines.map(l => [l.label, l.kind]))
      .toEqual([['Bought at offer', 'histogram'], ['Sold at bid', 'histogram'], ['Net', 'line']]);
  });

  it('shows a note in place of data', () => {
    const off = delta.compute(bars, { style: 'Delta' }, data({ state: 'off', fetching: false }));
    expect(off.note).toBe(ORDERFLOW_NOTES.off);
    // The line is still listed, empty, so the style tab has it.
    expect(off.lines.map(l => [l.label, l.values.every(Number.isNaN)])).toEqual([['Delta', true]]);
    expect(delta.compute(bars, { style: 'Delta' }, data({ state: 'none', fetching: true })).note).toBe(ORDERFLOW_NOTES.fetching);
    expect(delta.compute(bars, { style: 'Delta' }).note).toBe(ORDERFLOW_NOTES.noData);
  });

  it('draws crypto in dollars, covered from dollar volume, and says where it came from', () => {
    const cryptoBars = [bar(1, 1000, 100000), bar(2, 1000, 20000)];
    const crypto = of({ crypto: true, bars: [{ t: 1, buy: 60000, sell: 20000 }, { t: 2, buy: 0, sell: 5000 }] });
    const s = deltaSeries(cryptoBars, crypto);
    expect(s.delta).toEqual([40000, -5000]);
    expect(s.cumulative).toEqual([40000, 35000]);
    expect(s.buy).toEqual([60000, 0]);
    expect(s.sell).toEqual([-20000, -5000]);
    expect(s.covered).toEqual([0.8, 0.25]);
    const out = delta.compute(cryptoBars, { style: 'Delta' }, data(crypto));
    expect(out.info).toBe('In dollars, from Binance.');
    expect(out.note).toBeUndefined();
  });
});

describe('Order-flow levels', () => {
  const levels = [
    { date: 20261117, factor: 0.5, all: [[2000, 100, 0] as [number, number, number]], large: [] },
    { date: 20261118, factor: 1, all: [[1000, 50, 0], [1005, 0, 80]] as [number, number, number][], large: [[1000, 40, 0]] as [number, number, number][] },
    { date: 20261119, factor: 1, all: [[1000, 30, 10], [1010, 0, 60]] as [number, number, number][], large: [[1010, 0, 60]] as [number, number, number][] },
  ];
  const flow = of({ levels });

  it('adds the window’s sessions up by price and finds the two zones', () => {
    const p = flowProfile(flow, 5, 'all', false)!;
    expect(p.sessions).toBe(2);                          // the window stops at the session with another adjustment
    expect(p.through).toBe(20261119);
    expect(p.rows).toEqual([[1000, 80, 10], [1005, 0, 80], [1010, 0, 60]]);
    expect(p.buyers).toEqual({ low: 990, high: 1000, net: 70 });
    expect(p.sellers).toEqual({ low: 1005, high: 1015, net: -140 });
  });

  it('can be made of the large trades only, or of one session', () => {
    expect(flowProfile(flow, 5, 'large', false)!.rows).toEqual([[1000, 40, 0], [1010, 0, 60]]);
    expect(flowProfile(flow, 1, 'all', false)!.rows).toEqual([[1000, 30, 10], [1010, 0, 60]]);
    expect(flowProfile(of(), 5, 'all', false)).toBeNull();
  });

  it('says where the last price is against each zone, and how many sessions it used', () => {
    const p = flowProfile(flow, 5, 'all', false)!;
    expect(profileInfo(p, 5, 1002)).toBe('2 of 5 sessions through 2026-11-19 · last 1,002 is above the buyers’ zone 990–1,000, below the sellers’ zone 1,005–1,015');
    expect(profileInfo({ ...p, sessions: 1, sellers: null }, 1, 1000)).toBe('1 session through 2026-11-19 · last 1,000 is inside the buyers’ zone 990–1,000, no sellers’ zone');
  });

  const def = indicatorDef('flowLevels')!;
  it('says a crypto chart has no order-flow levels, from any crypto flow state', () => {
    const states: ChartOrderflow[] = [
      of({ crypto: true }),
      { state: 'noCryptoSides', fetching: false },
      { state: 'cryptoFailed', fetching: false },
    ];
    for (const f of states) expect(def.compute([bar(20261119, 1002)], { sessions: '5', basis: 'All trades' }, data(f)).note).toBe(NO_CRYPTO_LEVELS);
  });

  it('gives the chart a profile, and a note on a weekly chart or without trades of that kind', () => {
    const out = def.compute([bar(20261119, 1002)], { sessions: '5', basis: 'All trades' }, data(flow));
    expect(out.profile?.rows).toHaveLength(3);
    expect(out.info).toContain('above the buyers’ zone');
    expect(out.lines).toEqual([]);
    expect(def.compute([bar(20261119)], { sessions: '5', basis: 'All trades' }, data(flow, { weekly: true })).note).toBe(ORDERFLOW_NOTES.weekly);
    expect(def.compute([bar(20261119)], { sessions: '1', basis: 'Large trades' }, data(of({ levels: [{ ...levels[2], large: [] }] }))).note)
      .toBe('No trades of that kind in these sessions.');
  });

  describe('adaptive binning, scaling and tooltips', () => {
    it('keeps each tick separate with non-overlapping bounds when zoomed in, even across gaps and tick boundaries', () => {
      // 6 px per Rp => Rp 2 tick is 12 px (>= 9 px), so no merging.
      const yOf = (price: number) => 600 - (price - 450) * 6;
      const rows: [number, number, number][] = [
        [496, 1000, 0],
        [498, 2000, 500],
        [500, 3000, 1000],
        [505, 500, 1500],
        [530, 0, 4000], // isolated level after a gap
      ];
      const bars = binFlowRows(rows, yOf, 600, 9);
      expect(bars).toHaveLength(5);
      expect(bars.map(b => [b.low, b.high, b.spanLow, b.spanHigh, b.ticks])).toEqual([
        [496, 496, 495, 497, 1],
        [498, 498, 497, 499, 1],
        [500, 500, 499, 502.5, 1],
        [505, 505, 502.5, 507.5, 1],
        [530, 530, 527.5, 532.5, 1], // stays 1 tick tall instead of expanding across the gap
      ]);
    });

    it('groups neighbouring ticks into uniform non-overlapping buckets when zoomed out', () => {
      // 1.5 px per Rp => Rp 2 tick is 3 px (< 9 px), so mult = 3 (binStep = Rp 6 => 9 px per bin).
      const yOf = (price: number) => 400 - (price - 320) * 1.5;
      const rows: [number, number, number][] = [
        [402, 1000, 200],
        [404, 500, 300],
        [408, 4000, 1000],
        [410, 6000, 2000],
        [412, 2000, 500],
        [456, 0, 3000],
      ];
      const bars = binFlowRows(rows, yOf, 400, 9);
      expect(bars).toEqual([
        { low: 402, high: 404, spanLow: 401, spanHigh: 407, buy: 1500, sell: 500, ticks: 2 },
        { low: 408, high: 412, spanLow: 407, spanHigh: 413, buy: 12000, sell: 3500, ticks: 3 },
        { low: 456, high: 456, spanLow: 455, spanHigh: 461, buy: 0, sell: 3000, ticks: 1 },
      ]);
      // Adjacent buckets meet cleanly without overlap and share identical Rp 6 span height.
      expect(bars[0].spanHigh).toBe(bars[1].spanLow);
      expect(bars[2].spanHigh - bars[2].spanLow).toBe(6);
      expect(binFlowRows([], yOf, 400)).toEqual([]);
    });

    it('respects finer price steps on corporate-action-adjusted charts', () => {
      // Factor 0.5 around 500 => steps are Rp 2.5 instead of Rp 5. At 4 px per Rp, 2.5 Rp = 10 px (>= 9 px).
      const yOf = (price: number) => 500 - (price - 480) * 4;
      const bars = binFlowRows([[500, 1000, 0], [502.5, 0, 2000]], yOf, 500, 9);
      expect(bars).toHaveLength(2);
      expect(bars[0].spanHigh).toBe(501.25);
      expect(bars[1].spanLow).toBe(501.25);
    });

    it('keeps balanced profiles linear and gently compresses extreme single-level outliers', () => {
      expect(flowBarGamma([{ buy: 100, sell: 0 }, { buy: 10, sell: 0 }])).toBe(1);
      expect(flowBarGamma([{ buy: 100, sell: 0 }, { buy: 80, sell: 0 }, { buy: 60, sell: 0 }, { buy: 40, sell: 0 }])).toBe(1);
      const gamma = flowBarGamma([
        { buy: 100000, sell: 0 },
        { buy: 10000, sell: 0 },
        { buy: 8000, sell: 0 },
        { buy: 5000, sell: 0 },
        { buy: 2000, sell: 0 },
      ]);
      expect(gamma).toBeGreaterThanOrEqual(0.45);
      expect(gamma).toBeLessThan(1);
      // Secondary level (10k vs 100k) gets lifted from 10% width to ~35%+ while remaining clearly shorter than the max.
      expect((10000 / 100000) ** gamma).toBeGreaterThan(0.3);
      expect((10000 / 100000) ** gamma).toBeLessThan(0.6);
    });

    it('formats hover tooltips for single ticks and merged price buckets in lots', () => {
      expect(flowBarTooltip({ low: 410, high: 410, buy: 750000, sell: 250000, ticks: 1 })).toEqual([
        '410 · 75% buy',
        'Buy 7,500 lots · Sell 2,500 lots',
        'Total 10,000 lots · Net +5,000 lots',
      ]);
      expect(flowBarTooltip({ low: 408, high: 412, buy: 100000, sell: 300000, ticks: 3 })).toEqual([
        '408–412 (3 levels) · 25% buy',
        'Buy 1,000 lots · Sell 3,000 lots',
        'Total 4,000 lots · Net −2,000 lots',
      ]);
    });
  });
});

describe('Big trades', () => {
  const K = 202611190900;
  const bars = [bar(K), bar(K + 100)];
  const trades = [trade(K, 5000), trade(K, 12000, -1), trade(K + 100, 30000), trade(K + 100, 800), trade(999, 90000)];

  it('marks the trades of at least the smallest size, each on its bar, in three sizes', () => {
    const marks = tradeMarks(bars, trades, 5000);
    expect(marks.map(m => [m.idx, m.trade.lots, m.step])).toEqual([[0, 5000, 1], [0, 12000, 2], [1, 30000, 3]]);
  });

  it('labels the largest ten with the aggressor’s broker', () => {
    const many = Array.from({ length: 12 }, (_, i) => trade(K, 5000 + i * 100, i % 2 === 0 ? 1 : -1));
    const marks = tradeMarks(bars, many, 5000);
    expect(marks.filter(m => m.label !== null)).toHaveLength(10);
    expect(marks[0].label).toBeNull();                   // the smallest two go without
    expect(marks[11].label).toBe('ZP');                  // sold at the bid: the seller
    expect(marks[10].label).toBe('CC');                  // bought at the offer: the buyer
  });

  it('says what a marker was', () => {
    expect(markTooltip(tradeMarks(bars, trades, 5000)[1])).toEqual([
      '2026-11-19 09:05:07 · sold at the bid', '12,000 lots at 5,675 · Rp 6.81 bn', 'Buyer CC (foreign) · Seller ZP (domestic)',
    ]);
  });

  it('counts on an intraday chart, tallies the newest session on a daily one, and names the limits of what is stored', () => {
    expect(tradesInfo(bars, of({ trades }), 5000, 3)).toBe('3 trades of 5,000 lots or more.');
    expect(tradesInfo(bars, of({ trades, minLots: 8850, cut: true }), 5000, 1))
      .toBe('1 trade of 5,000 lots or more. The smallest size stored is 8,850 lots. A session here holds only its 500 largest trades.');
    const daily = of({ daily: [{ t: 20261118, count: 3, netLots: -900 }, { t: 20261119, count: 14, netLots: 3200 }] });
    expect(tradesInfo([bar(20261119)], daily, 5000, 0)).toBe('2026-11-19: 14 large trades, net +3,200 lots. Markers show on intraday charts.');
    expect(tradesInfo([bar(20261119)], of(), 5000, 0)).toBe('Markers show on intraday charts.');
  });

  const def = indicatorDef('bigTrades')!;
  it('gives the chart markers on intraday bars and none on daily ones', () => {
    expect(def.compute(bars, { size: 5000 }, data(of({ trades }))).marks).toHaveLength(3);
    expect(def.compute([bar(20261119)], { size: 5000 }, data(of({ trades }))).marks).toEqual([]);
    expect(def.compute(bars, { size: 5000 }, data({ state: 'notIdx', fetching: false }))).toMatchObject({ lines: [], note: ORDERFLOW_NOTES.notIdx });
  });
  it('says a crypto chart has no big trades, from any crypto flow state', () => {
    const states: ChartOrderflow[] = [
      of({ crypto: true }),
      { state: 'noCryptoSides', fetching: false },
      { state: 'cryptoFailed', fetching: false },
    ];
    for (const f of states) expect(def.compute(bars, { size: 5000 }, data(f)).note).toBe(NO_CRYPTO_LEVELS);
  });
});

describe('the credit Arthara is owed', () => {
  const level = { date: 20261119, factor: 1, all: [[1000, 10, 5]] as [number, number, number][], large: [[1000, 10, 5]] as [number, number, number][] };
  const panes = (arthara: boolean) => [
    indicatorDef('delta')!.compute([bar(1, 1000, 100000)], { style: 'Delta' }, data(of({ arthara, bars: [{ t: 1, buy: 40000, sell: 22000 }] }))).info,
    indicatorDef('flowLevels')!.compute([bar(20261119, 1000)], { sessions: '1', basis: 'All trades' }, data(of({ arthara, levels: [level] }))).info,
    indicatorDef('bigTrades')!.compute([bar(20261119)], { size: 5000 }, data(of({ arthara }))).info,
  ];

  it('every order-flow pane says "Data: Arthara" when a drawn session came from the add-on, and only then', () => {
    for (const info of panes(true)) expect(info).toMatch(/Data: Arthara$/);
    for (const info of panes(false)) expect(info ?? '').not.toContain('Arthara');
  });

  it('the catalog names both sources, not Invezgo alone', () => {
    for (const id of ['delta', 'flowLevels', 'bigTrades']) {
      expect(indicatorDef(id)!.description).toContain('From Invezgo or Arthara order flow.');
      expect(indicatorDef(id)!.description).not.toContain('From Invezgo order flow');
    }
  });

  it('names crypto in the descriptions of what works on it, and keeps the rest IDX-only', () => {
    expect(indicatorDef('delta')!.description).toContain('IDX stocks, and crypto from Binance.');
    for (const id of ['bookPressure', 'bookWalls', 'bookMicroprice', 'bookOfi', 'bookImpact']) {
      expect(indicatorDef(id)!.description, id).toContain('Intraday IDX and crypto charts.');
      expect(indicatorDef(id)!.description, id).not.toContain('Intraday IDX charts.');
    }
    expect(indicatorDef('flowLevels')!.description).toContain('Daily and intraday IDX charts.');
    expect(indicatorDef('bigTrades')!.description).toContain('Intraday IDX charts.');
  });
});

describe('zoneLabel', () => {
  const zone = { low: 5950, high: 6000, net: -1 };
  it('names a zone by its role against the last price first, and the flow that made it second', () => {
    expect(zoneLabel('sell', zone, 6050)).toBe('Support · sell flow 5,950–6,000');
    expect(zoneLabel('buy', zone, 5900)).toBe('Resistance · buy flow 5,950–6,000');
  });
  it('says the price is in the zone, both ends included', () => {
    expect(zoneLabel('buy', zone, 6000)).toBe('At price · buy flow 5,950–6,000');
    expect(zoneLabel('sell', zone, 5950)).toBe('At price · sell flow 5,950–6,000');
  });
  it('names the flow alone without a last price', () => {
    expect(zoneLabel('sell', zone, Number.NaN)).toBe('Sell flow 5,950–6,000');
  });
});
