// Tests for the app's MCP tools, run against fake handlers: a synthetic chart, two scanner rows, three screener rows and one sector payload.
import { describe, expect, it, vi } from 'vitest';
import { McpError } from '../../../src/main/mcp/errors';
import { createMcpService, type McpServiceDeps, type RenderJob } from '../../../src/main/mcp/service';
import { DEFAULTS } from '../../../src/engine';
import { WHOLE_NUMBERS } from '../../../src/main/engine-settings';
import { TOOLS, WRITE_TOOLS, type ToolName } from '../../../src/mcp/tools';
import { MESSAGES } from '../../../src/mcp/wire';
import { INDICATORS } from '../../../src/renderer/chart/indicators';
import { hitKey } from '../../../src/renderer/chart/overlays';
import { ymdToIso } from '../../../src/renderer/format';
import { DEFAULT_COLUMNS_BY_MARKET, PRESETS, presetsFor } from '../../../src/renderer/screener/presets';
import { runScreen } from '../../../src/renderer/screener/screen';
import type { BacktestStats } from '../../../src/shared/backtest';
import type {
  BrokerRotationOverview, RotationBrokerPayload, RotationStockPayload, RotationStockRow, RotationUnavailable, StockBrokerFlow, StockState,
} from '../../../src/shared/broker-rotation';
import { DEFAULT_STRATEGY_REQUEST, type StrategyRequest, type StrategyResult } from '../../../src/shared/strategy';
import { compareScannerRows, DEFAULT_MIN_AVG_VALUE } from '../../../src/shared/scanner-filter';
import { emptyHistory, METRIC_KEYS, type Metrics, type Screen, type ScreenerPayload, type ScreenerRow } from '../../../src/shared/screener';
import type { AppStatus, ChartPayload, ScannerRow, SettingsView } from '../../../src/shared/ipc';
import type { SectorPayload } from '../../../src/shared/sectors';
import type { PatternHit } from '../../../src/shared/types';
import type {
  JournalBookAnalytics, JournalBookDetail, JournalBookSummary, JournalBreakdownRow, JournalKpi, JournalOpenPosition,
  JournalTimeframe, JournalTradeRow, TradeMetadata,
} from '../../../src/shared/trading/journal-types';
import { DEFAULT_TRADE_METADATA } from '../../../src/shared/trading/journal-meta';
import type { TradeChecklist } from '../../../src/shared/trading/journal-v2-types';
import { synth } from '../../helpers/synth';

const bars = synth([100, 399]);
const hitA: PatternHit = {
  kind: 'classic', name: 'double_top', bias: 'bearish', status: 'confirmed', startIdx: 200, endIdx: 250,
  points: [{ idx: 200, price: 300, role: 'peak1' }, { idx: 250, price: 299, role: 'peak2' }], score: 0.8,
};
const hitB: PatternHit = {
  kind: 'candle', name: 'hammer', bias: 'bullish', status: 'forming', startIdx: 280, endIdx: 281,
  points: [{ idx: 281, price: 380, role: 'body' }], score: 0.5,
};
const chart = (over: Partial<ChartPayload> = {}): ChartPayload => ({
  code: 'BBCA', name: 'Bank Central Asia', tf: 'D', adjusted: false, rsiPeriod: 14, bars, hits: [hitA, hitB], detectorErrors: [], live: null, notice: null, flow: { state: 'off' }, orderflow: { state: 'off', fetching: false }, ...over,
});

const scannerRows: ScannerRow[] = [
  { code: 'AAAA', name: 'AAAA Tbk', tf: 'D', startDate: 20260901, endDate: 20260910, avgValue20: 2e9, volRatio20: 1.5, hit: hitB },
  { code: 'BBBB', name: 'BBBB Tbk', tf: 'D', startDate: 20260801, endDate: 20260910, avgValue20: 5e8, volRatio20: null, hit: hitA },
];

const empty = Object.fromEntries(METRIC_KEYS.map(k => [k, null])) as Metrics;
const srow = (code: string, m: Partial<Metrics> = {}, sector: string | null = 'Financials'): ScreenerRow =>
  ({ code, name: `${code} Tbk`, sector, industry: null, metrics: { ...empty, ...m }, history: emptyHistory() });
const screenerRows = [
  srow('AAAA', { price: 110, sma20: 100, change1d: 5, avgValue20: 2e10 }),
  srow('BBBB', { price: 90, sma20: 100, change1d: -4, avgValue20: 2e10 }),
  srow('CCCC', { price: 120, sma20: 100, change1d: 1, avgValue20: 5e8 }),
];
const sectorPayload: SectorPayload = {
  latestDate: 20261027, snapshot: { date: 20261027, count: 900, error: null }, minValue: 1e9, level: 'sector', source: 'idx-ic',
  index: { d1: 0.5, w1: 1, m1: 2, m3: 3, m6: 4, y1: null },
  sectors: [{
    sector: 'Financials', members: [{ code: 'BBCA', weight: 0.6 }, { code: 'BBRI', weight: 0.4 }],
    returns: { d1: 1, w1: 2, m1: 3, m3: 4, m6: 5, y1: 6 },
    rrg: { D: [{ date: 20261027, ratio: 101, momentum: 102 }], W: [] }, quadrant: { D: 'leading', W: null }, tooFew: false,
  }],
};
const status = (over: Partial<AppStatus> = {}): AppStatus => ({
  provider: 'eodhd', noticeAccepted: true, latestDate: 20261027, callsToday: 0, live: null, sync: { running: false, phase: null, done: 0, total: 0, apiCalls: 0 },
  scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 }, intradayScan: { running: false, tf: null, done: 0, total: 0 }, intradayStore: { running: false, done: 0, total: 0, startedAt: null }, lastRun: { status: 'ok', message: 'secret detail', finished: '2026-10-27T10:00:00Z' }, banner: null,
  addonIntraday: false, addonServes: false, engineVersion: 'v1', license: { state: 'pro' } as unknown as AppStatus['license'], update: {} as AppStatus['update'],
  flow: { enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null },
  arthara: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 },
  extraSource: 'arthara', invezgo: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null },
  orderflow: { running: false, part: null, calls: 0, done: 0, total: 0, lastAttempt: null, version: 0 }, ...over,
});
const settings = { watchlist: ['BBCA', 'TLKM'], appVersion: '1.2.3', sectorMinValue: 5e9, sectorLevel: 'subsector', engineOverrides: { atrPeriod: 10 } } as SettingsView;
const backtestStats: BacktestStats = {
  coverage: { built: 900, total: 900, through: 20261027 },
  rows: [{
    name: 'double_top', status: 'confirmed', bias: 'bearish', signals: 120, winRate: 0.561234, median: 0.0123456, mean: 0.02, excess: null,
    raced: 100, targetRate: 0.4, invalidatedRate: 0.35,
  }],
  sectors: ['Financials'],
};
const strategyResult: StrategyResult = {
  coverage: { built: 900, total: 900, through: 20261027 },
  total: {
    trades: 150, winRate: 0.513333, avgWin: 0.061234, avgLoss: -0.043219, profitFactor: 1.456789, mean: 0.0098765, median: 0.0045678, excess: 0.0012345,
    avgBars: 11.23456, exits: { stop: 0.333333, target: 0.266667, trail: 0, time: 0.4 },
  },
  rows: [{
    name: 'double_top', status: 'confirmed', bias: 'bearish', trades: 120, winRate: 0.561234, avgWin: 0.0612345, avgLoss: -0.04, profitFactor: 1.5,
    mean: 0.0123456, median: 0.01, excess: null, avgBars: 12.34567, exits: { stop: 0.25, target: 0.333333, trail: 0, time: 0.416667 },
  }, {
    name: 'bull_flag', status: 'breakout', bias: 'bullish', trades: 12, winRate: 1, avgWin: 0.05, avgLoss: null, profitFactor: null,
    mean: 0.05, median: 0.05, excess: 0.01, avgBars: 20, exits: { stop: 0, target: 0, trail: 0, time: 1 },
  }],
  leftOut: { open: 4, pending: 1, skipped: 0, noLevel: 0, dropped: 2 },
  sectors: ['Financials'],
};
const saved: Screen = {
  id: 'mine', name: 'Mine', description: 'My rule', filters: [{ metric: 'change1d', op: 'gt', value: 0 }],
  sort: { key: 'change1d', dir: 'desc' }, columns: ['price', 'change1d'],
};

const flowWindows = { recent: [20261110, 20261111, 20261112, 20261113, 20261116], base: [20261020, 20261021], timing: [20261113, 20261116] };
const flowState: StockState = {
  close: 750, r1: -0.068123, r5: -0.06, r20: -0.3724, rsi14: 26.71234, pos52: 0, volRatio: 1.55, volRatioPrev: 1.2,
  vs20: -0.31, vs50: -0.44, vs200: -0.5649, ma20: 1079.25, returns: [0.0733, -0.068123],
};
const flowRow: RotationStockRow = {
  code: 'BRPT', name: 'Barito Pacific', state: flowState, turnover5: 1591e9, nBuy: 61, nSell: 19,
  buyers: [{ broker: 'XL', net: 56.3e9 }], sellers: [{ broker: 'KZ', net: -134e9 }],
};
const flowBase = { state: 'ok' as const, asOf: 20261116, windows: flowWindows };
const flowOverview: BrokerRotationOverview = {
  ...flowBase, skipped: 432,
  stocks: [flowRow, { ...flowRow, code: 'BBCA', name: 'Bank Central Asia' }],
  brokers: [
    { broker: 'YP', name: 'Mirae Asset', gross5: 5032e9, net5: 12.4e9, exits: 31, entries: 55, held: 24, topBuys: [{ code: 'BMRI', net: 51.8e9 }], topSells: [{ code: 'BBCA', net: -82e9 }] },
    { broker: 'KZ', name: 'CLSA', gross5: 2429e9, net5: 567.8e9, exits: 12, entries: 27, held: 5, topBuys: [], topSells: [] },
  ],
};
const flowSide = (broker: string, net: number): StockBrokerFlow => ({ broker, net5: net, net15: 29.5e9, delta: net - 9.83e9, conviction: -0.981234, footprint: -0.084123, daily: [1e9, -2e9] });
const flowStock: RotationStockPayload = {
  ...flowBase,
  stock: { ...flowRow, sell: [flowSide('KZ', -134e9), flowSide('ZP', -121.8e9)], buy: [flowSide('XL', 56.3e9)] },
  moves: { KZ: { buys: [{ code: 'BBRI', net: 301e9 }], sells: [] }, ZP: { buys: [], sells: [] }, XL: { buys: [], sells: [{ code: 'BBRI', net: -205.1e9 }] } },
  names: { KZ: 'CLSA', ZP: 'Maybank', XL: 'Stockbit' },
};
const flowBroker: RotationBrokerPayload = {
  ...flowBase, name: 'Mirae Asset',
  report: {
    broker: 'YP', gross5: 5032e9, net5: 12.4e9,
    exits: [{ code: 'BBCA', net5: -82e9, net15: -1.6e9, delta: -81.5e9, conviction: -0.261234, footprint: -0.0191, daily: [], timing: { label: 'distribution', sellAt: 0, sellNet: -50.5e9, surgeAt: 1, surge: 0.04 } }],
    entries: [{
      code: 'BRPT', net5: 26.6e9, net15: 2.9e9, delta: 25.6e9, conviction: 0.139431, footprint: 0.0167, daily: [], tag: 'adding', status: 'bottom',
      timing: { label: 'early', buyAt: 1, buyNet: 10.8e9, surgeAt: 0, surge: 0.0733 }, cobuyers: 33, cobuyersNet: 293.8e9, volume: 'present', tier: 'B',
      triggers: [{ kind: 'reclaimMa20', price: 1079.25 }, { kind: 'sellerStops', broker: 'KZ' }],
    }, {
      code: 'BMRI', net5: 51.8e9, net15: -85e9, delta: 80.1e9, conviction: 0.24, footprint: 0.019, daily: [], tag: 'new', status: 'extended',
      timing: null, cobuyers: 5, cobuyersNet: 9e9, volume: null, tier: null, triggers: [],
    }],
    held: ['BRPT'], overhang: [{ broker: 'AK', codes: ['BRPT', 'EMAS'] }], topBuys: [{ code: 'BMRI', net: 51.8e9 }], topSells: [{ code: 'BBCA', net: -82e9 }],
  },
  stocks: { BRPT: flowRow, BBCA: { ...flowRow, code: 'BBCA', name: 'Bank Central Asia', state: { ...flowState, r5: 0.05, r20: 0.16 } } },
  names: { XL: 'Stockbit', KZ: 'CLSA' },
};

