// The Broker flow tab's words and numbers.
import { describe, expect, it } from 'vitest';
import type { BrokerReport, EntryRow, ExitRow, RotationStock, RotationStockRow, StockState } from '../../../src/shared/broker-rotation';
import {
  fmtBn, fmtBnPlain, fmtNum, fmtPct, fmtSession, sortStocks, stockLines, summaryLines, tierLine, toneOf, trendText, triggerText, windowsText,
} from '../../../src/renderer/rotation/view';

const BN = 1e9;
const state = (o: Partial<StockState> = {}): StockState => ({
  close: 750, r1: -0.068, r5: -0.06, r20: -0.37, rsi14: 27, pos52: 0, volRatio: 1.55, volRatioPrev: 1.2,
  vs20: -0.31, vs50: -0.44, vs200: -0.56, ma20: 1079, returns: [], ...o,
});
const exit = (code: string, net: number): ExitRow => ({ code, net5: net * BN, net15: 0, delta: null, conviction: -0.3, footprint: -0.02, daily: [], timing: null });
const entry = (code: string, net: number, o: Partial<EntryRow> = {}): EntryRow => ({
  code, net5: net * BN, net15: 0, delta: null, conviction: 0.14, footprint: 0.02, daily: [], tag: 'new', status: 'bottom', timing: null,
  cobuyers: 33, cobuyersNet: 293.8 * BN, volume: 'present', tier: 'B', triggers: [], ...o,
});
const report = (o: Partial<BrokerReport> = {}): BrokerReport => ({
  broker: 'YP', gross5: 5032 * BN, net5: 12.4 * BN, exits: [], entries: [], held: [], overhang: [], topBuys: [], topSells: [], ...o,
});
const W = { recent: [20261110, 20261111, 20261112, 20261113, 20261116], base: [20261020, 20261021], timing: [] };

describe('numbers', () => {
  it('writes rupiah as signed billions', () => {
    expect(fmtBn(26.58 * BN)).toBe('+26.6');
    expect(fmtBn(-134 * BN)).toBe('−134.0');
    expect(fmtBn(1234.5 * BN)).toBe('+1,234.5');
    expect(fmtBn(0)).toBe('0.0');
    expect(fmtBn(-0.01 * BN)).toBe('0.0');
    expect(fmtBnPlain(1591.4 * BN)).toBe('1,591');
  });

  it('writes fractions as signed percentages and a missing one as a dash', () => {
    expect(fmtPct(0.05)).toBe('+5%');
    expect(fmtPct(-0.3724)).toBe('−37%');
    expect(fmtPct(-0.068, 1)).toBe('−6.8%');
    expect(fmtPct(0)).toBe('0%');
    expect(fmtPct(-0.001)).toBe('0%');
    expect(fmtPct(null)).toBe('—');
  });

  it('writes plain numbers with a real minus', () => {
    expect(fmtNum(0.139)).toBe('0.14');
    expect(fmtNum(-0.98)).toBe('−0.98');
    expect(fmtNum(-0.001)).toBe('0.00');
    expect(fmtNum(26.7, 0)).toBe('27');
    expect(fmtNum(null)).toBe('—');
  });

  it('tones a figure by its sign', () => {
    expect([toneOf(1), toneOf(-1), toneOf(0), toneOf(null)]).toEqual(['up', 'down', '', '']);
  });

  it('names a session and the windows', () => {
    expect(fmtSession(20261116)).toBe('16 Nov');
    expect(fmtSession(20260105)).toBe('5 Jan');
    expect(windowsText(W)).toBe('5 sessions 10 Nov – 16 Nov against the 2 before');
    expect(windowsText({ recent: [20261116], base: [], timing: [] })).toBe('1 session 16 Nov – 16 Nov, no earlier sessions to compare with');
  });
});

