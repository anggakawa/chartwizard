// The MCP tools, answered from the app's own IPC handlers and the pure shared code (and, for `run_strategy`, from the
// worker on the agents' own lane). Every tool here only reads, except `set_engine_settings`, which saves the engine thresholds as the
// Settings tab does; those that change more, and need the user's leave, are in `write-tools.ts`. No `electron` import: it runs under vitest.
import { DEFAULTS } from '../../engine';
import { parseArgs, WRITE_TOOLS, type ToolArgs, type ToolName } from '../../mcp/tools';
import { MESSAGES, type WireResult } from '../../mcp/wire';
import { INDICATORS } from '../../renderer/chart/indicators';
import { hitKey } from '../../renderer/chart/overlays';
import type { ThemeId } from '../../renderer/chart/theme';
import { ymdToIso } from '../../renderer/format';
import { filterUnit, metricKeysFor, metricMeta } from '../../renderer/screener/metrics-meta';
import { DEFAULT_COLUMNS_BY_MARKET, presetsFor } from '../../renderer/screener/presets';
import { summaryLines, triggerText } from '../../renderer/rotation/view';
import { orderedColumns, runScreen } from '../../renderer/screener/screen';
import { dayOf } from '../../shared/bar-time';
import { FEW_SIGNALS } from '../../shared/backtest';
import { isHeldBack, type BrokerNet, type Move, type RotationUnavailable, type StockBrokerFlow, type StockState } from '../../shared/broker-rotation';
import type { IdxInvoke } from '../../shared/ipc';
import type { Market } from '../../shared/markets';
import { DEFAULT_MIN_AVG_VALUE, DEFAULT_SCANNER_FILTER, filterScanner, SCANNER_BIASES, SCANNER_KINDS, SCANNER_STATUSES } from '../../shared/scanner-filter';
import { isRatioRule, parseRule, screenMarket, type MetricKey, type Screen, type ScreenFilter } from '../../shared/screener';
import { parseStrategyRequest, type StrategyNumbers, type StrategyRequest, type StrategyResult } from '../../shared/strategy';
import type {
  JournalBookDetail, JournalBookSummary, JournalBreakdownRow, JournalKpi, JournalOpenPosition, JournalTimeframe, JournalTradeRow,
} from '../../shared/trading/journal-types';
import type { PatternHit } from '../../shared/types';
import { validateOverrides, WHOLE_NUMBERS } from '../engine-settings';
import { ProRequiredError, requirePro } from '../license/gate';
import { chartDataText, imageCaption, resolveIndicators, sliceChart, type ChartWindow, type ResolvedIndicator } from './chart-data';
import { McpError } from './errors';
import { createWriteTools, type WriteToolDeps } from './write-tools';
import { ADDON_IDS } from '../../shared/addon-sdk';
import { EXTRA_SOURCE_NAMES, type ExtraSource } from '../../shared/invezgo';

/** What the renderer is asked to draw: the window of bars, the indicators and patterns to put on it, and a theme (null: the app's current). */
export type RenderJob = { window: ChartWindow; indicators: ResolvedIndicator[]; hits: { key: string; hit: PatternHit }[]; theme: ThemeId | null };

/**
 * The handlers the tools read from, whether the licence is Pro, the chart renderer (it resolves to a base64 PNG), and the strategy
 * run: on the agents' lane of the worker, where no run is ever cancelled, by the Backtest tab or by another agent call.
 */
export type McpServiceDeps = Omit<WriteToolDeps, 'handlers'> & {
  handlers: WriteToolDeps['handlers'] & Pick<IdxInvoke, 'getStatus' | 'listTickers' | 'getSettings' | 'loadChart' | 'listScanner' | 'getSavedScreens' | 'listScreener' | 'listSectors' | 'getBacktestStats' | 'setEngineOverrides'
    | 'getBrokerRotation' | 'getRotationStock' | 'getRotationBroker' | 'journalGetBooks' | 'journalGetBook'>;
  isPro: () => boolean;
  /** Whether the user lets agents make changes; asked on every call. */
  canWrite: () => boolean;
  /** Optional policy hook (Add-on Registry `canMcpReadSource`): returns false when partner terms restrict MCP AI-agent reads. */
  canReadSource?: (addonId: string) => boolean;
  render: (job: RenderJob) => Promise<string>;
  runStrategy: (request: StrategyRequest) => Promise<StrategyResult | null>;
};

/** Answers the tool calls of an AI agent. */
export type McpService = { call(tool: ToolName, args: unknown): Promise<WireResult> };