// --- Journal fixtures: three paper books (active USD first, then active IDR, then archived IDR), one IDR book with trades.
const tradeMeta = (over: Partial<TradeMetadata> = {}): TradeMetadata => ({
  ...DEFAULT_TRADE_METADATA(over.bookId ?? 'book-idr', over.tradeId ?? 't1'), ...over,
});

type TradeOver = Omit<Partial<JournalTradeRow>, 'meta'> & { meta?: Partial<TradeMetadata> };

function tradeRow(over: TradeOver = {}): JournalTradeRow {
  const id = over.id ?? 't1';
  const bookId = over.bookId ?? 'book-idr';
  const { meta: metaOver, ...rest } = over;
  return {
    id, bookId, currency: 'IDR', code: 'BBCA', side: 'long', qty: 100, closedQty: 100,
    avgEntry: 1000, avgExit: 1100, entryTime: 20260901, exitTime: 20260910, holdingDays: 9,
    grossPnl: 10000, fees: 20, netPnl: 9980, returnPct: 10, rMultiple: 2.5, mae: -100, mfe: 200,
    exitReason: 'tp', ...rest,
    meta: { ...tradeMeta({ tradeId: id, bookId }), ...(metaOver ?? {}) },
  };
}

const breakdown = (key: string, label: string, trades: number, netPnl: number, winRate: number | null, expectancy: number | null, avgR: number | null): JournalBreakdownRow =>
  ({ key, label, trades, netPnl, winRate, expectancy, avgR });

const journalKpi: JournalKpi = {
  realizedPnl: 8479.62346, openPnl: 100.8642, netPnl: 8580.48766, equity: 108580.48766,
  grossPnl: 8600.62346, fees: 120.98764, tradeCount: 3, winCount: 2, lossCount: 1,
  winRate: 66.666666, profitFactor: 4.391246, avgWin: 5490.06173, avgLoss: -2500.5,
  expectancy: 2826.54116, avgR: 1.234567, expectancyR: 1.234567, maxDrawdownPct: 2.345678, avgHoldingDays: 7.123456,
};

const idrBook: JournalBookSummary = {
  id: 'book-idr', name: 'IDR Paper', currency: 'IDR', kind: 'paper', status: 'active', archivedAt: null, createdAt: 1,
  tradeCount: 3, openCount: 1, realizedPnl: 8479.62346, openPnl: 100.8642, returnPct: 12.802468,
  feeScheduleLabel: 'IDX online', rulebookVersion: 'idx-2026-12-17', board: 'main', settlementPolicy: 'cash-t2',
  startingBalance: 100000,
};
const usdBook: JournalBookSummary = {
  ...idrBook, id: 'book-usd', name: 'US Paper', currency: 'USD', tradeCount: 0, openCount: 0,
  realizedPnl: 12.34567, openPnl: 0, returnPct: 0.123456, feeScheduleLabel: 'US', settlementPolicy: 'instant',
};
const archivedBook: JournalBookSummary = {
  ...idrBook, id: 'book-old', name: 'Old Paper', status: 'archived', archivedAt: 123, tradeCount: 0, openCount: 0,
  realizedPnl: 0, openPnl: 0, returnPct: 0,
};

const idrTrades: JournalTradeRow[] = [
  tradeRow({
    id: 't3', code: 'TLKM', side: 'long', netPnl: 1000, exitTime: 20260925, exitReason: 'manual',
    meta: { setup: 'breakout', thesis: 'Earnings gap', notes: '', tags: ['momentum', 'earnings'], mistakes: ['early exit'], emotions: ['confident'], reviewStatus: 'unreviewed' },
  }),
  tradeRow({
    id: 't2', code: 'BBRI', side: 'short', qty: 200, avgEntry: 2000, avgExit: 2050, netPnl: -2500.5, exitTime: 20260920, exitReason: 'sl',
    holdingDays: 3, rMultiple: -1.1,
    meta: {
      setup: 'Breakdown', thesis: 'Failed retest', notes: 'Chased the open', tags: ['reversal'], mistakes: ['no stop', 'fomo'], emotions: ['fearful'], reviewStatus: 'unreviewed',
    },
  }),
  tradeRow({
    id: 't1', code: 'BBCA', side: 'long', qty: 100, avgEntry: 1000.12344, avgExit: 1100.98764, fees: 20.00001, netPnl: 9980.12346,
    exitTime: 20260910, exitReason: 'tp', holdingDays: 9, rMultiple: 2.512346,
    meta: {
      setup: 'Breakout', thesis: 'Strong base breakout', notes: 'Waited for volume', tags: ['momentum'], mistakes: ['early exit'], emotions: ['calm'],
      reviewStatus: 'reviewed', reviewedAt: 999,
    },
  }),
];

const openPosition: JournalOpenPosition = {
  tradeId: 'open-1', code: 'BBCA', side: 'long', qty: 100, avgEntry: 9000.12344, mark: 9100.98764,
  unrealizedPnl: 100.8642, unrealizedPct: 1.120713, sl: 8800, tp: null, openedAt: 1700000000000,
};

const idrAnalytics: JournalBookAnalytics = {
  timeframe: 'all', fromDate: null, toDate: 20261027, kpi: journalKpi, trades: idrTrades, openPositions: [openPosition],
  equityCurve: [], calendar: [],
  bySymbol: [breakdown('BBCA', 'BBCA', 25, 111.11111, 55.55556, 3.7, 0.98764)],
  bySide: [breakdown('long', 'Long', 20, 500.25, 50, 25, 0.5)],
  byExitReason: [
    breakdown('tp', 'Take profit', 2, 1000, 100, 500, 1.5),
    breakdown('sl', 'Stop loss', 1, -500, 0, -500, -1),
  ],
  bySetup: [
    breakdown('breakout', 'Breakout', 25, 5000.123456, 60.12346, 200.004938, 1.234567),
    breakdown('breakdown', 'Breakdown', 5, -1250.5, 20, -250.1, -0.512346),
    breakdown('pullback', 'Pullback', 12, 800, 50, 66.666666, 0.5),
    breakdown('gap', 'Gap', 3, 150, 66.666666, 50, 0.25),
    breakdown('range', 'Range', 2, 10, 50, 5, 0.1),
    breakdown('other', 'Other', 1, 1, 100, 1, 0.05),
  ],
  byMistake: [
    breakdown('no stop', 'No stop', 25, -4000.5, 20, -160.02, -1.234567),
    breakdown('fomo', 'FOMO', 8, -1250.25, 25, -156.28, -0.8),
    breakdown('early exit', 'Early exit', 12, 300.75, 60, 25.06, 0.45),
    breakdown('chased entry', 'Chased entry', 4, -100, 25, -25, -0.3),
    breakdown('oversized', 'Oversized', 2, 0, 50, 0, 0),
    breakdown('other', 'Other', 1, 5, 100, 5, 0.1),
  ],
  byEmotion: [breakdown('calm', 'Calm', 5, 120, 60, 24, 0.6)],
  byWeekday: [breakdown('Mon', 'Monday', 30, -50.5, 40, -1.683333, -0.1)],
};

const tradeChecklist: TradeChecklist = {
  tradeId: 't1', bookId: 'book-idr', playbookId: 'pb-1', playbookVersion: 2,
  items: [{ id: 'ci-1', label: 'Trend aligned', checked: true }], updatedAt: 456,
};

const bookDetails: Record<string, JournalBookDetail> = {
  'book-idr': { book: idrBook, analytics: idrAnalytics, asOfDate: 20261027, checklists: { t1: tradeChecklist } },
  'book-usd': {
    book: usdBook,
    analytics: { ...idrAnalytics, kpi: { ...journalKpi, tradeCount: 0, winCount: 0, lossCount: 0 }, trades: [], openPositions: [], bySetup: [], byMistake: [], byExitReason: [], bySymbol: [], bySide: [], byEmotion: [], byWeekday: [] },
    asOfDate: 20261027, checklists: {},
  },
  'book-old': { book: archivedBook, analytics: { ...idrAnalytics, trades: [], openPositions: [], bySetup: [], byMistake: [], byExitReason: [], bySymbol: [], bySide: [], byEmotion: [], byWeekday: [] }, asOfDate: 20261027, checklists: {} },
};
const journalBooks: JournalBookSummary[] = [usdBook, idrBook, archivedBook];

const journalHandler = async (req: { bookId: string; timeframe?: JournalTimeframe }): Promise<JournalBookDetail> => {
  const detail = bookDetails[req.bookId];
  if (!detail) throw new Error('Journal book not found');
  return { ...detail, analytics: { ...detail.analytics, timeframe: req.timeframe ?? 'all' } };
};

