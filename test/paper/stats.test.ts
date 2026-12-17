import { describe, expect, it } from 'vitest';
import { closePosition, createEmptyPaperState, placeOrder } from '../../src/shared/paper-engine';
import {
  accountSummary, activePaperCount, MISTAKE_TAG_PRESETS, SETUP_TAG_PRESETS, tagBreakdown, tradesToCsv,
} from '../../src/shared/paper-stats';

let seq = 0;
const idGen = () => `st-${++seq}`;

describe('paper stats', () => {
  it('computes equity, win rate, profit factor, max drawdown and CSV export', () => {
    let s = createEmptyPaperState(1000);
    // Trade 1: +$500 win
    s = placeOrder(s, { code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 200, currentPrice: 200, barTime: 20261101 }, { idGen });
    s = closePosition(s, { code: 'AAPL.US', price: 250, barTime: 20261102 }, { idGen });
    // Trade 2: -$250 loss (drawdown from 10,500 -> 10,250 = 2.38%)
    s = placeOrder(s, { code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 250, currentPrice: 250, barTime: 20261103 }, { idGen });
    s = closePosition(s, { code: 'AAPL.US', price: 225, barTime: 20261104 }, { idGen });
    // Open position: 10 @ 220, mark @ 230 (+$100 open)
    s = placeOrder(s, { code: 'MSFT.US', side: 'buy', orderType: 'market', qty: 10, price: 220, currentPrice: 220, barTime: 20261105 }, { idGen });

    const sum = accountSummary(s, 'USD', new Map([['MSFT.US', 230]]));
    expect(sum.balance).toBeCloseTo(10_250, 4);
    expect(sum.unrealizedPnl).toBeCloseTo(100, 4);
    expect(sum.equity).toBeCloseTo(10_350, 4);
    expect(sum.realizedPnl).toBeCloseTo(250, 4);
    expect(sum.winRate).toBeCloseTo(50, 4);
    expect(sum.profitFactor).toBeCloseTo(2, 4);
    expect(sum.maxDrawdownPct).toBeCloseTo((250 / 10_500) * 100, 3);
    expect(activePaperCount(s)).toBe(1);

    const csv = tradesToCsv(s.trades);
    expect(csv.split('\n')).toHaveLength(3);
    expect(csv).toContain('AAPL.US,USD,long');
  });

  it('offers setup/mistake tag presets and computes per-tag breakdowns', () => {
    expect(SETUP_TAG_PRESETS).toEqual(['Breakout', 'Pullback', 'S/R Bounce', 'Divergence', 'Pattern', 'Scalp']);
    expect(MISTAKE_TAG_PRESETS).toEqual(['FOMO', 'Early Entry', 'Moved SL', 'Oversized', 'Revenge']);

    let s = createEmptyPaperState(1000);
    // Trade 1: +$200 (+20%), tagged Breakout + Pullback.
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 100, currentPrice: 100, barTime: 20261101,
      tags: ['Breakout', 'Pullback'],
    }, { idGen });
    s = closePosition(s, { code: 'AAPL.US', price: 120, barTime: 20261102 }, { idGen });
    // Trade 2: -$100 (-10%), tagged Breakout + FOMO.
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 100, currentPrice: 100, barTime: 20261103,
      tags: ['Breakout', 'FOMO'], note: 'late chase',
    }, { idGen });
    s = closePosition(s, { code: 'AAPL.US', price: 90, barTime: 20261104 }, { idGen });

    const stats = tagBreakdown(s.trades);
    const byTag = new Map(stats.map(st => [st.tag, st]));
    expect(byTag.get('Breakout')).toMatchObject({ tag: 'Breakout', trades: 2, winRate: 50, netPnl: 100 });
    expect(byTag.get('Breakout')?.avgReturnPct).toBeCloseTo(5, 6);
    expect(byTag.get('Pullback')).toMatchObject({ tag: 'Pullback', trades: 1, winRate: 100, netPnl: 200 });
    expect(byTag.get('FOMO')).toMatchObject({ tag: 'FOMO', trades: 1, winRate: 0, netPnl: -100 });
    expect(stats).toHaveLength(3);
    expect(tagBreakdown([])).toEqual([]);
  });

  it('exports Tags and Note CSV columns with RFC-4180 quoting', () => {
    let s = createEmptyPaperState(1000);
    s = placeOrder(s, {
      code: 'AAPL.US', side: 'buy', orderType: 'market', qty: 10, price: 100, currentPrice: 100, barTime: 20261101,
      tags: ['Breakout', 'Pullback'], note: 'hello, "world"',
    }, { idGen });
    s = closePosition(s, { code: 'AAPL.US', price: 110, barTime: 20261102 }, { idGen });
    const lines = tradesToCsv(s.trades).split('\n');
    expect(lines[0].endsWith(',Reason,Tags,Note')).toBe(true);
    expect(lines[1].endsWith(',manual,Breakout;Pullback,"hello, ""world"""')).toBe(true);
  });
});