const MAX_TICKERS = 50;
// The tools that read market data, which does not exist before the first sync.
const NEEDS_SYNC: ReadonlySet<ToolName> = new Set(['get_chart_data', 'get_chart_image', 'scan_patterns', 'run_screen', 'get_sectors', 'get_backtest', 'run_strategy', 'get_broker_flow']);
// Paid Pro Research MCP tools (everything else is free Open Core).
const PRO_RESEARCH_TOOLS: ReadonlySet<ToolName> = new Set(['get_backtest', 'run_strategy']);

/** Why get_broker_flow has nothing to show, as the agent reads it. */
function flowUnavailable(state: RotationUnavailable['state'], source: ExtraSource): string {
  const name = EXTRA_SOURCE_NAMES[source];
  if (state === 'noKey') return `No ${name} key is saved in Chartwizard, so no broker data is collected. The user adds one in Settings.`;
  if (source === 'invezgo') {
    return state === 'off' ? 'Broker data is switched off in Settings (Invezgo, Collect).'
      : 'No broker rows are stored yet. They arrive with the next Invezgo run.';
  }
  return state === 'off' ? 'Broker data is switched off in Settings (Arthara, Brokers mode).'
    : 'No broker rows are stored yet. They arrive with the next Arthara run in a mode that sweeps the market (Weekly, Liquid daily or Daily).';
}
const FLOW_NOTE = 'Money is whole rupiah; returns, conviction and footprint are fractions. A net is zero-sum: one broker\'s net buying is another\'s net selling, '
  + 'never new money. A broker code pools many clients. This describes what was traded and forecasts nothing.';

const json = (v: unknown): WireResult => ({ text: JSON.stringify(v) });
const iso = (ymd: number | null): string | null => (ymd === null ? null : ymdToIso(ymd));
/** Four decimals, but whole numbers stay exact (a market cap is past what four decimals can hold). */
const round4 = (v: number | null): number | null => (v === null ? null : Math.abs(v) < 1e10 ? Math.round(v * 1e4) / 1e4 : Math.round(v));
/** A strategy's numbers as an agent reads them: four decimals, the trade count as it is. */
const strategyNumbers = (n: StrategyNumbers) => ({
  trades: n.trades, winRate: round4(n.winRate), avgWin: round4(n.avgWin), avgLoss: round4(n.avgLoss), profitFactor: round4(n.profitFactor),
  mean: round4(n.mean), median: round4(n.median), excess: round4(n.excess), avgBars: round4(n.avgBars),
  exits: { stop: round4(n.exits.stop), target: round4(n.exits.target), trail: round4(n.exits.trail), time: round4(n.exits.time) },
});
const snapshotOf = (s: { date: number; count: number; error: string | null } | null) => (s ? { date: ymdToIso(s.date), count: s.count, error: s.error } : null);

// --- Journal tools (read-only, free) ---------------------------------------
const JOURNAL_BOOK_SCAN_LIMIT = 50;
const SUMMARY_NOTE = 'Personal paper-trading journal, not investment advice. Values are in the book currency (major units).';
const TRADE_CONTEXT_NOTE = 'The user\'s own journal record; not investment advice.';
const COHORT_NOTE = 'Groups with fewer than 20 trades are small samples; do not treat them as an edge.';
const REVIEW_NOTE = 'Built only from the user\'s own journal records; not investment advice.';

const bookSummaryView = (b: JournalBookSummary) => ({
  id: b.id, name: b.name, currency: b.currency, status: b.status, tradeCount: b.tradeCount, openCount: b.openCount,
  realizedPnl: round4(b.realizedPnl), openPnl: round4(b.openPnl), returnPct: round4(b.returnPct),
  rulebookVersion: b.rulebookVersion, settlementPolicy: b.settlementPolicy,
});

const kpiView = (k: JournalKpi) => ({
  realizedPnl: round4(k.realizedPnl), openPnl: round4(k.openPnl), netPnl: round4(k.netPnl), equity: round4(k.equity),
  grossPnl: round4(k.grossPnl), fees: round4(k.fees), tradeCount: k.tradeCount, winCount: k.winCount, lossCount: k.lossCount,
  winRate: round4(k.winRate), profitFactor: round4(k.profitFactor), avgWin: round4(k.avgWin), avgLoss: round4(k.avgLoss),
  expectancy: round4(k.expectancy), avgR: round4(k.avgR), expectancyR: round4(k.expectancyR),
  maxDrawdownPct: round4(k.maxDrawdownPct), avgHoldingDays: round4(k.avgHoldingDays),
});