type Over = { pro?: boolean; status?: AppStatus; chart?: ChartPayload; render?: McpServiceDeps['render']; flow?: RotationUnavailable };
function setup(over: Over = {}) {
  const handlers = {
    getStatus: vi.fn(async () => over.status ?? status()),
    listTickers: vi.fn(async () => [
      { code: 'COMPOSITE', name: 'IHSG', lastDate: 20261027, market: 'IDX' as const },
      { code: 'BBCA', name: 'Bank Central Asia', lastDate: 20261027, market: 'IDX' as const },
      { code: 'BBRI', name: 'Bank Rakyat Indonesia', lastDate: null, market: 'IDX' as const },
    ]),
    getSettings: vi.fn(async () => settings),
    loadChart: vi.fn(async () => over.chart ?? chart()),
    listScanner: vi.fn(async () => ({ rows: scannerRows, hidden: 0, scan: null })),
    getSavedScreens: vi.fn(async () => [saved]),
    listScreener: vi.fn(async () => ({ latestDate: 20261027, snapshot: { date: 20261026, count: 800, error: null } as { date: number; count: number; error: string | null } | null, rows: screenerRows, flow: { enabled: false, through: null as number | null, missing: 0, arthara: false } as ScreenerPayload['flow'], brokers: null })),
    listSectors: vi.fn(async () => sectorPayload),
    getBacktestStats: vi.fn(async (_f: unknown) => backtestStats),
    setEngineOverrides: vi.fn(async (o: unknown) => ({ ...settings, engineOverrides: o } as SettingsView)),
    getBrokerRotation: vi.fn(async (): Promise<BrokerRotationOverview> => over.flow ?? flowOverview),
    getRotationStock: vi.fn(async (code: string): Promise<RotationStockPayload> => over.flow ?? (code === 'BRPT' ? flowStock : { state: 'unknown' })),
    getRotationBroker: vi.fn(async (broker: string): Promise<RotationBrokerPayload> => over.flow ?? (broker === 'YP' ? flowBroker : { state: 'unknown' })),
    journalGetBooks: vi.fn(async (): Promise<JournalBookSummary[]> => journalBooks),
    journalGetBook: vi.fn(journalHandler),
  };
  const render = vi.fn<(job: RenderJob) => Promise<string>>(over.render ?? (async () => 'PNGDATA'));
  const runStrategy = vi.fn(async (_r: StrategyRequest): Promise<StrategyResult | null> => strategyResult);
  // The tools that change things have tests of their own, over a real database (write-tools.test.ts).
  const service = createMcpService({
    handlers: handlers as unknown as McpServiceDeps['handlers'], isPro: () => over.pro ?? true, render, runStrategy,
    canWrite: () => false, now: Date.now, paperChanged: () => {}, changed: () => {}, warn: () => {},
  });
  return { handlers, render, runStrategy, service };
}
const ranHandler = (h: ReturnType<typeof setup>['handlers']) => Object.values(h).some(f => f.mock.calls.length > 0);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (r: { text: string }): any => JSON.parse(r.text);
const rejection = async (p: Promise<unknown>): Promise<McpError> => {
  try { await p; } catch (e) { return e as McpError; }
  throw new Error('did not reject');
};

// One valid call per tool.
const SAMPLE: Record<ToolName, unknown> = {
  get_status: {}, list_tickers: {}, get_watchlist: {}, list_indicators: {}, get_chart_data: { code: 'BBCA', tf: 'D' },
  get_chart_image: { code: 'BBCA', tf: 'D' }, scan_patterns: { tf: 'D' }, list_screens: {}, run_screen: { screen: 'top-gainers' }, get_sectors: {},
  get_engine_settings: {}, set_engine_settings: { overrides: {} }, get_backtest: {}, run_strategy: {}, get_broker_flow: {},
  get_journal_summary: {}, search_trades: {}, get_trade_context: { tradeId: 't1' }, compare_cohorts: { dimension: 'setup' }, get_review: {},
  list_paper_orders: {}, place_paper_order: { code: 'BBCA', side: 'buy', type: 'market', lots: 1 }, modify_paper_order: { orderId: 'o1', price: 1 },
  cancel_paper_order: { orderId: 'o1' }, update_paper_brackets: { code: 'BBCA', sl: 1 }, close_paper_position: { code: 'BBCA' },
  update_trade_journal: { tradeId: 't1', notes: 'x' }, list_playbooks: {}, update_watchlist: { add: ['BBCA'] },
  save_screen: { name: 's', filters: [{ metric: 'price', op: 'gt', value: 1 }] }, sync_now: {},
  list_price_alerts: {}, create_price_alert: { code: 'BBCA', when: 'above', price: 1 }, delete_price_alert: { alertId: 'a1' },
};

describe('the gates', () => {
  it('refuses every tool that changes the user\'s things while they have that off, before any handler runs', async () => {
    const { service, handlers } = setup();
    for (const name of WRITE_TOOLS) {
      const e = await rejection(service.call(name, SAMPLE[name]));
      expect([name, e.code]).toEqual([name, 'write_off']);
      expect(e.message).toBe(MESSAGES.write_off);
    }
    expect(ranHandler(handlers)).toBe(false);
  });

  it('refuses Pro Research MCP tools (get_backtest, run_strategy) without entitlement while allowing free Open-Core tools', async () => {
    const { service, handlers, runStrategy } = setup({ pro: false });
    for (const name of ['get_backtest', 'run_strategy'] as const) {
      const e = await rejection(service.call(name, SAMPLE[name]));
      expect(e).toBeInstanceOf(McpError);
      expect(e.code).toBe('pro_required');
      expect(e.message).toBe('This needs Chartwizard Pro.');
    }
    expect(runStrategy).not.toHaveBeenCalled();
    // Free Open-Core tools work without Pro Research
    const st = await service.call('get_status', {});
    expect(st.text).toContain('appVersion');
    expect(handlers.getStatus).toHaveBeenCalled();
  });

  it('refuses bad input before touching data', async () => {
    const { service, handlers } = setup();
    const e = await rejection(service.call('get_chart_data', { code: 'BBCA', tf: 'D', bars: 0 }));
    expect(e.code).toBe('invalid_input');
    expect(e.message).toContain('bars');
    expect(ranHandler(handlers)).toBe(false);
  });

  it('checks the input before the licence', async () => {
    const { service } = setup({ pro: false });
    expect((await rejection(service.call('get_chart_data', { code: 'bad', tf: 'D' }))).code).toBe('invalid_input');
  });

  it('says when there is no data yet, for the eight tools that need it', async () => {
    const { service, handlers, runStrategy } = setup({ status: status({ latestDate: null }) });
    for (const name of ['get_chart_data', 'get_chart_image', 'scan_patterns', 'run_screen', 'get_sectors', 'get_backtest', 'run_strategy', 'get_broker_flow'] as const) {
      const e = await rejection(service.call(name, SAMPLE[name]));
      expect(e.code).toBe('no_sync');
      expect(e.message).toBe(MESSAGES.no_sync);
    }
    expect(handlers.loadChart).not.toHaveBeenCalled();
    expect(handlers.listScanner).not.toHaveBeenCalled();
    expect(handlers.listScreener).not.toHaveBeenCalled();
    expect(handlers.listSectors).not.toHaveBeenCalled();
    expect(handlers.getBacktestStats).not.toHaveBeenCalled();
    expect(runStrategy).not.toHaveBeenCalled();
    expect(handlers.getBrokerRotation).not.toHaveBeenCalled();
  });

  it('answers the other tools before any sync', async () => {
    const { service } = setup({ status: status({ latestDate: null }) });
    for (const name of ['get_status', 'list_tickers', 'get_watchlist', 'list_indicators', 'list_screens', 'get_engine_settings', 'set_engine_settings'] as const) {
      await expect(service.call(name, SAMPLE[name])).resolves.toBeDefined();
    }
  });

  it('answers the journal tools before any sync and without Pro', async () => {
    const { service } = setup({ pro: false, status: status({ latestDate: null }) });
    for (const name of ['get_journal_summary', 'search_trades', 'get_trade_context', 'compare_cohorts', 'get_review'] as const) {
      await expect(service.call(name, SAMPLE[name]), name).resolves.toBeDefined();
    }
  });

  it('says when a ticker has no bars', async () => {
    const { service } = setup({ chart: chart({ code: 'XXXX', bars: [], hits: [] }) });
    for (const name of ['get_chart_data', 'get_chart_image'] as const) {
      const e = await rejection(service.call(name, { code: 'XXXX', tf: 'D' }));
      expect(e.code).toBe('no_data');
      expect(e.message).toBe('No data for XXXX. Use list_tickers.');
    }
  });
});

describe('get_status', () => {
  it('answers from the status and settings', async () => {
    const { service } = setup({ status: status({ live: { date: 20261027, asOf: 1, count: 3 } }) });
    expect(json(await service.call('get_status', {}))).toEqual({
      latestDate: '2026-10-27', live: true, lastRun: { status: 'ok', finished: '2026-10-27T10:00:00Z' }, appVersion: '1.2.3',
      scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 },
    });
  });

  it('says no live bars and no sync run', async () => {
    const { service } = setup({ status: status({ latestDate: null, lastRun: null }) });
    expect(json(await service.call('get_status', {}))).toEqual({
      latestDate: null, live: false, lastRun: null, appVersion: '1.2.3', scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 },
    });
  });

  it('carries the rescan and backtest progress', async () => {
    const { service } = setup({ status: status({ scan: { running: true, done: 3, total: 900 }, backtest: { running: true, done: 40, total: 900 } }) });
    expect(json(await service.call('get_status', {}))).toMatchObject({
      scan: { running: true, done: 3, total: 900 }, backtest: { running: true, done: 40, total: 900 },
    });
  });
});

describe('list_tickers', () => {
  it('lists the tickers with ISO dates', async () => {
    const { service } = setup();
    expect(json(await service.call('list_tickers', {}))).toEqual([
      { code: 'COMPOSITE', name: 'IHSG', lastDate: '2026-10-27' },
      { code: 'BBCA', name: 'Bank Central Asia', lastDate: '2026-10-27' },
      { code: 'BBRI', name: 'Bank Rakyat Indonesia', lastDate: null },
    ]);
  });

  it('filters by code or name, ignoring case', async () => {
    const { service } = setup();
    expect(json(await service.call('list_tickers', { query: 'bbca' })).map((t: { code: string }) => t.code)).toEqual(['BBCA']);
    expect(json(await service.call('list_tickers', { query: 'rakyat' })).map((t: { code: string }) => t.code)).toEqual(['BBRI']);
    expect(json(await service.call('list_tickers', { query: 'zzz' }))).toEqual([]);
  });

  it('returns 50 at most', async () => {
    const { service, handlers } = setup();
    handlers.listTickers.mockResolvedValue(Array.from({ length: 80 }, (_, i) => ({ code: `T${String(i).padStart(3, '0')}`, name: 'Many', lastDate: 20261027, market: 'IDX' as const })));
    expect(json(await service.call('list_tickers', {}))).toHaveLength(50);
    expect(json(await service.call('list_tickers', { query: 'many' }))).toHaveLength(50);
  });
});

describe('get_watchlist', () => {
  it('returns the watchlist', async () => {
    const { service } = setup();
    expect(json(await service.call('get_watchlist', {}))).toEqual(['BBCA', 'TLKM']);
  });
});