describe('triggerText', () => {
  it('says what to watch for, with the level or the broker', () => {
    expect(triggerText({ kind: 'volume' }, 'YP')).toBe('volume above 1.2× its 20-day average two sessions running');
    expect(triggerText({ kind: 'volumeCools' }, 'YP')).toBe('volume back under 5× without the price giving way');
    expect(triggerText({ kind: 'reclaimMa20', price: 1079.25 }, 'YP')).toBe('a close back above the 20-day average (about 1,079)');
    expect(triggerText({ kind: 'sellerStops', broker: 'KZ' }, 'YP')).toBe('the largest seller KZ stops (its 5-session net at zero or above)');
    expect(triggerText({ kind: 'cobuyers', now: 2 }, 'YP')).toBe('3 or more other brokers net buying above Rp0.5 bn (now 2)');
    expect(triggerText({ kind: 'conviction', now: 0.139 }, 'YP')).toBe("YP's conviction at 0.5 or above (now 0.14)");
  });

  it('a tier line lists them, or says all three are met', () => {
    const e = entry('BRPT', 26.6, { triggers: [{ kind: 'reclaimMa20', price: 1079 }, { kind: 'sellerStops', broker: 'KZ' }] });
    expect(tierLine(e, 'YP', 1.55)).toBe(
      '33 other brokers buying (+293.8), conviction 0.14, volume 1.55× (demand). Watch for: a close back above the 20-day average (about 1,079); the largest seller KZ stops (its 5-session net at zero or above).',
    );
    expect(tierLine(entry('X', 2, { cobuyers: 1, cobuyersNet: 2 * BN, volume: null }), 'YP', null)).toBe(
      '1 other broker buying (+2.0), conviction 0.14, volume —×. All three conditions are met.',
    );
  });
});

describe('summaryLines', () => {
  it('names the largest exits and entries and counts the held-back ones', () => {
    const r = report({
      exits: [exit('BBCA', -82), exit('TLKM', -22.5), exit('BBRI', -20.3), exit('ASII', -19.6), exit('BBNI', -18.4)],
      entries: [entry('BMRI', 51.8, { status: 'extended', tier: null }), entry('BRPT', 26.6), entry('AMMN', 12.6, { status: 'basing' })],
      overhang: [{ broker: 'AK', codes: ['A', 'B'] }, { broker: 'BK', codes: ['A'] }],
    });
    const states = new Map([['BRPT', state()], ['AMMN', state({ vs200: 0.1 })]]);
    expect(summaryLines(r, states, W)).toEqual([
      'Leaving: BBCA −82.0, TLKM −22.5, BBRI −20.3, ASII −19.6 (5-session net, Rp bn; 5 stocks sold while the price was strong).',
      'Entering: BMRI +51.8, BRPT +26.6, AMMN +12.6; 2 of 3 are still held back.',
      'Risk: seller overhang from AK (2 targets), BK (1 target); 1 of 2 held-back targets are below the 200-day average, where a fall is not yet a bargain.',
    ]);
  });

  it('counts the chasing buys once the timing window is there', () => {
    const timing = { buyAt: 9, buyNet: 1, surgeAt: 5, surge: 0.05 };
    const r = report({ entries: [entry('AAAA', 5, { status: null, tier: null, timing: { label: 'chasing', ...timing } }), entry('BBBB', 3, { status: null, tier: null, timing: { label: 'early', ...timing } })] });
    expect(summaryLines(r, new Map(), W)[2]).toBe("Risk: 1 of 2 buys came on or after the stock's best day (chasing).");
  });

  it('says so when there is nothing on a side, and when only one window is stored', () => {
    expect(summaryLines(report(), new Map(), W)).toEqual(['Leaving: nothing sold into strength above Rp1 bn.', 'Entering: no net buying above Rp1 bn.', 'Risk: no target to judge.']);
    expect(summaryLines(report(), new Map(), { ...W, base: [] })[2]).toBe('Risk: only one window is stored, so early buying cannot be told from chasing.');
  });
});