const breakdownView = (r: JournalBreakdownRow) => ({
  key: r.key, label: r.label, trades: r.trades, netPnl: round4(r.netPnl), winRate: round4(r.winRate),
  expectancy: round4(r.expectancy), avgR: round4(r.avgR),
});

const openPositionView = (p: JournalOpenPosition) => ({
  tradeId: p.tradeId, code: p.code, side: p.side, qty: round4(p.qty), avgEntry: round4(p.avgEntry), mark: round4(p.mark),
  unrealizedPnl: round4(p.unrealizedPnl), unrealizedPct: round4(p.unrealizedPct), sl: round4(p.sl), tp: round4(p.tp), openedAt: p.openedAt,
});

/** A closed trade as agents read it in lists and queues: exit date as an ISO day, numbers to four decimals. */
const compactTrade = (t: JournalTradeRow) => ({
  id: t.id,
  date: t.exitTime === null ? null : ymdToIso(dayOf(t.exitTime)),
  code: t.code, side: t.side, qty: round4(t.qty), avgEntry: round4(t.avgEntry), avgExit: round4(t.avgExit),
  netPnl: round4(t.netPnl), fees: round4(t.fees), rMultiple: round4(t.rMultiple), holdingDays: round4(t.holdingDays),
  exitReason: t.exitReason, setup: t.meta.setup, tags: t.meta.tags, mistakes: t.meta.mistakes, reviewStatus: t.meta.reviewStatus,
});

const tradeMatchesQuery = (t: JournalTradeRow, q: string): boolean => {
  const hay = [t.code, t.meta.setup ?? '', t.meta.thesis, t.meta.notes, ...t.meta.tags, ...t.meta.mistakes, ...t.meta.emotions]
    .join('\n').toLowerCase();
  return hay.includes(q);
};

/** The default journal book: the first active IDR book, else the first active, else the first archived. */
function defaultJournalBookId(books: readonly JournalBookSummary[]): string {
  const active = books.filter(b => b.status === 'active');
  const chosen = active.find(b => b.currency === 'IDR') ?? active[0] ?? books.find(b => b.status === 'archived');
  if (chosen === undefined) throw new McpError('no_data', 'No paper books are available. Place a paper trade first.');
  return chosen.id;
}