describe('list_indicators', () => {
  it('lists the catalogue with every id and its params', async () => {
    const { service } = setup();
    const out = json(await service.call('list_indicators', {}));
    expect(out.map((i: { id: string }) => i.id)).toEqual(INDICATORS.map(i => i.id));
    const sma = out.find((i: { id: string }) => i.id === 'sma');
    expect(sma).toMatchObject({ name: 'Moving Average', category: 'Moving averages', placement: 'price' });
    expect(sma.params[0]).toMatchObject({ key: 'length', kind: 'number', default: 20 });
    expect(sma.params[0]).toHaveProperty('min');
    expect(sma.params[0]).toHaveProperty('max');
    expect(sma.params[0]).toHaveProperty('step');
    const choice = INDICATORS.flatMap(i => i.params.map(p => ({ id: i.id, p }))).find(x => x.p.kind === 'choice');
    expect(choice).toBeDefined();
    if (choice && choice.p.kind === 'choice') {
      const p = out.find((i: { id: string }) => i.id === choice.id).params.find((q: { key: string }) => q.key === choice.p.key);
      expect(p).toMatchObject({ kind: 'choice', choices: [...choice.p.options], default: choice.p.default });
    }
  });
});

describe('get_chart_data', () => {
  it('loads the chart as asked and answers with the chart text', async () => {
    const { service, handlers } = setup();
    const r = await service.call('get_chart_data', { code: 'BBCA', tf: 'W', adjusted: true, bars: 30, indicators: [{ id: 'sma', params: { length: 5 } }] });
    expect(handlers.loadChart).toHaveBeenCalledWith({ code: 'BBCA', tf: 'W', adjusted: true });
    const lines = r.text.split('\n');
    expect(JSON.parse(lines[0])).toMatchObject({ code: 'BBCA', from: ymdToIso(bars[270].t), to: ymdToIso(bars[299].t) });
    expect(lines).toContain('indicators');
    expect(lines.filter(l => /^\d{4}-\d\d-\d\d,/.test(l))).toHaveLength(30);
    expect(r.png).toBeUndefined();
  });

  it('refuses an unknown indicator without loading the chart', async () => {
    const { service, handlers } = setup();
    const e = await rejection(service.call('get_chart_data', { code: 'BBCA', tf: 'D', indicators: [{ id: 'nope' }] }));
    expect(e.code).toBe('invalid_input');
    expect(handlers.loadChart).not.toHaveBeenCalled();
  });
});

describe('scan_patterns', () => {
  it('scans through listScanner and orders like the Scanner', async () => {
    const { service, handlers } = setup();
    const out = json(await service.call('scan_patterns', { tf: 'W', minAvgValue: 0 }));
    expect(handlers.listScanner).toHaveBeenCalledWith('W', 'IDX');
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual([...scannerRows].sort(compareScannerRows).map(r => r.code));
    expect(out.rows[0]).toEqual({
      key: hitKey(hitA), code: 'BBBB', name: 'BBBB Tbk', pattern: 'double_top', kind: 'classic', bias: 'bearish', status: 'confirmed', score: 0.8,
      start: '2026-08-01', end: '2026-09-10', avgValue20: 5e8, volRatio20: null,
    });
    expect(out.total).toBe(2);
  });

  it('applies the Scanner liquidity floor of Rp 1 bn unless told otherwise', async () => {
    const { service } = setup();
    const codes = async (args: object) => json(await service.call('scan_patterns', { tf: 'D', ...args })).rows.map((r: { code: string }) => r.code);
    expect(await codes({})).toEqual(['AAAA']);
    expect(await codes({ minAvgValue: 0 })).toEqual(['BBBB', 'AAAA']);
    expect(json(await service.call('scan_patterns', { tf: 'D' })).total).toBe(1);
  });

  it('filters by kind, bias, status, score and liquidity', async () => {
    const { service } = setup();
    const codes = async (args: object) => json(await service.call('scan_patterns', { tf: 'D', minAvgValue: 0, ...args })).rows.map((r: { code: string }) => r.code);
    expect(await codes({ kinds: ['candle'] })).toEqual(['AAAA']);
    expect(await codes({ biases: ['bearish'] })).toEqual(['BBBB']);
    expect(await codes({ statuses: ['forming'] })).toEqual(['AAAA']);
    expect(await codes({ minScore: 0.6 })).toEqual(['BBBB']);
    expect(await codes({ minAvgValue: 1e9 })).toEqual(['AAAA']);
    expect(await codes({ minAvgValue: 5e8 })).toEqual(['BBBB', 'AAAA']);
    expect(await codes({ kinds: ['level'] })).toEqual([]);
  });

  it('scans the market asked for, with that market\'s liquidity floor unless told otherwise', async () => {
    const { service, handlers } = setup();
    const out = json(await service.call('scan_patterns', { tf: 'D', market: 'US' }));
    expect(handlers.listScanner).toHaveBeenCalledWith('D', 'US');
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual(['BBBB', 'AAAA']);      // $10 M, not Rp 1 bn: both rows pass
    await service.call('scan_patterns', { tf: 'W', market: 'CC' });
    expect(handlers.listScanner).toHaveBeenLastCalledWith('W', 'CC');
    const strict = json(await service.call('scan_patterns', { tf: 'D', market: 'US', minAvgValue: 1e9 }));
    expect(strict.rows.map((r: { code: string }) => r.code)).toEqual(['AAAA']);
  });

  it('refuses an unknown market', async () => {
    const { service, handlers } = setup();
    expect((await rejection(service.call('scan_patterns', { tf: 'D', market: 'JP' }))).code).toBe('invalid_input');
    expect(handlers.listScanner).not.toHaveBeenCalled();
  });

  it('cuts to the limit but still counts every match', async () => {
    const { service } = setup();
    const out = json(await service.call('scan_patterns', { tf: 'D', minAvgValue: 0, limit: 1 }));
    expect(out.rows).toHaveLength(1);
    expect(out.total).toBe(2);
  });
});

describe('list_screens', () => {
  it('lists presets, saved screens and the metrics with units', async () => {
    const { service } = setup();
    const out = json(await service.call('list_screens', {}));
    expect(out.screens.map((s: { id: string }) => s.id)).toEqual([...PRESETS.map(p => p.id), 'mine']);
    expect(out.screens.find((s: { id: string }) => s.id === 'golden-cross')).toMatchObject({ preset: true, rules: PRESETS.find(p => p.id === 'golden-cross')!.filters });
    expect(out.screens.at(-1)).toMatchObject({ id: 'mine', name: 'Mine', preset: false, rules: saved.filters, sort: saved.sort, columns: saved.columns });
    expect(out.metrics).toHaveLength(METRIC_KEYS.length);
    expect(out.metrics.find((m: { key: string }) => m.key === 'change1d')).toMatchObject({ label: 'Change 1D', unit: '%' });
    expect(out.metrics.find((m: { key: string }) => m.key === 'avgValue20').unit).toBe('Rp');
  });

  it('lists the market asked for: its presets, its saved screens, its labels and units', async () => {
    const { service, handlers } = setup();
    handlers.getSavedScreens.mockResolvedValue([saved, { ...saved, id: 'mine-us', market: 'US' }, { ...saved, id: 'mine-cc', market: 'CC' }]);
    const idx = json(await service.call('list_screens', {}));
    expect(idx.screens.filter((s: { preset: boolean }) => !s.preset).map((s: { id: string }) => s.id)).toEqual(['mine']);
    const us = json(await service.call('list_screens', { market: 'US' }));
    expect(us.screens.map((s: { id: string }) => s.id)).toEqual([...presetsFor('US').map(p => p.id), 'mine-us']);
    expect(us.metrics.find((m: { key: string }) => m.key === 'avgValue20').unit).toBe('$');
    expect(us.metrics.find((m: { key: string }) => m.key === 'rs3m').label).toBe('vs S&P 500 3M');
    const cc = json(await service.call('list_screens', { market: 'CC' }));
    expect(cc.screens.map((s: { id: string }) => s.id)).toEqual([...presetsFor('CC').map(p => p.id), 'mine-cc']);
    expect(cc.metrics.map((m: { key: string }) => m.key)).not.toContain('marketCap');
  });
});

