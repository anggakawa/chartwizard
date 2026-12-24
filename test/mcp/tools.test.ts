import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseArgs, TOOLS, type ToolName } from '../../src/mcp/tools';
import { THEMES } from '../../src/renderer/chart/theme';

const NAMES: ToolName[] = [
  'get_status', 'list_tickers', 'get_watchlist', 'list_indicators', 'get_chart_data',
  'get_chart_image', 'scan_patterns', 'list_screens', 'run_screen', 'get_sectors',
  'get_engine_settings', 'set_engine_settings', 'get_backtest', 'run_strategy', 'get_broker_flow',
  'get_journal_summary', 'search_trades', 'get_trade_context', 'compare_cohorts', 'get_review',
  'list_paper_orders', 'place_paper_order', 'modify_paper_order', 'cancel_paper_order', 'update_paper_brackets', 'close_paper_position',
  'update_trade_journal', 'list_playbooks', 'update_watchlist', 'save_screen', 'sync_now',
  'list_price_alerts', 'create_price_alert', 'delete_price_alert',
];

const refusal = (name: ToolName, args: unknown): string => {
  const r = parseArgs(name, args);
  if (r.ok) throw new Error(`expected a refusal, got ${JSON.stringify(r.value)}`);
  return r.message;
};

describe('MCP tool definitions', () => {
  it('marks every tool that changes something, and only those, as not read-only', () => {
    expect(TOOLS.filter(t => !t.readOnly).map(t => t.name)).toEqual([
      'set_engine_settings', 'place_paper_order', 'modify_paper_order', 'cancel_paper_order', 'update_paper_brackets', 'close_paper_position',
      'update_trade_journal', 'update_watchlist', 'save_screen', 'sync_now', 'create_price_alert', 'delete_price_alert',
    ]);
  });

  it('checks a paper order before it leaves the bridge', () => {
    const order = { code: 'SGER', side: 'buy', type: 'limit', lots: 125, price: 580 };
    expect(parseArgs('place_paper_order', order).ok).toBe(true);
    expect(refusal('place_paper_order', { ...order, qty: 100 })).toBe('give lots or qty, exactly one');
    expect(refusal('place_paper_order', { ...order, price: undefined })).toBe('price is needed for a limit or stop order, and not for a market order');
    expect(refusal('place_paper_order', { ...order, type: 'market' })).toBe('price is needed for a limit or stop order, and not for a market order');
    expect(refusal('place_paper_order', { ...order, condition: { kind: 'close-above' } })).toBe('condition price goes with close-above and close-below only');
  });

  it('lists the tools in order', () => {
    expect(TOOLS.map(t => t.name)).toEqual(NAMES);
    for (const t of TOOLS) expect(t.description.length).toBeGreaterThan(20);
  });

  it('converts every input to JSON Schema for tools/list', () => {
    for (const t of TOOLS) expect(() => z.toJSONSchema(t.input), t.name).not.toThrow();
  });

  it('takes no arguments for the tools that need none', () => {
    for (const n of ['get_status', 'get_watchlist', 'list_indicators', 'list_screens', 'get_engine_settings'] as const) {
      expect(parseArgs(n, {})).toEqual({ ok: true, value: {} });
      expect(parseArgs(n, undefined)).toEqual({ ok: true, value: {} });
    }
  });

  it('applies the chart defaults', () => {
    expect(parseArgs('get_chart_data', { code: 'BBCA', tf: 'D' })).toEqual({
      ok: true, value: { code: 'BBCA', tf: 'D', adjusted: false, bars: 120, indicators: [] },
    });
    expect(parseArgs('get_chart_image', { code: 'BBCA', tf: 'W' })).toEqual({
      ok: true, value: { code: 'BBCA', tf: 'W', adjusted: false, bars: 120, indicators: [], patterns: 'all' },
    });
  });

  it('bounds bars per tool', () => {
    const ok = (name: ToolName, bars: number) => parseArgs(name, { code: 'BBCA', tf: 'D', bars }).ok;
    expect([1, 1000, 0, 1001].map(b => ok('get_chart_data', b))).toEqual([true, true, false, false]);
    expect([20, 500, 19, 501].map(b => ok('get_chart_image', b))).toEqual([true, true, false, false]);
    expect(refusal('get_chart_image', { code: 'BBCA', tf: 'D', bars: 19 })).toBe('bars must be 20–500');
    expect(refusal('get_chart_data', { code: 'BBCA', tf: 'D', bars: 1001 })).toBe('bars must be 1–1000');
    expect(refusal('get_chart_data', { code: 'BBCA', tf: 'D', bars: 1.5 })).toBe('bars must be 1–1000');
  });

  it('checks the timeframe', () => {
    expect(refusal('get_chart_data', { code: 'BBCA', tf: 'M' })).toBe('tf must be D or W');
    expect(refusal('get_chart_data', { code: 'BBCA' })).toBe('tf must be D or W');
  });

  it('refuses a ninth indicator', () => {
    const ind = (n: number) => Array.from({ length: n }, () => ({ id: 'rsi', params: { period: 14 } }));
    expect(parseArgs('get_chart_data', { code: 'BBCA', tf: 'D', indicators: ind(8) }).ok).toBe(true);
    expect(refusal('get_chart_data', { code: 'BBCA', tf: 'D', indicators: ind(9) })).toMatch(/^indicators must .*8/);
    expect(refusal('get_chart_data', { code: 'BBCA', tf: 'D', indicators: [{ params: {} }] })).toMatch(/^indicators\.0\.id must/);
    expect(refusal('get_chart_data', { code: 'BBCA', tf: 'D', indicators: [{ id: 'rsi', params: { period: 'x' } }] })).toMatch(
      /^indicators\.0\.params\./,
    );
  });

  it('refuses a code that is not a ticker', () => {
    for (const code of ['bbca', '../x', 'A'.repeat(21), '', 7]) {
      expect(refusal('get_chart_data', { code, tf: 'D' })).toMatch(/^code must be a ticker code/);
    }
    for (const code of ['BBCA', 'COMPOSITE', 'BRIS.JK', 'A'.repeat(20), 'AAPL.US', 'BTC-USD.CC']) {
      expect(parseArgs('get_chart_data', { code, tf: 'D' }).ok).toBe(true);
    }
  });

  it('takes either a screen id or filters', () => {
    const rule = { metric: 'price', op: 'gt', value: 1000 };
    expect(refusal('run_screen', { screen: 'momentum', filters: [rule] })).toBe('give screen or filters, not both');
    expect(refusal('run_screen', {})).toBe('give screen or filters, not both');
    expect(parseArgs('run_screen', { screen: 'momentum' })).toEqual({ ok: true, value: { screen: 'momentum', limit: 50 } });
    expect(parseArgs('run_screen', { filters: [rule] })).toEqual({ ok: true, value: { filters: [rule], limit: 50 } });
  });

  it('checks filters the way saved screens are checked', () => {
    expect(refusal('run_screen', { filters: [{ metric: 'nope', op: 'gt', value: 1 }] })).toMatch(/^filters\.0 must be a valid rule/);
    expect(refusal('run_screen', { filters: [{ metric: 'price', op: 'gt' }] })).toMatch(/^filters\.0 must be a valid rule/);
    expect(refusal('run_screen', { filters: [{ metric: 'rsi14', op: 'crossAbove', value: 30, days: 11 }] })).toMatch(/^filters\.0 /);
    const ratio = { metric: 'price', op: 'gt', factor: 1.1, other: 'sma50' };
    expect(parseArgs('run_screen', { filters: [ratio] }).ok).toBe(true);
    expect(refusal('run_screen', { filters: Array.from({ length: 31 }, () => ratio) })).toMatch(/^filters must .*30/);
  });

  it('checks the sort and columns', () => {
    const filters = [{ metric: 'price', op: 'gt', value: 1 }];
    expect(parseArgs('run_screen', { filters, sort: { key: 'code', dir: 'asc' }, columns: ['price', 'pe'] }).ok).toBe(true);
    expect(refusal('run_screen', { filters, sort: { key: 'bogus', dir: 'asc' } })).toMatch(/^sort\.key must/);
    expect(refusal('run_screen', { filters, columns: ['bogus'] })).toMatch(/^columns\.0 must/);
  });

  it('get_broker_flow takes a stock or a broker, never both', () => {
    expect(parseArgs('get_broker_flow', {})).toEqual({ ok: true, value: { limit: 50 } });
    expect(parseArgs('get_broker_flow', { stock: 'BRPT', limit: 5 })).toEqual({ ok: true, value: { stock: 'BRPT', limit: 5 } });
    expect(parseArgs('get_broker_flow', { broker: 'YP' })).toEqual({ ok: true, value: { broker: 'YP', limit: 50 } });
    expect(refusal('get_broker_flow', { stock: 'BRPT', broker: 'YP' })).toBe('give stock or broker, not both');
    expect(refusal('get_broker_flow', { broker: 'yp' })).toBe('broker must be a broker code such as YP');
    expect(refusal('get_broker_flow', { broker: 'TOOLONG' })).toBe('broker must be a broker code such as YP');
    expect(refusal('get_broker_flow', { stock: 'not a code' })).toBe('stock must be a ticker code such as BBCA or AAPL.US');
    expect(refusal('get_broker_flow', { limit: 501 })).toBe('limit must be 1–500');
  });

  it('limits rows', () => {
    expect(parseArgs('scan_patterns', { tf: 'D' })).toEqual({ ok: true, value: { tf: 'D', limit: 50 } });
    expect(parseArgs('scan_patterns', { tf: 'D', limit: 500 }).ok).toBe(true);
    expect(refusal('scan_patterns', { tf: 'D', limit: 501 })).toBe('limit must be 1–500');
    expect(refusal('run_screen', { screen: 'x', limit: 0 })).toBe('limit must be 1–500');
  });

  it('checks the scanner filters', () => {
    expect(parseArgs('scan_patterns', {
      tf: 'W', kinds: ['classic', 'candle'], biases: ['bullish'], statuses: ['breakout'], minScore: 0.5, minAvgValue: 1e9, limit: 10,
    }).ok).toBe(true);
    expect(refusal('scan_patterns', { tf: 'D', kinds: ['bogus'] })).toMatch(/^kinds\.0 must be one of classic, level, candle, divergence/);
    expect(refusal('scan_patterns', { tf: 'D', minScore: 1.1 })).toBe('minScore must be 0–1');
    expect(refusal('scan_patterns', { tf: 'D', minAvgValue: -1 })).toMatch(/^minAvgValue must/);
    expect(parseArgs('scan_patterns', { tf: 'D', market: 'CC' })).toEqual({ ok: true, value: { tf: 'D', market: 'CC', limit: 50 } });
    expect(refusal('scan_patterns', { tf: 'D', market: 'JP' })).toBe('market must be one of IDX, US, CC');
  });

  it('lists the screens of a market', () => {
    expect(parseArgs('list_screens', { market: 'US' })).toEqual({ ok: true, value: { market: 'US' } });
    expect(refusal('list_screens', { market: 'JP' })).toBe('market must be one of IDX, US, CC');
  });

  it('allows only the three liquidity thresholds for sectors', () => {
    expect(parseArgs('get_sectors', {})).toEqual({ ok: true, value: {} });
    for (const minValue of [5e8, 1e9, 5e9]) expect(parseArgs('get_sectors', { minValue }).ok).toBe(true);
    expect(refusal('get_sectors', { minValue: 2e9 })).toBe('minValue must be 500000000, 1000000000 or 5000000000');
    for (const level of ['sector', 'subsector', 'industry']) expect(parseArgs('get_sectors', { level }).ok).toBe(true);
    expect(refusal('get_sectors', { level: 'sub_industry' })).toBe('level must be sector, subsector or industry');
  });

  it('accepts a theme id or none', () => {
    expect(parseArgs('get_chart_image', { code: 'BBCA', tf: 'D' }).ok).toBe(true);
    for (const t of THEMES) expect(parseArgs('get_chart_image', { code: 'BBCA', tf: 'D', theme: t.id }).ok).toBe(true);
    expect(refusal('get_chart_image', { code: 'BBCA', tf: 'D', theme: 'neon' })).toMatch(/^theme must be one of /);
  });

  it('takes a pattern key, all or none', () => {
    expect(parseArgs('get_chart_image', { code: 'BBCA', tf: 'D', patterns: 'none' }).ok).toBe(true);
    expect(parseArgs('get_chart_image', { code: 'BBCA', tf: 'D', patterns: 'hs-top:1:2' }).ok).toBe(true);
    expect(refusal('get_chart_image', { code: 'BBCA', tf: 'D', patterns: '' })).toMatch(/^patterns must/);
  });

  it('bounds the ticker query', () => {
    expect(parseArgs('list_tickers', {})).toEqual({ ok: true, value: {} });
    expect(parseArgs('list_tickers', { query: 'bca' })).toEqual({ ok: true, value: { query: 'bca' } });
    expect(refusal('list_tickers', { query: 'x'.repeat(65) })).toMatch(/^query must/);
  });

  it('takes engine overrides as an object, leaving the settings themselves to the app', () => {
    expect(parseArgs('set_engine_settings', { overrides: { atrPeriod: 10, double: { priorBars: 5 } } })).toEqual({
      ok: true, value: { overrides: { atrPeriod: 10, double: { priorBars: 5 } } },
    });
    expect(parseArgs('set_engine_settings', { overrides: {} }).ok).toBe(true);
    expect(refusal('set_engine_settings', {})).toMatch(/^overrides must be an object/);
    expect(refusal('set_engine_settings', { overrides: [1] })).toMatch(/^overrides must be an object/);
  });

  it('applies the Backtest tab defaults and checks the backtest filter', () => {
    expect(parseArgs('get_backtest', {})).toEqual({
      ok: true, value: { kind: 'classic', horizon: 20, period: 'all', bias: 'all', minScore: 0 },
    });
    expect(parseArgs('get_backtest', { kind: 'candle', horizon: 5, period: '3y', bias: 'bullish', minAvgValue: 0, minScore: 0.5, sector: 'Financials' }).ok).toBe(true);
    expect(refusal('get_backtest', { kind: 'level' })).toBe('kind must be one of classic, candle, divergence');
    expect(refusal('get_backtest', { horizon: 7 })).toBe('horizon must be 5, 10 or 20');
    expect(refusal('get_backtest', { period: '2y' })).toBe('period must be one of all, 5y, 3y, 1y');
    expect(refusal('get_backtest', { bias: 'neutral' })).toBe('bias must be all, bullish or bearish');
    expect(refusal('get_backtest', { minScore: 2 })).toBe('minScore must be 0–1');
    expect(refusal('get_backtest', { minAvgValue: -1 })).toMatch(/^minAvgValue must/);
    expect(refusal('get_backtest', { sector: '' })).toMatch(/^sector must/);
  });

  it('applies the default exit rules and checks every bound of a strategy', () => {
    expect(parseArgs('run_strategy', {})).toEqual({
      ok: true, value: { kind: 'classic', period: 'all', bias: 'all', minScore: 0, stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0 },
    });
    expect(parseArgs('run_strategy', {
      kind: 'candle', period: '3y', bias: 'bullish', minAvgValue: 0, minScore: 0.5, sector: 'Financials',
      stop: { type: 'percent', pct: 0.05 }, target: { type: 'pattern' }, trailPct: 0.08, maxHold: 40, costPct: 0.004,
    })).toEqual({
      ok: true, value: {
        kind: 'candle', period: '3y', bias: 'bullish', minAvgValue: 0, minScore: 0.5, sector: 'Financials',
        stop: { type: 'percent', pct: 0.05 }, target: { type: 'pattern' }, trailPct: 0.08, maxHold: 40, costPct: 0.004,
      },
    });
    for (const args of [
      { stop: { type: 'invalidation' }, target: { type: 'percent', pct: 0.5 } }, { stop: { type: 'percent', pct: 0.001 }, trailPct: 0.5 },
      { trailPct: 0.001, maxHold: 1, costPct: 0.05 }, { maxHold: 250, stop: null, target: null, trailPct: null },
    ]) expect(parseArgs('run_strategy', args).ok, JSON.stringify(args)).toBe(true);

    // The filter is get_backtest's, with the same refusals.
    expect(refusal('run_strategy', { kind: 'level' })).toBe('kind must be one of classic, candle, divergence');
    expect(refusal('run_strategy', { period: '2y' })).toBe('period must be one of all, 5y, 3y, 1y');
    expect(refusal('run_strategy', { bias: 'neutral' })).toBe('bias must be all, bullish or bearish');
    expect(refusal('run_strategy', { minScore: 2 })).toBe('minScore must be 0–1');
    expect(refusal('run_strategy', { minAvgValue: -1 })).toMatch(/^minAvgValue must/);
    expect(refusal('run_strategy', { sector: '' })).toMatch(/^sector must/);

    const STOP = 'stop must be null, {type:"percent",pct} or {type:"invalidation"}';
    const TARGET = 'target must be null, {type:"percent",pct} or {type:"pattern"}';
    // A wrong shape, a percent rule without its percent included, is refused whole.
    for (const stop of [{ type: 'pattern' }, { type: 'percent' }, 'none', 0.05, {}, []]) expect(refusal('run_strategy', { stop }), JSON.stringify(stop)).toBe(STOP);
    for (const target of [{ type: 'invalidation' }, { type: 'percent', pct: '0.1' }, 'pattern', 0.1, {}]) {
      expect(refusal('run_strategy', { target }), JSON.stringify(target)).toBe(TARGET);
    }
    // A percent out of range is refused by that field, with its bounds.
    for (const p of [0, 0.0009, 0.51]) {
      expect(refusal('run_strategy', { stop: { type: 'percent', pct: p } })).toBe('stop.pct must be 0.001–0.5');
      expect(refusal('run_strategy', { target: { type: 'percent', pct: p } })).toBe('target.pct must be 0.001–0.5');
    }
    for (const trailPct of [0, 0.0009, 0.6, '0.1']) expect(refusal('run_strategy', { trailPct })).toBe('trailPct must be 0.001–0.5');
    for (const maxHold of [0, 251, 2.5, '20', null]) expect(refusal('run_strategy', { maxHold })).toBe('maxHold must be a whole number from 1 to 250');
    for (const costPct of [-0.001, 0.051, '0', null]) expect(refusal('run_strategy', { costPct })).toBe('costPct must be 0–0.05');
    // Optional IDX realism arguments: valid values pass, invalid bounds/types refuse cleanly.
    expect(parseArgs('run_strategy', { buyCostPct: 0.0015, sellCostPct: 0.0025, longOnly: true, respectLimits: true })).toMatchObject({
      ok: true, value: { buyCostPct: 0.0015, sellCostPct: 0.0025, longOnly: true, respectLimits: true },
    });
    for (const buyCostPct of [-0.001, 0.051, '0.0015', null]) expect(refusal('run_strategy', { buyCostPct })).toBe('buyCostPct must be 0–0.05');
    for (const sellCostPct of [-0.001, 0.051, '0.0025', null]) expect(refusal('run_strategy', { sellCostPct })).toBe('sellCostPct must be 0–0.05');
    for (const longOnly of ['true', 1, null]) expect(refusal('run_strategy', { longOnly })).toBe('longOnly must be true or false');
    for (const respectLimits of ['false', 0, null]) expect(refusal('run_strategy', { respectLimits })).toBe('respectLimits must be true or false');
  });

  it('a strategy takes no horizon: its hold is maxHold', () => {
    const parsed = parseArgs('run_strategy', { horizon: 5 });
    expect(parsed.ok && 'horizon' in parsed.value).toBe(false);
    const schema = z.toJSONSchema(TOOLS.find(t => t.name === 'run_strategy')!.input) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties).sort()).toEqual(['bias', 'buyCostPct', 'costPct', 'kind', 'longOnly', 'maxHold', 'minAvgValue', 'minScore', 'period', 'respectLimits', 'sector', 'sellCostPct', 'stop', 'target', 'trailPct']);
  });

  it('run_strategy says what its numbers leave out and what to judge them against', () => {
    expect(TOOLS.find(t => t.name === 'run_strategy')!.description).toBe(
      'Backtests the stored pattern signals as trades under exit rules, on IDX daily bars: entry at the next day\'s open, exit by a stop, a target, a trailing stop or after maxHold bars, optionally less a round-trip cost. Read-only and takes seconds; call it several times to compare rules. Stops and targets fill at their level or at the open after a gap, a bar touching both counts as the stop, there is no slippage, and bearish trades are shorts that IDX does not offer; every signal is its own trade, so the numbers are not a portfolio return. Baseline: a random IDX stock-day held 20 bars as a long is up 42.9% of the time with a median of −1.3%, so judge a win rate against that, not against 50%.',
    );
  });

  it('applies the journal defaults and checks the book, timeframe and dimension fields', () => {
    expect(parseArgs('get_journal_summary', {})).toEqual({ ok: true, value: { timeframe: 'all' } });
    expect(parseArgs('get_journal_summary', { bookId: 'book-1', timeframe: '90d' })).toEqual({ ok: true, value: { bookId: 'book-1', timeframe: '90d' } });
    expect(parseArgs('get_journal_summary', { timeframe: 'today' })).toEqual({ ok: true, value: { timeframe: 'today' } });
    expect(parseArgs('compare_cohorts', { dimension: 'setup' })).toEqual({ ok: true, value: { timeframe: 'all', dimension: 'setup' } });
    expect(parseArgs('get_review', {})).toEqual({ ok: true, value: { timeframe: '30d' } });
    expect(parseArgs('get_review', { bookId: 'b', timeframe: 'all' })).toEqual({ ok: true, value: { bookId: 'b', timeframe: 'all' } });

    const tf = 'timeframe must be one of all, today, 30d, 90d, ytd';
    for (const name of ['get_journal_summary', 'search_trades', 'compare_cohorts', 'get_review'] as const) {
      const args = name === 'compare_cohorts' ? { timeframe: '1y', dimension: 'setup' } : { timeframe: '1y' };
      expect(refusal(name, args), name).toBe(tf);
    }
    for (const bookId of ['', 'x'.repeat(65), 7]) {
      expect(refusal('get_journal_summary', { bookId }), String(bookId)).toBe('bookId must be a book id');
    }
    for (const dimension of ['setup', 'symbol', 'side', 'exit-reason', 'mistake', 'emotion', 'weekday']) {
      expect(parseArgs('compare_cohorts', { dimension }).ok, dimension).toBe(true);
    }
    expect(refusal('compare_cohorts', {})).toBe('dimension must be one of setup, symbol, side, exit-reason, mistake, emotion, weekday');
    expect(refusal('compare_cohorts', { dimension: 'hour' })).toBe('dimension must be one of setup, symbol, side, exit-reason, mistake, emotion, weekday');
  });

  it('applies the search_trades defaults and checks every filter bound', () => {
    expect(parseArgs('search_trades', {})).toEqual({
      ok: true, value: { timeframe: 'all', side: 'all', result: 'all', review: 'all', limit: 50 },
    });
    expect(parseArgs('search_trades', {
      bookId: 'b', timeframe: 'ytd', query: 'bca', side: 'short', result: 'wins', review: 'reviewed', setup: 'breakout', mistake: 'fomo', limit: 200,
    }).ok).toBe(true);
    expect(refusal('search_trades', { limit: 0 })).toBe('limit must be 1–200');
    expect(refusal('search_trades', { limit: 201 })).toBe('limit must be 1–200');
    expect(refusal('search_trades', { limit: 1.5 })).toBe('limit must be 1–200');
    expect(refusal('search_trades', { query: 'x'.repeat(81) })).toBe('query must be at most 80 characters');
    expect(refusal('search_trades', { setup: 'x'.repeat(81) })).toBe('setup must be at most 80 characters');
    expect(refusal('search_trades', { mistake: 'x'.repeat(41) })).toBe('mistake must be at most 40 characters');
    expect(refusal('search_trades', { side: 'both' })).toBe('side must be all, long or short');
    expect(refusal('search_trades', { result: 'breakeven' })).toBe('result must be all, wins or losses');
    expect(refusal('search_trades', { review: 'pending' })).toBe('review must be all, reviewed or unreviewed');
  });

  it('requires a trade id for get_trade_context', () => {
    expect(parseArgs('get_trade_context', { tradeId: 't-1' })).toEqual({ ok: true, value: { tradeId: 't-1' } });
    expect(parseArgs('get_trade_context', { bookId: 'b', tradeId: 't-1' })).toEqual({ ok: true, value: { bookId: 'b', tradeId: 't-1' } });
    expect(refusal('get_trade_context', {})).toBe('tradeId must be a trade id');
    expect(refusal('get_trade_context', { tradeId: '' })).toBe('tradeId must be a trade id');
    expect(refusal('get_trade_context', { tradeId: 'x'.repeat(129) })).toBe('tradeId must be a trade id');
  });

  it('refuses arguments that are not an object', () => {
    expect(refusal('get_chart_data', 'BBCA')).toMatch(/must be an object/);
  });
});