describe('a stock', () => {
  const flow = (broker: string, net: number) => ({ broker, net5: net * BN, net15: 0, delta: null, conviction: 0, footprint: 0, daily: [] });
  const stock: RotationStock = {
    code: 'BRPT', name: 'Barito Pacific', state: state(), turnover5: 1591 * BN, buyers: [], sellers: [], nBuy: 61, nSell: 19,
    buy: [flow('XL', 56.3), flow('CC', 45.4), flow('AK', 38.7), flow('XC', 27)],
    sell: [flow('KZ', -134), flow('ZP', -121.8), flow('BB', -56.8), flow('HD', -5.1)],
  };

  it('reads its trend off the 200-day average', () => {
    expect(trendText(state())).toBe('below its 200-day average (a downtrend: lower is not yet cheap)');
    expect(trendText(state({ vs200: 0.02 }))).toBe('above its 200-day average');
    expect(trendText(state({ vs200: null }))).toBe('no 200-day average yet');
  });

  it('is told in four sentences', () => {
    expect(stockLines(stock, 'present')).toEqual([
      'Price −6.8% on the last session, −6% over 5 sessions and −37% over 20; RSI 27, 52-week position 0.00, below its 200-day average (a downtrend: lower is not yet cheap).',
      'Last volume 1.55× its 20-day average, demand is there.',
      'The largest sellers (KZ, ZP, BB) let go of Rp312.6 bn, 19.6% of the 5-session turnover; the largest buyers (XL, CC, AK) took Rp140.4 bn.',
      '61 brokers net bought and 19 net sold. A net is zero-sum: what one side bought is what the other sold, not new money.',
    ]);
  });

  it('says when nobody sells and when there is no volume average', () => {
    const lines = stockLines({ ...stock, sell: [], nSell: 0, state: state({ volRatio: null }) }, null);
    expect(lines[1]).toBe('Last volume has no 20-day average to compare with.');
    expect(lines[2]).toBe('No broker is a net seller.');
  });
});

describe('sortStocks', () => {
  const row = (code: string, name: string, turnover: number, o: Partial<StockState> = {}, buyer?: number, seller?: number): RotationStockRow => ({
    code, name, state: state(o), turnover5: turnover * BN, nBuy: 1, nSell: 1,
    buyers: buyer === undefined ? [] : [{ broker: 'YP', net: buyer * BN }], sellers: seller === undefined ? [] : [{ broker: 'ZP', net: seller * BN }],
  });
  const rows = [row('BBCA', 'Bank Central Asia', 900, { r5: 0.05 }, 90, -45), row('BRPT', 'Barito Pacific', 300, { r5: -0.06 }, 60, -150), row('ANTM', 'Aneka Tambang', 500, { r5: null })];
  const codes = (sort: Parameters<typeof sortStocks>[1], q = '') => sortStocks(rows, sort, q).map(r => r.code);

  it('orders by a figure either way, the stock without it last', () => {
    expect(codes({ key: 'turnover5', dir: 'desc' })).toEqual(['BBCA', 'ANTM', 'BRPT']);
    expect(codes({ key: 'r5', dir: 'desc' })).toEqual(['BBCA', 'BRPT', 'ANTM']);
    expect(codes({ key: 'r5', dir: 'asc' })).toEqual(['BRPT', 'BBCA', 'ANTM']);
    expect(codes({ key: 'code', dir: 'asc' })).toEqual(['ANTM', 'BBCA', 'BRPT']);
  });

  it('orders a side by its largest broker’s share of the turnover', () => {
    expect(codes({ key: 'buyer', dir: 'desc' })).toEqual(['BRPT', 'BBCA', 'ANTM']);
    expect(codes({ key: 'seller', dir: 'desc' })).toEqual(['BRPT', 'BBCA', 'ANTM']);
  });

  it('filters by code or name, whatever the case', () => {
    expect(codes({ key: 'code', dir: 'asc' }, ' bank ')).toEqual(['BBCA']);
    expect(codes({ key: 'code', dir: 'asc' }, 'b')).toEqual(['ANTM', 'BBCA', 'BRPT']);
    expect(codes({ key: 'code', dir: 'asc' }, 'br')).toEqual(['BRPT']);
    expect(codes({ key: 'code', dir: 'asc' }, 'zzz')).toEqual([]);
  });

  it('does not change the list it was given', () => {
    codes({ key: 'code', dir: 'asc' });
    expect(rows.map(r => r.code)).toEqual(['BBCA', 'BRPT', 'ANTM']);
  });
});