describe('run_screen', () => {
  it('runs a preset like the Screener', async () => {
    const { service } = setup();
    const preset = PRESETS.find(p => p.id === 'top-gainers')!;
    const out = json(await service.call('run_screen', { screen: 'top-gainers' }));
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual(runScreen(screenerRows, preset).map(r => r.code));
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual(['AAAA']);
    expect(out.columns).toEqual(preset.columns);
    expect(out.rows[0]).toEqual({
      code: 'AAAA', name: 'AAAA Tbk', sector: 'Financials',
      metrics: { price: 110, change1d: 5, change1w: null, volRatio20: null, avgValue20: 2e10, marketCap: null },
    });
    expect(out).toMatchObject({ screen: 'top-gainers', dataDate: '2026-10-27', matched: 1, snapshot: { date: '2026-10-26', count: 800, error: null } });
  });

  it('finds a saved screen through getSavedScreens', async () => {
    const { service, handlers } = setup();
    const out = json(await service.call('run_screen', { screen: 'mine' }));
    expect(handlers.getSavedScreens).toHaveBeenCalled();
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual(['AAAA', 'CCCC']);
    expect(out.columns).toEqual(['price', 'change1d']);
  });

  it('prefers a preset over a saved screen with the same id', async () => {
    const { service, handlers } = setup();
    handlers.getSavedScreens.mockResolvedValue([{ ...saved, id: 'top-gainers' }]);
    expect(json(await service.call('run_screen', { screen: 'top-gainers' })).columns).toEqual(PRESETS.find(p => p.id === 'top-gainers')!.columns);
  });

  it('refuses an unknown screen and points to list_screens', async () => {
    const { service } = setup();
    const e = await rejection(service.call('run_screen', { screen: 'nope' }));
    expect(e.code).toBe('invalid_input');
    expect(e.message).toBe("Unknown screen 'nope' in market IDX. Use list_screens with market IDX.");
  });

  it('runs rules, showing the default columns and every metric the rules mention', async () => {
    const { service } = setup();
    const out = json(await service.call('run_screen', { filters: [{ metric: 'price', op: 'gt', factor: 1, other: 'sma20' }] }));
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual(['AAAA', 'CCCC']);
    expect(out.screen).toBeNull();
    expect(out.columns).toEqual(expect.arrayContaining(['price', 'change1d', 'sma20']));
    expect(new Set(out.columns).size).toBe(out.columns.length);
    expect(Object.keys(out.rows[0].metrics).sort()).toEqual([...out.columns].sort());
  });

  it('uses the columns asked for with rules, and sorts and limits', async () => {
    const { service } = setup();
    const out = json(await service.call('run_screen', {
      filters: [{ metric: 'price', op: 'gt', value: 0 }], columns: ['change1d'], sort: { key: 'change1d', dir: 'asc' }, limit: 2,
    }));
    expect(out.columns).toEqual(['price', 'change1d']);
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual(['BBBB', 'CCCC']);
    expect(out.matched).toBe(3);
  });

  it('shows the columns asked for with a screen, de-duplicated and in picker order', async () => {
    const { service } = setup();
    const out = json(await service.call('run_screen', { screen: 'top-gainers', columns: ['change1d', 'price', 'change1d'] }));
    expect(out.columns).toEqual(['price', 'change1d']);
    expect(Object.keys(out.rows[0].metrics)).toEqual(['price', 'change1d']);
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual(['AAAA']);
  });

  it('sorts by code when nothing says otherwise', async () => {
    const { service } = setup();
    const out = json(await service.call('run_screen', { filters: [{ metric: 'price', op: 'gt', value: 0 }] }));
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual(['AAAA', 'BBBB', 'CCCC']);
  });

  it('keeps only the keys of the rule shape', async () => {
    const { service } = setup();
    const out = json(await service.call('run_screen', { filters: [{ metric: 'price', op: 'gt', value: 100, evil: 'x' }] }));
    expect(out.rows.map((r: { code: string }) => r.code)).toEqual(['AAAA', 'CCCC']);
    expect(JSON.stringify(out)).not.toContain('evil');
  });

  it('screens IDX unless a market is given, and passes the market to the screener', async () => {
    const { service, handlers } = setup();
    await service.call('run_screen', { screen: 'top-gainers' });
    expect(handlers.listScreener).toHaveBeenLastCalledWith('IDX');
    await service.call('run_screen', { screen: 'top-gainers', market: 'US' });
    expect(handlers.listScreener).toHaveBeenLastCalledWith('US');
    // Crypto (like US) has no foreign flow: the payload carries null and run_screen leaves the flow state out.
    handlers.listScreener.mockResolvedValue({ latestDate: 20261027, snapshot: null, rows: screenerRows, flow: null, brokers: null });
    const cc = json(await service.call('run_screen', { filters: [{ metric: 'price', op: 'gt', value: 100 }], market: 'CC' }));
    expect(handlers.listScreener).toHaveBeenLastCalledWith('CC');
    expect(cc).toMatchObject({ snapshot: null, matched: 2 });
    expect(cc).not.toHaveProperty('flow');
  });

  it('resolves a screen id against the market\'s own presets and saved screens', async () => {
    const { service, handlers } = setup();
    handlers.getSavedScreens.mockResolvedValue([saved, { ...saved, id: 'mine-us', market: 'US', columns: ['price'] }]);
    const us = json(await service.call('run_screen', { screen: 'small-cap-momentum', market: 'US' }));
    expect(us.columns).toEqual(presetsFor('US').find(p => p.id === 'small-cap-momentum')!.columns);
    expect(json(await service.call('run_screen', { screen: 'mine-us', market: 'US' })).columns).toEqual(['price']);
    // An IDX-only preset and another market's saved screen are unknown to crypto.
    for (const id of ['low-pe', 'mine-us', 'mine']) {
      expect((await rejection(service.call('run_screen', { screen: id, market: 'CC' }))).message, id).toBe(`Unknown screen '${id}' in market CC. Use list_screens with market CC.`);
    }
    expect((await rejection(service.call('run_screen', { screen: 'mine-us' }))).code).toBe('invalid_input');
  });

  it('shows the market\'s default columns for rules: crypto has no company data', async () => {
    const { service } = setup();
    const cc = json(await service.call('run_screen', { filters: [{ metric: 'price', op: 'gt', value: 0 }], market: 'CC' }));
    expect(cc.columns).toEqual(DEFAULT_COLUMNS_BY_MARKET.CC);
  });

  it('refuses an unknown market in run_screen', async () => {
    const { service, handlers } = setup();
    expect((await rejection(service.call('run_screen', { screen: 'top-gainers', market: 'JP' }))).code).toBe('invalid_input');
    expect(handlers.listScreener).not.toHaveBeenCalled();
  });

  it('reports no snapshot as null', async () => {
    const { service, handlers } = setup();
    handlers.listScreener.mockResolvedValue({ latestDate: 20261027, snapshot: null, rows: screenerRows, flow: { enabled: false, through: null, missing: 0, arthara: false }, brokers: null });
    expect(json(await service.call('run_screen', { screen: 'mine' })).snapshot).toBeNull();
  });

  it('carries the foreign-flow state, which says why flow metrics are blank', async () => {
    const { service, handlers } = setup();
    expect(json(await service.call('run_screen', { screen: 'mine' })).flow).toEqual({ enabled: false, through: null, missing: 0, arthara: false });
    handlers.listScreener.mockResolvedValue({ latestDate: 20261027, snapshot: null, rows: screenerRows, flow: { enabled: true, through: 20261023, missing: 2, arthara: true }, brokers: null });
    expect(json(await service.call('run_screen', { filters: [{ metric: 'foreignNet5d', op: 'gt', value: 0 }] })).flow)
      .toEqual({ enabled: true, through: '2026-10-23', missing: 2, arthara: true });
  });
});

describe('get_sectors', () => {
  it('defaults the threshold and the level to the user\'s', async () => {
    const { service, handlers } = setup();
    await service.call('get_sectors', {});
    expect(handlers.listSectors).toHaveBeenCalledWith(5e9, 'subsector');
  });

  it('uses the threshold asked for', async () => {
    const { service, handlers } = setup();
    await service.call('get_sectors', { minValue: 5e8 });
    expect(handlers.listSectors).toHaveBeenCalledWith(5e8, 'subsector');
  });

  it('passes the level asked for', async () => {
    const { service, handlers } = setup();
    await service.call('get_sectors', { level: 'industry' });
    expect(handlers.listSectors).toHaveBeenCalledWith(5e9, 'industry');
  });

  it('answers with COMPOSITE, the sectors and their quadrants', async () => {
    const { service } = setup();
    expect(json(await service.call('get_sectors', {}))).toEqual({
      dataDate: '2026-10-27', minValue: 1e9, level: 'sector', source: 'idx-ic', snapshot: { date: '2026-10-27', count: 900, error: null },
      composite: sectorPayload.index,
      sectors: [{ sector: 'Financials', members: 2, returns: sectorPayload.sectors[0].returns, quadrant: { D: 'leading', W: null }, tooFew: false }],
    });
  });
});

describe('get_broker_flow', () => {
  const head = {
    available: true, asOf: '2026-11-16',
    sessions: { recent: ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16'], base: 2, timing: ['2026-11-13', '2026-11-16'] },
  };
  const price = { close: 750, r1: -0.0681, r5: -0.06, r20: -0.3724, rsi14: 26.7123, pos52: 0, volRatio: 1.55, vsMa20: -0.31, vsMa50: -0.44, vsMa200: -0.5649 };

  it('with no argument lists the most traded stocks and the most active brokers, up to the limit', async () => {
    const { service, handlers } = setup();
    const r = json(await service.call('get_broker_flow', { limit: 1 }));
    expect(handlers.getBrokerRotation).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ...head, stocksRead: 2, stocksLeftOut: 432 });
    expect(r.note).toMatch(/zero-sum/);
    expect(r.stocks).toEqual([{ code: 'BRPT', name: 'Barito Pacific', ...price, turnover5: 1591e9, buyers: [{ broker: 'XL', net: 56.3e9 }], sellers: [{ broker: 'KZ', net: -134e9 }] }]);
    expect(r.brokers).toEqual([{
      broker: 'YP', name: 'Mirae Asset', gross5: 5032e9, net5: 12.4e9, leaving: 31, entering: 55, heldBack: 24,
      largestSells: [{ code: 'BBCA', net: -82e9 }], largestBuys: [{ code: 'BMRI', net: 51.8e9 }],
    }]);
  });

  it('with a stock names its sellers and buyers and where each moved', async () => {
    const { service, handlers } = setup();
    const r = json(await service.call('get_broker_flow', { stock: 'BRPT' }));
    expect(handlers.getRotationStock).toHaveBeenCalledWith('BRPT');
    expect(r).toMatchObject(head);
    expect(r.stock).toEqual({ code: 'BRPT', name: 'Barito Pacific', ...price, dailyReturns: [0.0733, -0.0681], turnover5: 1591e9, netBuyers: 61, netSellers: 19 });
    expect(r.sellers).toEqual([
      { broker: 'KZ', name: 'CLSA', net5: -134e9, net15: 29.5e9, delta: -143.83e9, conviction: -0.9812, footprint: -0.0841, dailyNet: [1e9, -2e9], elsewhere: [{ code: 'BBRI', net: 301e9 }] },
      { broker: 'ZP', name: 'Maybank', net5: -121.8e9, net15: 29.5e9, delta: -131.63e9, conviction: -0.9812, footprint: -0.0841, dailyNet: [1e9, -2e9], elsewhere: [] },
    ]);
    expect(r.buyers.map((b: { broker: string; elsewhere: unknown }) => [b.broker, b.elsewhere])).toEqual([['XL', [{ code: 'BBRI', net: -205.1e9 }]]]);
  });

  it('with a broker gives its report: the summary, what it leaves and enters, and what to watch for', async () => {
    const { service, handlers } = setup();
    const r = json(await service.call('get_broker_flow', { broker: 'YP' }));
    expect(handlers.getRotationBroker).toHaveBeenCalledWith('YP');
    expect(r).toMatchObject({ ...head, broker: 'YP', name: 'Mirae Asset', gross5: 5032e9, net5: 12.4e9, left: { leaving: 0, entering: 0 }, overhang: [{ broker: 'AK', codes: ['BRPT', 'EMAS'] }] });
    expect(r.summary).toEqual([
      'Leaving: BBCA −82.0 (5-session net, Rp bn; 1 stock sold while the price was strong).',
      'Entering: BRPT +26.6, BMRI +51.8; 1 of 2 are still held back.',
      "Risk: seller overhang from AK (2 targets); 1 of 1 held-back target is below the 200-day average, where a fall is not yet a bargain; 0 of 2 buys came on or after the stock's best day (chasing).",
    ]);
    expect(r.leaving).toEqual([{
      code: 'BBCA', name: 'Bank Central Asia', net5: -82e9, net15: -1.6e9, r5: 0.05, r20: 0.16, conviction: -0.2612, footprint: -0.0191,
      timing: { label: 'distribution', largestSale: '2026-11-13', stockBestDay: '2026-11-16', bestDayReturn: 0.04 },
    }]);
    expect(r.entering[0]).toEqual({
      code: 'BRPT', name: 'Barito Pacific', net5: 26.6e9, net15: 2.9e9, delta: 25.6e9, ...price, conviction: 0.1394, footprint: 0.0167,
      tag: 'adding', status: 'bottom', heldBack: true, tier: 'B', othersBuying: 33, othersNet: 293.8e9, volume: 'present',
      timing: { label: 'early', largestBuy: '2026-11-16', stockBestDay: '2026-11-13', bestDayReturn: 0.0733 },
      buyers: [{ broker: 'XL', net: 56.3e9 }], sellers: [{ broker: 'KZ', net: -134e9 }],
      watchFor: ['a close back above the 20-day average (about 1,079)', 'the largest seller KZ stops (its 5-session net at zero or above)'],
    });
    // BMRI is not among the stocks the payload carries: its row has the broker's figures only.
    expect(r.entering[1]).toMatchObject({ code: 'BMRI', name: 'BMRI', status: 'extended', heldBack: false, tier: null, timing: null, buyers: [], sellers: [], watchFor: [] });
    expect('close' in r.entering[1]).toBe(false);
  });

  it('caps each list at the limit and says how many are left', async () => {
    const { service } = setup();
    const r = json(await service.call('get_broker_flow', { broker: 'YP', limit: 1 }));
    expect(r.entering.map((e: { code: string }) => e.code)).toEqual(['BRPT']);
    expect(r.left).toEqual({ leaving: 0, entering: 1 });
  });

  it('says why there is nothing to show instead of failing', async () => {
    for (const [state, text] of [['noKey', /No Arthara key/], ['off', /switched off/], ['empty', /No broker rows/]] as const) {
      const { service } = setup({ flow: { state } });
      for (const args of [{}, { stock: 'BRPT' }, { broker: 'YP' }]) {
        const r = json(await service.call('get_broker_flow', args));
        expect(r.available).toBe(false);
        expect(r.reason).toMatch(text);
      }
    }
  });

  it('is no_data for a stock or a broker that is not among those read', async () => {
    const { service } = setup();
    const stock = await rejection(service.call('get_broker_flow', { stock: 'ZZZZ' }));
    expect([stock.code, stock.message]).toEqual(['no_data', 'ZZZZ is not among the stocks read: it traded under Rp 2 bn over the 5 sessions, or its broker rows do not cover the whole window.']);
    const broker = await rejection(service.call('get_broker_flow', { broker: 'QQ' }));
    expect([broker.code, broker.message]).toEqual(['no_data', 'QQ has no broker rows in these sessions.']);
  });
});