/** Creates the service over the app's handlers. */
export function createMcpService(d: McpServiceDeps): McpService {
  const h = d.handlers;

  /** The chart window, or `no_data` for a ticker without bars. */
  async function window(a: ToolArgs['get_chart_data'] | ToolArgs['get_chart_image']): Promise<{ w: ChartWindow; inds: ResolvedIndicator[] }> {
    const inds = resolveIndicators(a.indicators);
    const payload = await h.loadChart({ code: a.code, tf: a.tf, adjusted: a.adjusted });
    if (payload.bars.length === 0) throw new McpError('no_data', MESSAGES.no_data.replace('{code}', a.code));
    return { w: sliceChart(payload, a.bars), inds };
  }

  /** The screens the user saved in `market`. */
  const savedIn = async (market: Market): Promise<Screen[]> => (await h.getSavedScreens()).filter(s => screenMarket(s) === market);

  /** The preset or saved screen `id` of `market`; a preset wins over a saved screen with the same id. */
  async function screenFor(id: string, market: Market): Promise<Screen> {
    const screen = presetsFor(market).find(p => p.id === id) ?? (await savedIn(market)).find(s => s.id === id);
    if (!screen) throw new McpError('invalid_input', `Unknown screen '${id}' in market ${market}. Use list_screens with market ${market}.`);
    return screen;
  }

  /** A paper book's detail from the journal handlers, picking the default book when `bookId` is left out. */
  async function loadJournalBook(bookId: string | undefined, timeframe: JournalTimeframe): Promise<JournalBookDetail> {
    const id = bookId ?? defaultJournalBookId(await h.journalGetBooks());
    try {
      return await h.journalGetBook({ bookId: id, timeframe });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/not found/i.test(message)) throw new McpError('invalid_input', `Unknown journal book '${id}'.`);
      throw new McpError('invalid_input', message);
    }
  }

  /** A closed trade's full detail and its book, searching every paper book when `bookId` is left out. */
  async function findJournalTrade(bookId: string | undefined, tradeId: string): Promise<{ detail: JournalBookDetail; trade: JournalTradeRow }> {
    if (bookId !== undefined) {
      const detail = await loadJournalBook(bookId, 'all');
      const trade = detail.analytics.trades.find(t => t.id === tradeId);
      if (!trade) throw new McpError('no_data', `Trade '${tradeId}' was not found in any paper book.`);
      return { detail, trade };
    }
    const books = await h.journalGetBooks();
    for (const book of books.slice(0, JOURNAL_BOOK_SCAN_LIMIT)) {
      let detail: JournalBookDetail;
      try {
        detail = await h.journalGetBook({ bookId: book.id, timeframe: 'all' });
      } catch {
        continue;
      }
      const trade = detail.analytics.trades.find(t => t.id === tradeId);
      if (trade) return { detail, trade };
    }
    throw new McpError('no_data', `Trade '${tradeId}' was not found in any paper book.`);
  }

  const tools: { [N in ToolName]: (a: ToolArgs[N]) => Promise<WireResult> } = {
    ...createWriteTools(d),
    async get_status() {
      const [s, settings] = await Promise.all([h.getStatus(), h.getSettings()]);
      return json({
        latestDate: iso(s.latestDate), live: s.live !== null,
        lastRun: s.lastRun && { status: s.lastRun.status, finished: s.lastRun.finished }, appVersion: settings.appVersion,
        scan: s.scan, backtest: s.backtest,
      });
    },

    async list_tickers({ query }) {
      const q = query?.trim().toLowerCase();
      const all = await h.listTickers();
      const shown = q ? all.filter(t => t.code.toLowerCase().includes(q) || t.name.toLowerCase().includes(q)) : all;
      return json(shown.slice(0, MAX_TICKERS).map(t => ({ code: t.code, name: t.name, lastDate: iso(t.lastDate) })));
    },

    async get_watchlist() {
      return json((await h.getSettings()).watchlist);
    },

    async list_indicators() {
      return json(INDICATORS.map(i => ({
        id: i.id, name: i.name, category: i.category, placement: i.placement, description: i.description,
        params: i.params.map(p => (p.kind === 'number'
          ? { key: p.key, label: p.label, kind: p.kind, min: p.min, max: p.max, step: p.step, default: p.default }
          : { key: p.key, label: p.label, kind: p.kind, choices: [...p.options], default: p.default })),
      })));
    },

    async get_chart_data(a) {
      const { w, inds } = await window(a);
      return { text: chartDataText(w, inds) };
    },

    async get_chart_image(a) {
      const { w, inds } = await window(a);
      let hits = w.hits;
      if (a.patterns === 'none') hits = [];
      else if (a.patterns !== 'all') {
        hits = w.hits.filter(x => x.key === a.patterns);
        if (hits.length === 0) {
          // A key from the full history (scan_patterns, a longer get_chart_data) that ended before the window drawn.
          if (w.payload.hits.some(h => hitKey(h) === a.patterns)) {
            throw new McpError('invalid_input', `Pattern '${a.patterns}' is not within the last ${a.bars} bars. Ask for more bars.`);
          }
          throw new McpError('invalid_input', `Unknown pattern key '${a.patterns}'. Use get_chart_data to list the patterns.`);
        }
      }
      let png: string;
      try {
        png = await d.render({ window: w, indicators: inds, hits, theme: (a.theme as ThemeId | undefined) ?? null });
      } catch {
        throw new McpError('render_failed', MESSAGES.render_failed);
      }
      return { text: imageCaption(w, inds, hits.map(x => x.key)), png };
    },

    async scan_patterns(a) {
      const market = a.market ?? 'IDX';
      const rows = filterScanner((await h.listScanner(a.tf, market)).rows, {
        ...DEFAULT_SCANNER_FILTER,
        kinds: a.kinds ?? [...SCANNER_KINDS], biases: a.biases ?? [...SCANNER_BIASES], statuses: a.statuses ?? [...SCANNER_STATUSES],
        minScore: a.minScore ?? 0, minAvgValue: a.minAvgValue ?? DEFAULT_MIN_AVG_VALUE[market],
      });
      return json({
        tf: a.tf, total: rows.length,
        rows: rows.slice(0, a.limit).map(r => ({
          key: hitKey(r.hit), code: r.code, name: r.name, pattern: r.hit.name, kind: r.hit.kind, bias: r.hit.bias, status: r.hit.status,
          score: r.hit.score, start: iso(r.startDate), end: iso(r.endDate), avgValue20: r.avgValue20, volRatio20: round4(r.volRatio20),
        })),
      });
    },

    async list_screens(a) {
      const market = a.market ?? 'IDX';
      const shown = (s: Screen, preset: boolean) => ({
        id: s.id, name: s.name, description: s.description, preset, rules: s.filters, sort: s.sort, columns: s.columns,
      });
      // Rule values are whole rupiah or dollars, not the Screener's billions or millions, so the unit says Rp or $.
      const meta = metricMeta(market);
      const metrics = metricKeysFor(market).map(key => {
        const unit = filterUnit(key, market);
        return { key, label: meta[key]?.label ?? key, unit: unit === 'Rp bn' ? 'Rp' : unit === '$ M' ? '$' : unit };
      });
      const saved = await savedIn(market);
      return json({ screens: [...presetsFor(market).map(s => shown(s, true)), ...saved.map(s => shown(s, false))], metrics });
    },

    async run_screen(a) {
      const market = a.market ?? 'IDX';
      const screen = a.screen === undefined ? null : await screenFor(a.screen, market);
      const rules = (a.filters ?? []).map(parseRule);
      if (rules.some(r => r === null)) throw new McpError('invalid_input', 'filters must be valid rules');
      const filters = screen?.filters ?? (rules as ScreenFilter[]);
      const sort = a.sort ?? screen?.sort ?? { key: 'code' as const, dir: 'asc' as const };
      const mentioned = filters.flatMap((f): MetricKey[] => (isRatioRule(f) ? [f.metric, f.other] : [f.metric]));
      // Explicit columns win, de-duplicated and in the Screener's order; with rules, the metrics the rules mention come too.
      const columns = screen ? (a.columns ? orderedColumns(a.columns) : screen.columns) : orderedColumns([...(a.columns ?? DEFAULT_COLUMNS_BY_MARKET[market]), ...mentioned]);
      const payload = await h.listScreener(market);
      const matched = runScreen(payload.rows, { filters, sort });
      return json({
        screen: screen?.id ?? null, dataDate: iso(payload.latestDate), snapshot: snapshotOf(payload.snapshot),
        // Why the foreign-flow metrics may be blank: the feature is off, or days are not downloaded; `arthara`: whether exact figures
        // count. IDX only: US and crypto have none.
        ...(payload.flow === null ? {} : {
          flow: { enabled: payload.flow.enabled, through: iso(payload.flow.through), missing: payload.flow.missing, arthara: payload.flow.arthara },
        }),
        matched: matched.length, columns,
        rows: matched.slice(0, a.limit).map(r => ({
          code: r.code, name: r.name, sector: r.sector, metrics: Object.fromEntries(columns.map(c => [c, round4(r.metrics[c] ?? null)])),
        })),
      });
    },

    async get_sectors(a) {
      const s = a.minValue === undefined || a.level === undefined ? await h.getSettings() : null;
      const p = await h.listSectors(a.minValue ?? s!.sectorMinValue, a.level ?? s!.sectorLevel);
      return json({
        dataDate: iso(p.latestDate), minValue: p.minValue, level: p.level, source: p.source, snapshot: snapshotOf(p.snapshot), composite: p.index,
        sectors: p.sectors.map(s => ({ sector: s.sector, members: s.members.length, returns: s.returns, quadrant: s.quadrant, tooFew: s.tooFew })),
      });
    },

    async get_broker_flow(a) {
      const settings = await h.getSettings();
      if (settings.extraSource === 'artharaAddon' && d.canReadSource && !d.canReadSource(ADDON_IDS.artharaLive)) {
        return json({
          available: false,
          reason: 'Broker flow from the Arthara Live Data add-on is restricted from AI-agent (MCP) reads under the active data licence policy.',
        });
      }
      const p = a.stock !== undefined ? await h.getRotationStock(a.stock) : a.broker !== undefined ? await h.getRotationBroker(a.broker) : await h.getBrokerRotation();
      if (p.state === 'unknown') {
        throw new McpError('no_data', a.stock !== undefined
          ? `${a.stock} is not among the stocks read: it traded under Rp 2 bn over the 5 sessions, or its broker rows do not cover the whole window.`
          : `${a.broker} has no broker rows in these sessions.`);
      }
      if (p.state !== 'ok') return json({ available: false, reason: flowUnavailable(p.state, settings.extraSource ?? 'arthara') });
      const w = p.windows;
      const head = {
        available: true, asOf: iso(p.asOf),
        sessions: { recent: w.recent.map(iso), base: w.base.length, timing: w.timing.map(iso) },
        note: FLOW_NOTE,
      };
      const nets = (xs: readonly BrokerNet[]) => xs.map(x => ({ broker: x.broker, net: x.net }));
      const price = (s: StockState) => ({
        close: s.close, r1: round4(s.r1), r5: round4(s.r5), r20: round4(s.r20), rsi14: round4(s.rsi14), pos52: round4(s.pos52),
        volRatio: round4(s.volRatio), vsMa20: round4(s.vs20), vsMa50: round4(s.vs50), vsMa200: round4(s.vs200),
      });
      if ('stock' in p) {
        const s = p.stock;
        const side = (f: StockBrokerFlow, elsewhere: Move[]) => ({
          broker: f.broker, name: p.names[f.broker] ?? f.broker, net5: f.net5, net15: f.net15, delta: f.delta,
          conviction: round4(f.conviction), footprint: round4(f.footprint), dailyNet: f.daily, elsewhere,
        });
        return json({
          ...head,
          stock: { code: s.code, name: s.name, ...price(s.state), dailyReturns: s.state.returns.map(round4), turnover5: s.turnover5, netBuyers: s.nBuy, netSellers: s.nSell },
          // `elsewhere`: a seller's largest buys in other stocks, a buyer's largest sells.
          sellers: s.sell.slice(0, a.limit).map(f => side(f, p.moves[f.broker]?.buys ?? [])),
          buyers: s.buy.slice(0, a.limit).map(f => side(f, p.moves[f.broker]?.sells ?? [])),
        });
      }
      if ('report' in p) {
        const r = p.report;
        const states = new Map(Object.entries(p.stocks).map(([c, s]) => [c, s.state]));
        const day = (at: number) => iso(w.timing[at] ?? null);
        const of = (c: string) => ({ code: c, name: p.stocks[c]?.name ?? c });
        return json({
          ...head,
          broker: r.broker, name: p.name, gross5: r.gross5, net5: r.net5,
          summary: summaryLines(r, states, w),
          largestSells: r.topSells, largestBuys: r.topBuys,
          leaving: r.exits.slice(0, a.limit).map(e => {
            const s = states.get(e.code);
            return {
              ...of(e.code), net5: e.net5, net15: e.net15, r5: round4(s?.r5 ?? null), r20: round4(s?.r20 ?? null),
              conviction: round4(e.conviction), footprint: round4(e.footprint),
              timing: e.timing && { label: e.timing.label, largestSale: day(e.timing.sellAt), stockBestDay: day(e.timing.surgeAt), bestDayReturn: round4(e.timing.surge) },
            };
          }),
          entering: r.entries.slice(0, a.limit).map(e => {
            const s = states.get(e.code);
            return {
              ...of(e.code), net5: e.net5, net15: e.net15, delta: e.delta, ...(s ? price(s) : {}),
              conviction: round4(e.conviction), footprint: round4(e.footprint), tag: e.tag, status: e.status, heldBack: isHeldBack(e.status), tier: e.tier,
              othersBuying: e.cobuyers, othersNet: e.cobuyersNet, volume: e.volume,
              timing: e.timing && { label: e.timing.label, largestBuy: day(e.timing.buyAt), stockBestDay: day(e.timing.surgeAt), bestDayReturn: round4(e.timing.surge) },
              buyers: nets(p.stocks[e.code]?.buyers ?? []), sellers: nets(p.stocks[e.code]?.sellers ?? []),
              watchFor: e.triggers.map(t => triggerText(t, r.broker)),
            };
          }),
          left: { leaving: Math.max(0, r.exits.length - a.limit), entering: Math.max(0, r.entries.length - a.limit) },
          overhang: r.overhang,
        });
      }
      return json({
        ...head, stocksRead: p.stocks.length, stocksLeftOut: p.skipped,
        // Most traded first.
        stocks: p.stocks.slice(0, a.limit).map(s => ({ code: s.code, name: s.name, ...price(s.state), turnover5: s.turnover5, buyers: nets(s.buyers), sellers: nets(s.sellers) })),
        // Largest gross first.
        brokers: p.brokers.slice(0, a.limit).map(b => ({
          broker: b.broker, name: b.name, gross5: b.gross5, net5: b.net5, leaving: b.exits, entering: b.entries, heldBack: b.held,
          largestSells: b.topSells, largestBuys: b.topBuys,
        })),
      });
    },

    async get_journal_summary(a) {
      const d = await loadJournalBook(a.bookId, a.timeframe);
      const an = d.analytics;
      return json({
        book: bookSummaryView(d.book),
        timeframe: an.timeframe,
        asOfDate: iso(d.asOfDate),
        kpi: kpiView(an.kpi),
        openPositions: an.openPositions.map(openPositionView),
        top: {
          bySetup: an.bySetup.slice(0, 5).map(breakdownView),
          byMistake: an.byMistake.slice(0, 5).map(breakdownView),
          byExitReason: an.byExitReason.slice(0, 5).map(breakdownView),
        },
        note: SUMMARY_NOTE,
      });
    },

    async search_trades(a) {
      const d = await loadJournalBook(a.bookId, a.timeframe);
      const q = a.query?.trim().toLowerCase() ?? '';
      const setup = a.setup?.trim().toLowerCase();
      const mistake = a.mistake?.trim().toLowerCase();
      const rows = d.analytics.trades.filter(t => {
        if (a.side !== 'all' && t.side !== a.side) return false;
        if (a.result === 'wins' && !(t.netPnl > 0)) return false;
        if (a.result === 'losses' && !(t.netPnl < 0)) return false;
        if (a.review === 'reviewed' && t.meta.reviewStatus !== 'reviewed') return false;
        if (a.review === 'unreviewed' && t.meta.reviewStatus === 'reviewed') return false;
        if (setup !== undefined && (t.meta.setup === null || t.meta.setup.toLowerCase() !== setup)) return false;
        if (mistake !== undefined && !t.meta.mistakes.some(m => m.toLowerCase() === mistake)) return false;
        if (q !== '' && !tradeMatchesQuery(t, q)) return false;
        return true;
      });
      return json({
        bookId: d.book.id, currency: d.book.currency, timeframe: d.analytics.timeframe,
        matched: rows.length, total: d.analytics.trades.length,
        rows: rows.slice(0, a.limit).map(compactTrade),
      });
    },

    async get_trade_context(a) {
      const { detail, trade } = await findJournalTrade(a.bookId, a.tradeId);
      const b = detail.book;
      return json({
        book: { id: b.id, name: b.name, currency: b.currency, status: b.status },
        trade,
        meta: trade.meta,
        checklist: detail.checklists?.[trade.id] ?? detail.checklists?.[a.tradeId] ?? null,
        note: TRADE_CONTEXT_NOTE,
      });
    },

    async compare_cohorts(a) {
      const d = await loadJournalBook(a.bookId, a.timeframe);
      const an = d.analytics;
      const groups = {
        setup: an.bySetup, symbol: an.bySymbol, side: an.bySide, 'exit-reason': an.byExitReason,
        mistake: an.byMistake, emotion: an.byEmotion, weekday: an.byWeekday,
      }[a.dimension];
      return json({
        bookId: d.book.id, currency: d.book.currency, timeframe: an.timeframe, dimension: a.dimension,
        groups: groups.map(r => ({
          key: r.key, label: r.label, trades: r.trades, netPnl: round4(r.netPnl), winRate: round4(r.winRate), avgR: round4(r.avgR),
          smallSample: r.trades < 20,
        })),
        note: COHORT_NOTE,
      });
    },

    async get_review(a) {
      const d = await loadJournalBook(a.bookId, a.timeframe);
      const an = d.analytics;
      const unreviewed = an.trades.filter(t => t.meta.reviewStatus !== 'reviewed');
      return json({
        book: bookSummaryView(d.book),
        timeframe: an.timeframe,
        asOfDate: iso(d.asOfDate),
        kpi: kpiView(an.kpi),
        leaks: an.byMistake.slice(0, 5).map(r => ({
          label: r.label, trades: r.trades, netPnl: round4(r.netPnl), avgR: round4(r.avgR),
          impact: round4(r.netPnl < 0 ? Math.max(0, -r.netPnl) : 0),
        })),
        setups: an.bySetup.slice(0, 5).map(breakdownView),
        unreviewedCount: unreviewed.length,
        reviewQueue: unreviewed.slice(0, 10).map(compactTrade),
        note: REVIEW_NOTE,
      });
    },

    async get_engine_settings() {
      const [s, settings] = await Promise.all([h.getStatus(), h.getSettings()]);
      return json({ engineVersion: s.engineVersion, overrides: settings.engineOverrides, defaults: DEFAULTS, wholeNumbers: WHOLE_NUMBERS });
    },

    async set_engine_settings(a) {
      let overrides: ReturnType<typeof validateOverrides>;
      try {
        overrides = validateOverrides(a.overrides);
      } catch (e) {
        // The message names the setting refused; it never carries a value.
        throw new McpError('invalid_input', e instanceof Error ? e.message : 'Invalid engine settings');
      }
      const view = await h.setEngineOverrides(overrides);
      return json({
        overrides: view.engineOverrides,
        note: 'Saved. Every pattern is being rescanned and the backtest rebuilt (about 25 minutes). '
          + 'Wait until get_status shows scan and backtest no longer running before reading get_backtest.',
      });
    },

    async get_backtest(a) {
      const [stats, s] = await Promise.all([
        h.getBacktestStats({
          kind: a.kind, horizon: a.horizon, period: a.period, bias: a.bias,
          minAvgValue: a.minAvgValue ?? DEFAULT_MIN_AVG_VALUE.IDX, minScore: a.minScore, sector: a.sector ?? null,
        }),
        h.getStatus(),
      ]);
      const c = stats.coverage;
      return json({
        engineVersion: s.engineVersion,
        complete: !s.scan.running && !s.backtest.running && c.total > 0 && c.built >= c.total,
        coverage: { built: c.built, total: c.total, through: iso(c.through) }, scan: s.scan, backtest: s.backtest,
        rows: stats.rows.map(r => ({
          pattern: r.name, status: r.status, bias: r.bias, signals: r.signals, fewSignals: r.signals < FEW_SIGNALS,
          winRate: round4(r.winRate), median: round4(r.median), mean: round4(r.mean), excess: round4(r.excess),
          raced: r.raced, targetRate: round4(r.targetRate), invalidatedRate: round4(r.invalidatedRate),
        })),
        sectors: stats.sectors,
      });
    },

    async run_strategy(a) {
      const request = parseStrategyRequest({
        filter: { kind: a.kind, period: a.period, bias: a.bias, minAvgValue: a.minAvgValue ?? DEFAULT_MIN_AVG_VALUE.IDX, minScore: a.minScore, sector: a.sector ?? null },
        exit: {
          stop: a.stop, target: a.target, trailPct: a.trailPct, maxHold: a.maxHold, costPct: a.costPct,
          ...(a.buyCostPct !== undefined ? { buyCostPct: a.buyCostPct } : {}),
          ...(a.sellCostPct !== undefined ? { sellCostPct: a.sellCostPct } : {}),
          ...(a.longOnly !== undefined ? { longOnly: a.longOnly } : {}),
          ...(a.respectLimits !== undefined ? { respectLimits: a.respectLimits } : {}),
        },
      });
      // The schema has already checked every field; this is the request's own validator as a second lock.
      if (request === null) throw new McpError('invalid_input', 'Invalid strategy request');
      const [result, s] = await Promise.all([d.runStrategy(request), h.getStatus()]);
      // An agent's runs are never superseded in the worker, so a null is not expected; it is still never read as an empty result.
      if (result === null) throw new McpError('no_data', 'The run was interrupted before it finished. Call run_strategy again.');
      const c = result.coverage;
      return json({
        engineVersion: s.engineVersion,
        complete: !s.scan.running && !s.backtest.running && c.total > 0 && c.built >= c.total,
        coverage: { built: c.built, total: c.total, through: iso(c.through) }, scan: s.scan, backtest: s.backtest,
        // The request as it ran, defaults filled: an argument misspelt (and so ignored) shows here, and parallel calls can be told apart.
        filter: request.filter, exit: request.exit,
        total: result.total && strategyNumbers(result.total),
        rows: result.rows.map(r => {
          const { trades, ...numbers } = strategyNumbers(r);
          return { pattern: r.name, status: r.status, bias: r.bias, trades, fewTrades: r.trades < FEW_SIGNALS, ...numbers };
        }),
        leftOut: result.leftOut,
        sectors: result.sectors,
      });
    },
  };

  return {
    async call(tool, args) {
      if (WRITE_TOOLS.has(tool) && !d.canWrite()) throw new McpError('write_off', MESSAGES.write_off);
      const parsed = parseArgs(tool, args);
      if (!parsed.ok) throw new McpError('invalid_input', parsed.message);
      if (PRO_RESEARCH_TOOLS.has(tool)) {
        try {
          requirePro(d.isPro());
        } catch (e) {
          if (e instanceof ProRequiredError) throw new McpError('pro_required', MESSAGES.pro_required);
          throw e;
        }
      }
      if (NEEDS_SYNC.has(tool) && (await h.getStatus()).latestDate === null) throw new McpError('no_sync', MESSAGES.no_sync);
      return (tools[tool] as (a: unknown) => Promise<WireResult>)(parsed.value);
    },
  };
}