describe('journal tools', () => {
  const summaryBook = {
    id: 'book-idr', name: 'IDR Paper', currency: 'IDR', status: 'active', tradeCount: 3, openCount: 1,
    realizedPnl: 8479.6235, openPnl: 100.8642, returnPct: 12.8025,
    rulebookVersion: 'idx-2026-12-17', settlementPolicy: 'cash-t2',
  };
  const summaryKpi = {
    realizedPnl: 8479.6235, openPnl: 100.8642, netPnl: 8580.4877, equity: 108580.4877,
    grossPnl: 8600.6235, fees: 120.9876, tradeCount: 3, winCount: 2, lossCount: 1,
    winRate: 66.6667, profitFactor: 4.3912, avgWin: 5490.0617, avgLoss: -2500.5,
    expectancy: 2826.5412, avgR: 1.2346, expectancyR: 1.2346, maxDrawdownPct: 2.3457, avgHoldingDays: 7.1235,
  };

  describe('get_journal_summary', () => {
    it('picks the first active IDR book by default and returns the summary, KPI, positions and top breakdowns', async () => {
      const { service, handlers } = setup();
      const out = json(await service.call('get_journal_summary', {}));
      expect(handlers.journalGetBooks).toHaveBeenCalledTimes(1);
      expect(handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-idr', timeframe: 'all' });
      expect(out).toEqual({
        book: summaryBook,
        timeframe: 'all',
        asOfDate: '2026-10-27',
        kpi: summaryKpi,
        openPositions: [{
          tradeId: 'open-1', code: 'BBCA', side: 'long', qty: 100, avgEntry: 9000.1234, mark: 9100.9876,
          unrealizedPnl: 100.8642, unrealizedPct: 1.1207, sl: 8800, tp: null, openedAt: 1700000000000,
        }],
        top: {
          bySetup: [
            { key: 'breakout', label: 'Breakout', trades: 25, netPnl: 5000.1235, winRate: 60.1235, expectancy: 200.0049, avgR: 1.2346 },
            { key: 'breakdown', label: 'Breakdown', trades: 5, netPnl: -1250.5, winRate: 20, expectancy: -250.1, avgR: -0.5123 },
            { key: 'pullback', label: 'Pullback', trades: 12, netPnl: 800, winRate: 50, expectancy: 66.6667, avgR: 0.5 },
            { key: 'gap', label: 'Gap', trades: 3, netPnl: 150, winRate: 66.6667, expectancy: 50, avgR: 0.25 },
            { key: 'range', label: 'Range', trades: 2, netPnl: 10, winRate: 50, expectancy: 5, avgR: 0.1 },
          ],
          byMistake: [
            { key: 'no stop', label: 'No stop', trades: 25, netPnl: -4000.5, winRate: 20, expectancy: -160.02, avgR: -1.2346 },
            { key: 'fomo', label: 'FOMO', trades: 8, netPnl: -1250.25, winRate: 25, expectancy: -156.28, avgR: -0.8 },
            { key: 'early exit', label: 'Early exit', trades: 12, netPnl: 300.75, winRate: 60, expectancy: 25.06, avgR: 0.45 },
            { key: 'chased entry', label: 'Chased entry', trades: 4, netPnl: -100, winRate: 25, expectancy: -25, avgR: -0.3 },
            { key: 'oversized', label: 'Oversized', trades: 2, netPnl: 0, winRate: 50, expectancy: 0, avgR: 0 },
          ],
          byExitReason: [
            { key: 'tp', label: 'Take profit', trades: 2, netPnl: 1000, winRate: 100, expectancy: 500, avgR: 1.5 },
            { key: 'sl', label: 'Stop loss', trades: 1, netPnl: -500, winRate: 0, expectancy: -500, avgR: -1 },
          ],
        },
        note: 'Personal paper-trading journal, not investment advice. Values are in the book currency (major units).',
      });
    });

    it('falls back from no active IDR book to the first active, then the first archived', async () => {
      const first = setup();
      first.handlers.journalGetBooks.mockResolvedValue([usdBook, archivedBook]);
      const usd = json(await first.service.call('get_journal_summary', {}));
      expect(first.handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-usd', timeframe: 'all' });
      expect(usd.book).toMatchObject({ id: 'book-usd', currency: 'USD' });
      expect(usd.timeframe).toBe('all');

      const second = setup();
      second.handlers.journalGetBooks.mockResolvedValue([archivedBook]);
      const archived = json(await second.service.call('get_journal_summary', {}));
      expect(second.handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-old', timeframe: 'all' });
      expect(archived.book).toMatchObject({ id: 'book-old', status: 'archived' });
    });

    it('is no_data when there are no paper books', async () => {
      const { service, handlers } = setup();
      handlers.journalGetBooks.mockResolvedValue([]);
      const e = await rejection(service.call('get_journal_summary', {}));
      expect(e.code).toBe('no_data');
      expect(e.message).toBe('No paper books are available. Place a paper trade first.');
      expect(handlers.journalGetBook).not.toHaveBeenCalled();
    });

    it('uses the book and timeframe asked for, keeping the book\'s currency', async () => {
      const { service, handlers } = setup();
      const out = json(await service.call('get_journal_summary', { bookId: 'book-usd', timeframe: '90d' }));
      expect(handlers.journalGetBooks).not.toHaveBeenCalled();
      expect(handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-usd', timeframe: '90d' });
      expect(out).toMatchObject({ book: { id: 'book-usd', currency: 'USD' }, timeframe: '90d' });
    });

    it('is invalid_input for an unknown book, wrapping the handler error', async () => {
      const { service, handlers } = setup();
      const e = await rejection(service.call('get_journal_summary', { bookId: 'missing' }));
      expect(e.code).toBe('invalid_input');
      expect(e.message).toBe("Unknown journal book 'missing'.");
      handlers.journalGetBook.mockRejectedValueOnce(new Error('disk unreadable'));
      const wrapped = await rejection(service.call('get_journal_summary', { bookId: 'book-idr' }));
      expect(wrapped.code).toBe('invalid_input');
      expect(wrapped.message).toBe('disk unreadable');
    });
  });

  describe('search_trades', () => {
    const ids = async (args: object) => json(await setup().service.call('search_trades', args)).rows.map((r: { id: string }) => r.id);

    it('returns every trade in the timeframe with compact rows, matched and total', async () => {
      const { service, handlers } = setup();
      const out = json(await service.call('search_trades', {}));
      expect(handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-idr', timeframe: 'all' });
      expect(out).toMatchObject({ bookId: 'book-idr', currency: 'IDR', timeframe: 'all', matched: 3, total: 3 });
      expect(out.rows.map((r: { id: string }) => r.id)).toEqual(['t3', 't2', 't1']);
      expect(out.rows.find((r: { id: string }) => r.id === 't1')).toEqual({
        id: 't1', date: '2026-09-10', code: 'BBCA', side: 'long', qty: 100, avgEntry: 1000.1234, avgExit: 1100.9876,
        netPnl: 9980.1235, fees: 20, rMultiple: 2.5123, holdingDays: 9, exitReason: 'tp', setup: 'Breakout',
        tags: ['momentum'], mistakes: ['early exit'], reviewStatus: 'reviewed',
      });
    });

    it('filters by side, result, review status, exact setup and mistake tag', async () => {
      const cases: [object, string[]][] = [
        [{ side: 'long' }, ['t3', 't1']],
        [{ side: 'short' }, ['t2']],
        [{ result: 'wins' }, ['t3', 't1']],
        [{ result: 'losses' }, ['t2']],
        [{ review: 'reviewed' }, ['t1']],
        [{ review: 'unreviewed' }, ['t3', 't2']],
        [{ setup: 'BREAKOUT' }, ['t3', 't1']],
        [{ setup: 'break' }, []],
        [{ mistake: 'NO STOP' }, ['t2']],
        [{ mistake: 'no' }, []],
        [{ side: 'long', result: 'wins', review: 'unreviewed' }, ['t3']],
      ];
      for (const [args, want] of cases) expect(await ids(args), JSON.stringify(args)).toEqual(want);
    });

    it('matches query text across code, setup, thesis, notes, tags, mistakes and emotions, ignoring case', async () => {
      const cases: [string, string[]][] = [
        ['tlkm', ['t3']],
        ['earnings', ['t3']],
        ['breakout', ['t3', 't1']],
        ['retest', ['t2']],
        ['chased', ['t2']],
        ['reversal', ['t2']],
        ['fomo', ['t2']],
        ['FEARFUL', ['t2']],
        ['nothing-like-this', []],
      ];
      for (const [query, want] of cases) expect(await ids({ query }), query).toEqual(want);
    });

    it('counts every match but cuts rows to the limit', async () => {
      const { service } = setup();
      const out = json(await service.call('search_trades', { limit: 1 }));
      expect(out).toMatchObject({ matched: 3, total: 3 });
      expect(out.rows.map((r: { id: string }) => r.id)).toEqual(['t3']);
    });

    it('uses the book and timeframe asked for and refuses an unknown book', async () => {
      const { service, handlers } = setup();
      const out = json(await service.call('search_trades', { bookId: 'book-usd', timeframe: '30d' }));
      expect(handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-usd', timeframe: '30d' });
      expect(out).toEqual({ bookId: 'book-usd', currency: 'USD', timeframe: '30d', matched: 0, total: 0, rows: [] });
      const e = await rejection(service.call('search_trades', { bookId: 'missing' }));
      expect([e.code, e.message]).toEqual(['invalid_input', "Unknown journal book 'missing'."]);
    });
  });

  describe('get_trade_context', () => {
    it('returns the full trade, its meta, book and checklist for the book asked', async () => {
      const { service, handlers } = setup();
      const out = json(await service.call('get_trade_context', { bookId: 'book-idr', tradeId: 't1' }));
      expect(handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-idr', timeframe: 'all' });
      const t1 = idrTrades.find(t => t.id === 't1')!;
      expect(out).toEqual({
        book: { id: 'book-idr', name: 'IDR Paper', currency: 'IDR', status: 'active' },
        trade: t1,
        meta: t1.meta,
        checklist: tradeChecklist,
        note: 'The user\'s own journal record; not investment advice.',
      });
    });

    it('searches every paper book when bookId is left out, and answers null for a trade without a checklist', async () => {
      const { service, handlers } = setup();
      const out = json(await service.call('get_trade_context', { tradeId: 't2' }));
      expect(handlers.journalGetBook.mock.calls.map(c => c[0])).toEqual([
        { bookId: 'book-usd', timeframe: 'all' }, { bookId: 'book-idr', timeframe: 'all' },
      ]);
      expect(out.book).toEqual({ id: 'book-idr', name: 'IDR Paper', currency: 'IDR', status: 'active' });
      expect(out.trade.id).toBe('t2');
      expect(out.meta).toEqual(out.trade.meta);
      expect(out.checklist).toBeNull();
    });

    it('is no_data when the trade is not in any book or not in the book asked', async () => {
      const any = setup();
      const e = await rejection(any.service.call('get_trade_context', { tradeId: 'nope' }));
      expect(e.code).toBe('no_data');
      expect(e.message).toBe("Trade 'nope' was not found in any paper book.");
      expect(any.handlers.journalGetBook).toHaveBeenCalledTimes(3);

      const one = setup();
      const e2 = await rejection(one.service.call('get_trade_context', { bookId: 'book-idr', tradeId: 'nope' }));
      expect(e2.code).toBe('no_data');
      expect(e2.message).toBe("Trade 'nope' was not found in any paper book.");
      expect(one.handlers.journalGetBook).toHaveBeenCalledTimes(1);
    });

    it('is invalid_input for an explicit unknown book', async () => {
      const { service } = setup();
      const e = await rejection(service.call('get_trade_context', { bookId: 'missing', tradeId: 't1' }));
      expect([e.code, e.message]).toEqual(['invalid_input', "Unknown journal book 'missing'."]);
    });
  });

  describe('compare_cohorts', () => {
    it('maps each dimension to its analytics groups, rounds fractions and marks small samples', async () => {
      const expected: Record<string, { key: string; label: string; trades: number; netPnl: number; winRate: number | null; avgR: number | null; smallSample: boolean }> = {
        setup: { key: 'breakout', label: 'Breakout', trades: 25, netPnl: 5000.1235, winRate: 60.1235, avgR: 1.2346, smallSample: false },
        symbol: { key: 'BBCA', label: 'BBCA', trades: 25, netPnl: 111.1111, winRate: 55.5556, avgR: 0.9876, smallSample: false },
        side: { key: 'long', label: 'Long', trades: 20, netPnl: 500.25, winRate: 50, avgR: 0.5, smallSample: false },
        'exit-reason': { key: 'tp', label: 'Take profit', trades: 2, netPnl: 1000, winRate: 100, avgR: 1.5, smallSample: true },
        mistake: { key: 'no stop', label: 'No stop', trades: 25, netPnl: -4000.5, winRate: 20, avgR: -1.2346, smallSample: false },
        emotion: { key: 'calm', label: 'Calm', trades: 5, netPnl: 120, winRate: 60, avgR: 0.6, smallSample: true },
        weekday: { key: 'Mon', label: 'Monday', trades: 30, netPnl: -50.5, winRate: 40, avgR: -0.1, smallSample: false },
      };
      for (const [dimension, first] of Object.entries(expected)) {
        const { service } = setup();
        const out = json(await service.call('compare_cohorts', { dimension }));
        expect(out, dimension).toMatchObject({
          bookId: 'book-idr', currency: 'IDR', timeframe: 'all', dimension,
          note: 'Groups with fewer than 20 trades are small samples; do not treat them as an edge.',
        });
        expect(out.groups[0], dimension).toEqual(first);
        expect(out.groups[0], dimension).not.toHaveProperty('expectancy');
      }
      const { service } = setup();
      expect(json(await service.call('compare_cohorts', { dimension: 'setup' })).groups).toHaveLength(6);
    });

    it('uses the book and timeframe asked for and refuses an unknown book', async () => {
      const { service, handlers } = setup();
      const out = json(await service.call('compare_cohorts', { bookId: 'book-usd', timeframe: 'ytd', dimension: 'side' }));
      expect(handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-usd', timeframe: 'ytd' });
      expect(out).toEqual({ bookId: 'book-usd', currency: 'USD', timeframe: 'ytd', dimension: 'side', groups: [], note: expect.any(String) });
      const e = await rejection(service.call('compare_cohorts', { bookId: 'missing', dimension: 'setup' }));
      expect([e.code, e.message]).toEqual(['invalid_input', "Unknown journal book 'missing'."]);
    });
  });

  describe('get_review', () => {
    it('defaults to 30d and returns the KPI, top mistake leaks, top setups and the unreviewed queue', async () => {
      const { service, handlers } = setup();
      const out = json(await service.call('get_review', {}));
      expect(handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-idr', timeframe: '30d' });
      expect(out).toMatchObject({
        book: summaryBook, timeframe: '30d', asOfDate: '2026-10-27', kpi: summaryKpi,
        unreviewedCount: 2,
        note: 'Built only from the user\'s own journal records; not investment advice.',
      });
      expect(out.leaks).toEqual([
        { label: 'No stop', trades: 25, netPnl: -4000.5, avgR: -1.2346, impact: 4000.5 },
        { label: 'FOMO', trades: 8, netPnl: -1250.25, avgR: -0.8, impact: 1250.25 },
        { label: 'Early exit', trades: 12, netPnl: 300.75, avgR: 0.45, impact: 0 },
        { label: 'Chased entry', trades: 4, netPnl: -100, avgR: -0.3, impact: 100 },
        { label: 'Oversized', trades: 2, netPnl: 0, avgR: 0, impact: 0 },
      ]);
      expect(out.setups).toHaveLength(5);
      expect(out.setups[0]).toEqual({ key: 'breakout', label: 'Breakout', trades: 25, netPnl: 5000.1235, winRate: 60.1235, expectancy: 200.0049, avgR: 1.2346 });
      expect(out.setups.at(-1).key).toBe('range');
      expect(out.reviewQueue.map((r: { id: string }) => r.id)).toEqual(['t3', 't2']);
      expect(out.reviewQueue[0]).toEqual({
        id: 't3', date: '2026-09-25', code: 'TLKM', side: 'long', qty: 100, avgEntry: 1000, avgExit: 1100, netPnl: 1000, fees: 20,
        rMultiple: 2.5, holdingDays: 9, exitReason: 'manual', setup: 'breakout', tags: ['momentum', 'earnings'], mistakes: ['early exit'], reviewStatus: 'unreviewed',
      });
    });

    it('caps the queue at 10 newest unreviewed trades but counts them all', async () => {
      const { service, handlers } = setup();
      const many = [
        tradeRow({ id: 'r', exitTime: 20261001, meta: { reviewStatus: 'reviewed' } }),
        ...Array.from({ length: 12 }, (_, i) => tradeRow({ id: `u${i}`, exitTime: 20260930 - i, meta: { reviewStatus: 'unreviewed' } })),
      ];
      handlers.journalGetBook.mockResolvedValue({
        ...bookDetails['book-idr'],
        analytics: { ...idrAnalytics, trades: many },
      });
      const out = json(await service.call('get_review', { timeframe: 'all' }));
      expect(out.unreviewedCount).toBe(12);
      expect(out.reviewQueue.map((r: { id: string }) => r.id)).toEqual(['u0', 'u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9']);
    });

    it('uses the book and timeframe asked for and refuses an unknown book', async () => {
      const { service, handlers } = setup();
      const out = json(await service.call('get_review', { bookId: 'book-usd', timeframe: 'all' }));
      expect(handlers.journalGetBook).toHaveBeenCalledWith({ bookId: 'book-usd', timeframe: 'all' });
      expect(out).toMatchObject({ book: { id: 'book-usd', currency: 'USD' }, timeframe: 'all', leaks: [], setups: [], unreviewedCount: 0, reviewQueue: [] });
      const e = await rejection(service.call('get_review', { bookId: 'missing' }));
      expect([e.code, e.message]).toEqual(['invalid_input', "Unknown journal book 'missing'."]);
    });
  });

  it('is read-only: the journal tools only read books and details and never call a handler that changes state', async () => {
    const { service, handlers } = setup();
    for (const name of ['get_journal_summary', 'search_trades', 'get_trade_context', 'compare_cohorts', 'get_review'] as const) {
      await service.call(name, SAMPLE[name]);
    }
    expect(handlers.journalGetBooks).toHaveBeenCalled();
    expect(handlers.journalGetBook).toHaveBeenCalled();
    for (const [name, fn] of Object.entries(handlers)) {
      if (name === 'journalGetBooks' || name === 'journalGetBook') continue;
      expect(fn, name).not.toHaveBeenCalled();
    }
  });
});

describe('get_engine_settings', () => {
  it('answers with the defaults, the overrides and the whole-number rules', async () => {
    const { service } = setup();
    expect(json(await service.call('get_engine_settings', {}))).toEqual({
      engineVersion: 'v1', overrides: { atrPeriod: 10 }, defaults: JSON.parse(JSON.stringify(DEFAULTS)), wholeNumbers: WHOLE_NUMBERS,
    });
  });
});

describe('set_engine_settings', () => {
  it('saves the overrides through the app and says a rebuild started', async () => {
    const { service, handlers } = setup();
    const out = json(await service.call('set_engine_settings', { overrides: { smaFast: 12, double: { priorBars: 8 } } }));
    expect(handlers.setEngineOverrides).toHaveBeenCalledWith({ smaFast: 12, double: { priorBars: 8 } });
    expect(out.overrides).toEqual({ smaFast: 12, double: { priorBars: 8 } });
    expect(out.note).toMatch(/get_status/);
  });

  it('resets to the defaults with an empty object', async () => {
    const { service, handlers } = setup();
    expect(json(await service.call('set_engine_settings', { overrides: {} })).overrides).toEqual({});
    expect(handlers.setEngineOverrides).toHaveBeenCalledWith({});
  });

  it('refuses an unknown setting or a bad value, naming it, without saving', async () => {
    const { service, handlers } = setup();
    const unknown = await rejection(service.call('set_engine_settings', { overrides: { nope: 1 } }));
    expect(unknown.code).toBe('invalid_input');
    expect(unknown.message).toBe('Unknown engine setting: nope');
    const bad = await rejection(service.call('set_engine_settings', { overrides: { atrPeriod: 1.5 } }));
    expect(bad.code).toBe('invalid_input');
    expect(bad.message).toBe('Invalid value for atrPeriod');
    expect(handlers.setEngineOverrides).not.toHaveBeenCalled();
  });
});

describe('get_backtest', () => {
  it('asks with the Backtest tab defaults and answers with coverage, progress and rounded rows', async () => {
    const { service, handlers } = setup();
    const out = json(await service.call('get_backtest', {}));
    expect(handlers.getBacktestStats).toHaveBeenCalledWith({
      kind: 'classic', horizon: 20, period: 'all', bias: 'all', minAvgValue: DEFAULT_MIN_AVG_VALUE.IDX, minScore: 0, sector: null,
    });
    expect(out).toEqual({
      engineVersion: 'v1', complete: true, coverage: { built: 900, total: 900, through: '2026-10-27' },
      scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 },
      rows: [{
        pattern: 'double_top', status: 'confirmed', bias: 'bearish', signals: 120, fewSignals: false, winRate: 0.5612, median: 0.0123, mean: 0.02,
        excess: null, raced: 100, targetRate: 0.4, invalidatedRate: 0.35,
      }],
      sectors: ['Financials'],
    });
  });

  it('passes the filter asked for', async () => {
    const { service, handlers } = setup();
    await service.call('get_backtest', { kind: 'candle', horizon: 5, period: '1y', bias: 'bullish', minAvgValue: 0, minScore: 0.6, sector: 'Financials' });
    expect(handlers.getBacktestStats).toHaveBeenCalledWith({
      kind: 'candle', horizon: 5, period: '1y', bias: 'bullish', minAvgValue: 0, minScore: 0.6, sector: 'Financials',
    });
  });

  it('is not complete while the rescan or the build runs, or before every stock is built', async () => {
    const complete = async (over: Over, stats = backtestStats) => {
      const { service, handlers } = setup(over);
      handlers.getBacktestStats.mockResolvedValue(stats);
      return json(await service.call('get_backtest', {})).complete;
    };
    expect(await complete({ status: status({ scan: { running: true, done: 1, total: 9 } }) })).toBe(false);
    expect(await complete({ status: status({ backtest: { running: true, done: 1, total: 9 } }) })).toBe(false);
    expect(await complete({}, { ...backtestStats, coverage: { built: 10, total: 900, through: null } })).toBe(false);
  });

  it('marks a group with few signals', async () => {
    const { service, handlers } = setup();
    handlers.getBacktestStats.mockResolvedValue({ ...backtestStats, rows: [{ ...backtestStats.rows[0], signals: 12 }] });
    expect(json(await service.call('get_backtest', {})).rows[0].fewSignals).toBe(true);
  });
});

describe('run_strategy', () => {
  it('asks the default request and answers with coverage, progress, the total, rounded rows and what was left out', async () => {
    const { service, runStrategy } = setup();
    const out = json(await service.call('run_strategy', {}));
    expect(runStrategy).toHaveBeenCalledWith(DEFAULT_STRATEGY_REQUEST);
    expect(out).toEqual({
      engineVersion: 'v1', complete: true, coverage: { built: 900, total: 900, through: '2026-10-27' },
      scan: { running: false, done: 0, total: 0 }, backtest: { running: false, done: 0, total: 0 },
      filter: DEFAULT_STRATEGY_REQUEST.filter, exit: DEFAULT_STRATEGY_REQUEST.exit,
      total: {
        trades: 150, winRate: 0.5133, avgWin: 0.0612, avgLoss: -0.0432, profitFactor: 1.4568, mean: 0.0099, median: 0.0046, excess: 0.0012,
        avgBars: 11.2346, exits: { stop: 0.3333, target: 0.2667, trail: 0, time: 0.4 },
      },
      rows: [{
        pattern: 'double_top', status: 'confirmed', bias: 'bearish', trades: 120, fewTrades: false, winRate: 0.5612, avgWin: 0.0612, avgLoss: -0.04,
        profitFactor: 1.5, mean: 0.0123, median: 0.01, excess: null, avgBars: 12.3457, exits: { stop: 0.25, target: 0.3333, trail: 0, time: 0.4167 },
      }, {
        pattern: 'bull_flag', status: 'breakout', bias: 'bullish', trades: 12, fewTrades: true, winRate: 1, avgWin: 0.05, avgLoss: null,
        profitFactor: null, mean: 0.05, median: 0.05, excess: 0.01, avgBars: 20, exits: { stop: 0, target: 0, trail: 0, time: 1 },
      }],
      leftOut: { open: 4, pending: 1, skipped: 0, noLevel: 0, dropped: 2 },
      sectors: ['Financials'],
    });
  });

  it('passes the filter and the exit rules asked for, and answers with them', async () => {
    const { service, runStrategy } = setup();
    const out = json(await service.call('run_strategy', {
      kind: 'candle', period: '1y', bias: 'bullish', minAvgValue: 0, minScore: 0.6, sector: 'Financials',
      stop: { type: 'percent', pct: 0.05 }, target: { type: 'pattern' }, trailPct: 0.08, maxHold: 40, costPct: 0.004,
    }));
    const request = {
      filter: { kind: 'candle', period: '1y', bias: 'bullish', minAvgValue: 0, minScore: 0.6, sector: 'Financials' },
      exit: { stop: { type: 'percent', pct: 0.05 }, target: { type: 'pattern' }, trailPct: 0.08, maxHold: 40, costPct: 0.004 },
    };
    expect(runStrategy).toHaveBeenCalledWith(request);
    expect(out).toMatchObject(request);
  });

  it('forwards optional IDX realism args and passes leftOut shortSkipped/locked through', async () => {
    const { service, runStrategy } = setup();
    runStrategy.mockResolvedValue({
      ...strategyResult,
      leftOut: { open: 1, pending: 0, skipped: 0, noLevel: 0, dropped: 0, shortSkipped: 14, locked: 3 },
    });
    const out = json(await service.call('run_strategy', {
      buyCostPct: 0.0015, sellCostPct: 0.0025, longOnly: true, respectLimits: true,
    }));
    expect(runStrategy).toHaveBeenCalledWith({
      filter: DEFAULT_STRATEGY_REQUEST.filter,
      exit: {
        stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0,
        buyCostPct: 0.0015, sellCostPct: 0.0025, longOnly: true, respectLimits: true,
      },
    });
    expect(out.exit).toMatchObject({ buyCostPct: 0.0015, sellCostPct: 0.0025, longOnly: true, respectLimits: true });
    expect(out.leftOut).toMatchObject({ shortSkipped: 14, locked: 3 });
  });

  it('a misspelt argument shows in the answer: the rules applied are the defaults', async () => {
    const { service } = setup();
    const out = json(await service.call('run_strategy', { trail: 0.08, horizon: 5 }));
    expect(out.exit).toEqual({ stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0 });
    expect(out.filter).not.toHaveProperty('horizon');
  });

  it('a run without a trade has a null total and no rows', async () => {
    const { service, runStrategy } = setup();
    runStrategy.mockResolvedValue({ ...strategyResult, total: null, rows: [], coverage: { built: 0, total: 900, through: null } });
    expect(json(await service.call('run_strategy', {}))).toMatchObject({ complete: false, coverage: { built: 0, total: 900, through: null }, total: null, rows: [] });
  });

  it('is not complete while the rescan or the build runs', async () => {
    for (const over of [{ scan: { running: true, done: 1, total: 9 } }, { backtest: { running: true, done: 1, total: 9 } }]) {
      const { service } = setup({ status: status(over) });
      expect(json(await service.call('run_strategy', {})).complete).toBe(false);
    }
  });

  it('a run that gave no answer is an error to call again, never an empty result', async () => {
    const { service, runStrategy } = setup();
    runStrategy.mockResolvedValue(null);
    const e = await rejection(service.call('run_strategy', {}));
    expect(e.code).toBe('no_data');
    expect(e.message).toBe('The run was interrupted before it finished. Call run_strategy again.');
  });

  it('refuses a rule out of range by its field, before running', async () => {
    const { service, runStrategy } = setup();
    const e = await rejection(service.call('run_strategy', { maxHold: 300 }));
    expect(e.code).toBe('invalid_input');
    expect(e.message).toBe('maxHold must be a whole number from 1 to 250');
    expect(runStrategy).not.toHaveBeenCalled();
  });
});

describe('get_chart_image', () => {
  const keys = () => [hitKey(hitA), hitKey(hitB)];

  it('draws every windowed pattern by default and returns the PNG with a caption', async () => {
    const { service, render, handlers } = setup();
    const r = await service.call('get_chart_image', { code: 'BBCA', tf: 'D', bars: 100, indicators: [{ id: 'sma' }] });
    expect(handlers.loadChart).toHaveBeenCalledWith({ code: 'BBCA', tf: 'D', adjusted: false });
    expect(r.png).toBe('PNGDATA');
    expect(r.text).toContain('BBCA (Bank Central Asia)');
    expect(r.text).toContain('Indicators: MA');
    const job = render.mock.calls[0][0];
    expect(job.window.bars).toHaveLength(100);
    expect(job.hits.map(h => h.key)).toEqual(keys());
    expect(job.indicators.map(i => i.def.id)).toEqual(['sma']);
    expect(job.theme).toBeNull();
  });

  it('draws no patterns for none', async () => {
    const { service, render } = setup();
    const r = await service.call('get_chart_image', { code: 'BBCA', tf: 'D', patterns: 'none' });
    expect(render.mock.calls[0][0].hits).toEqual([]);
    expect(r.text).toContain('Patterns drawn: none');
  });

  it('draws the one pattern named', async () => {
    const { service, render } = setup();
    await service.call('get_chart_image', { code: 'BBCA', tf: 'D', patterns: hitKey(hitB), theme: 'light' });
    const job = render.mock.calls[0][0];
    expect(job.hits.map(h => h.key)).toEqual([hitKey(hitB)]);
    expect(job.theme).toBe('light');
  });

  it('refuses an unknown pattern key without drawing', async () => {
    const { service, render } = setup();
    const e = await rejection(service.call('get_chart_image', { code: 'BBCA', tf: 'D', patterns: 'classic:nope:1:2:1' }));
    expect(e.code).toBe('invalid_input');
    expect(e.message).toBe("Unknown pattern key 'classic:nope:1:2:1'. Use get_chart_data to list the patterns.");
    expect(render).not.toHaveBeenCalled();
  });

  it('asks for more bars when the pattern named lies before the window', async () => {
    const { service, render } = setup();
    // hitA ends at bar 250; the last 20 bars start well after it.
    const e = await rejection(service.call('get_chart_image', { code: 'BBCA', tf: 'D', bars: 20, patterns: hitKey(hitA) }));
    expect(e.code).toBe('invalid_input');
    expect(e.message).toBe(`Pattern '${hitKey(hitA)}' is not within the last 20 bars. Ask for more bars.`);
    expect(render).not.toHaveBeenCalled();
  });

  it('reports a render failure without the cause', async () => {
    const { service } = setup({ render: async () => { throw new Error('GPU exploded at C:\\secret'); } });
    const e = await rejection(service.call('get_chart_image', { code: 'BBCA', tf: 'D' }));
    expect(e.code).toBe('render_failed');
    expect(e.message).toBe(MESSAGES.render_failed);
  });
});
