// The MCP server's tool list and input checks, shared by the app (which answers the calls) and the stdio bridge (which lists
// them without the app running). It runs as plain Node in the bridge, so it imports no `electron` and no main-process module.
import { z } from 'zod';
import { THEMES } from '../renderer/chart/theme';
import { BACKTEST_KINDS, BACKTEST_PERIODS, HORIZONS, type BacktestKind, type BacktestPeriod } from '../shared/backtest';
import { CODE_PATTERN } from '../shared/codes';
import { MARKETS, type Market } from '../shared/markets';
import { SCANNER_BIASES, SCANNER_KINDS, SCANNER_STATUSES } from '../shared/scanner-filter';
import { METRIC_KEYS, parseRule, type ScreenFilter } from '../shared/screener';
import { MAX_COST, MAX_HOLD, PCT_MAX, PCT_MIN } from '../shared/strategy';
import { JOURNAL_TIMEFRAMES, type JournalTimeframe } from '../shared/trading/journal-types';
import { READ_ONLY_HERE, WRITE_DESCRIPTIONS, WRITE_SCHEMAS, type WriteToolName } from './write-tools';

/** The tools, in the order `tools/list` shows them. */
export type ToolName =
  | 'get_status' | 'list_tickers' | 'get_watchlist' | 'list_indicators' | 'get_chart_data'
  | 'get_chart_image' | 'scan_patterns' | 'list_screens' | 'run_screen' | 'get_sectors'
  | 'get_engine_settings' | 'set_engine_settings' | 'get_backtest' | 'run_strategy' | 'get_broker_flow'
  | 'get_journal_summary' | 'search_trades' | 'get_trade_context' | 'compare_cohorts' | 'get_review'
  | WriteToolName;

/** A tool as `tools/list` shows it: its name, what it returns and when to use it, the arguments it takes, and whether it only reads. */
export type ToolDef = { name: ToolName; description: string; input: z.ZodObject; readOnly: boolean };

const MAX_INDICATORS = 8;
const MAX_FILTERS = 30;
const MAX_ROWS = 500;

// Messages here are tails: `parseArgs` puts the field's path in front, so a refusal reads `bars must be 20–500`.
const range = (lo: number, hi: number) => `must be ${lo}–${hi}`;
const int = (lo: number, hi: number, fallback: number) => z.int({ error: range(lo, hi) }).min(lo, range(lo, hi)).max(hi, range(lo, hi)).default(fallback);

const code = z.string({ error: 'must be a ticker code such as BBCA or AAPL.US' }).regex(CODE_PATTERN, 'must be a ticker code such as BBCA or AAPL.US');
const tf = z.enum(['D', 'W'], { error: 'must be D or W' }).describe('D for daily bars, W for weekly bars');
const adjusted = z.boolean({ error: 'must be true or false' }).default(false).describe('Use prices adjusted for splits and dividends');
const indicators = z
  .array(
    z.object({
      id: z.string({ error: 'must be an indicator id' }).min(1, 'must be an indicator id').max(64, 'must be an indicator id'),
      params: z.record(z.string(), z.number({ error: 'must be a number' }), { error: 'must be an object of numbers' }).optional(),
    }, { error: 'must be { id, params? }' }),
    { error: 'must be a list' },
  )
  .max(MAX_INDICATORS, `must have at most ${MAX_INDICATORS} entries`)
  .default([])
  .describe(`Up to ${MAX_INDICATORS} indicators: { id, params? }; ids and params come from list_indicators`);
const limit = int(1, MAX_ROWS, 50).describe(`The most rows to return (default 50, at most ${MAX_ROWS})`);

const chartBase = { code, tf, adjusted, indicators };
const themeIds = THEMES.map(t => t.id);

const market = z.enum(MARKETS as [Market, ...Market[]], { error: `must be one of ${MARKETS.join(', ')}` }).optional()
  .describe('IDX (default), US (the largest US stocks) or CC (the top 20 crypto coins quoted in USD)');

const metricKey = z.enum(METRIC_KEYS, { error: 'must be a metric key (see list_screens)' });
// `z.unknown().refine` rather than a transform or `z.custom`, so the schema still converts to JSON Schema for `tools/list`.
const rule = z.unknown().refine(
  v => parseRule(v) !== null,
  'must be a valid rule: { metric, op, value } or { metric, op, factor, other }, with days only on a cross op',
) as z.ZodType<ScreenFilter>;

// The backtest filter's fields other than the horizon, shared by get_backtest and run_strategy.
const backtestFilter = {
  kind: z.enum(BACKTEST_KINDS as [BacktestKind, ...BacktestKind[]], { error: `must be one of ${BACKTEST_KINDS.join(', ')}` }).default('classic')
    .describe('The pattern kind (default classic)'),
  period: z.enum(BACKTEST_PERIODS as [BacktestPeriod, ...BacktestPeriod[]], { error: `must be one of ${BACKTEST_PERIODS.join(', ')}` }).default('all')
    .describe('How far back the signals go (default all)'),
  bias: z.enum(['all', 'bullish', 'bearish'], { error: 'must be all, bullish or bearish' }).default('all'),
  minAvgValue: z.number({ error: 'must be 0 or more' }).min(0, 'must be 0 or more').optional()
    .describe('The least 20-day average traded value in rupiah. Default Rp 1,000,000,000 (1e9), as the Backtest tab; pass 0 to include illiquid stocks.'),
  minScore: z.number({ error: 'must be 0–1' }).min(0, 'must be 0–1').max(1, 'must be 0–1').default(0),
  sector: z.string({ error: 'must be a sector name' }).min(1, 'must be a sector name').max(200, 'must be a sector name').optional()
    .describe('One sector, named as the answer\'s sectors list names it; left out, all'),
};

const pct = z.number({ error: 'must be 0.001–0.5' }).min(PCT_MIN, 'must be 0.001–0.5').max(PCT_MAX, 'must be 0.001–0.5');
const percentRule = z.object({ type: z.literal('percent'), pct });
/** A stop or a target: null, a percent of the entry, or the one pattern level `level` names. A wrong shape is refused whole; a percent out of range by its `pct`. */
const exitRule = <L extends string>(level: L) => {
  const message = `must be null, {type:"percent",pct} or {type:"${level}"}`;
  return z.union([z.null(), percentRule, z.object({ type: z.literal(level) })], { error: message }).default(null);
};

// Journal tools: read-only and free, over the user's paper books.
const journalBook = z.string({ error: 'must be a book id' }).min(1, 'must be a book id').max(64, 'must be a book id').optional()
  .describe('A paper book id (get_journal_summary\'s book.id); left out, the first active IDR book, else the first active, else the first archived');
const journalTimeframe = (fallback: JournalTimeframe) => z.enum(JOURNAL_TIMEFRAMES, { error: `must be one of ${JOURNAL_TIMEFRAMES.join(', ')}` })
  .default(fallback).describe(`How far back to look (default ${fallback}): all, today, 30d, 90d or ytd`);
const COHORT_DIMENSIONS = ['setup', 'symbol', 'side', 'exit-reason', 'mistake', 'emotion', 'weekday'] as const;

const SCHEMAS = {
  get_status: z.object({}),
  list_tickers: z.object({
    query: z.string({ error: 'must be text' }).max(64, 'must be at most 64 characters').optional().describe('Matched against code and name'),
  }),
  get_watchlist: z.object({}),
  list_indicators: z.object({}),
  get_chart_data: z.object({ ...chartBase, bars: int(1, 1000, 120).describe('How many of the latest bars to return (default 120, 1–1000)') }),
  get_chart_image: z.object({
    ...chartBase,
    bars: int(20, 500, 120).describe('How many of the latest bars to draw (default 120, 20–500)'),
    patterns: z.string({ error: 'must be all, none or a pattern key' }).min(1, 'must be all, none or a pattern key').max(128, 'must be all, none or a pattern key')
      .default('all').describe('Which patterns to draw: all, none, or one pattern key as get_chart_data lists them'),
    theme: z.enum(themeIds as [string, ...string[]], { error: `must be one of ${themeIds.join(', ')}` }).optional()
      .describe('A theme id; left out, the app\'s current theme'),
  }),
  scan_patterns: z.object({
    tf,
    market,
    kinds: z.array(z.enum(SCANNER_KINDS, { error: `must be one of ${SCANNER_KINDS.join(', ')}` }), { error: 'must be a list' }).optional(),
    biases: z.array(z.enum(SCANNER_BIASES, { error: `must be one of ${SCANNER_BIASES.join(', ')}` }), { error: 'must be a list' }).optional(),
    statuses: z.array(z.enum(SCANNER_STATUSES, { error: `must be one of ${SCANNER_STATUSES.join(', ')}` }), { error: 'must be a list' }).optional(),
    minScore: z.number({ error: 'must be 0–1' }).min(0, 'must be 0–1').max(1, 'must be 0–1').optional(),
    minAvgValue: z.number({ error: 'must be 0 or more' }).min(0, 'must be 0 or more').optional()
      .describe('The least 20-day average traded value, in rupiah for IDX and dollars for US and CC. Default Rp 1,000,000,000 (1e9) for IDX and $10,000,000 (1e7) for US and CC, as the Scanner tab; pass 0 to include illiquid stocks.'),
    limit,
  }),
  list_screens: z.object({ market }),
  run_screen: z.object({
    screen: z.string({ error: 'must be a screen id' }).min(1, 'must be a screen id').max(64, 'must be a screen id').optional()
      .describe('A preset or saved-screen id that list_screens lists for the same market'),
    market,
    filters: z.array(rule, { error: 'must be a list of rules' }).max(MAX_FILTERS, `must have at most ${MAX_FILTERS} rules`).optional()
      .describe('Rules as the Screener takes them: { metric, op: gt|gte|lt|lte|crossAbove|crossBelow, value } or { metric, op, factor, other }. '
        + 'Money values (avgValue20, marketCap) are whole rupiah for IDX and whole dollars for US and CC.'),
    sort: z.object({
      key: z.enum([...METRIC_KEYS, 'code'], { error: 'must be code or a metric key (see list_screens)' }),
      dir: z.enum(['asc', 'desc'], { error: 'must be asc or desc' }),
    }, { error: 'must be { key, dir }' }).optional(),
    columns: z.array(metricKey, { error: 'must be a list of metric keys' }).optional(),
    limit,
  }).refine(v => (v.screen === undefined) !== (v.filters === undefined), { error: 'give screen or filters, not both' }),
  get_sectors: z.object({
    minValue: z.literal([5e8, 1e9, 5e9], { error: 'must be 500000000, 1000000000 or 5000000000' }).optional()
      .describe('The least 20-day average traded value for a ticker to count, in rupiah; left out, the app\'s setting'),
    level: z.enum(['sector', 'subsector', 'industry'], { error: 'must be sector, subsector or industry' }).optional()
      .describe('The IDX-IC level to group by: sector (11), subsector or industry; left out, the app\'s setting'),
  }),
  get_engine_settings: z.object({}),
  set_engine_settings: z.object({
    // The settings themselves are checked by the app against the engine defaults, which names the setting it refuses.
    overrides: z.record(z.string(), z.unknown(), { error: 'must be an object of settings, {} for the defaults' })
      .describe('Every override to keep, shaped like the defaults of get_engine_settings but holding only the settings that differ, '
        + 'e.g. { "atrPeriod": 10, "double": { "priorBars": 8 } }. It replaces the saved overrides: a setting left out goes back to its default, and {} resets all.'),
  }),
  get_backtest: z.object({
    kind: backtestFilter.kind,
    horizon: z.literal([...HORIZONS], { error: 'must be 5, 10 or 20' }).default(20).describe('Bars after the entry the return is measured over (default 20)'),
    period: backtestFilter.period, bias: backtestFilter.bias, minAvgValue: backtestFilter.minAvgValue, minScore: backtestFilter.minScore, sector: backtestFilter.sector,
  }),
  run_strategy: z.object({
    ...backtestFilter,
    stop: exitRule('invalidation')
      .describe('Where a trade is cut: null (default) for no stop, {type:"percent",pct} for pct below the entry (a fraction, 0.001–0.5: 0.05 is 5%), '
        + 'or {type:"invalidation"} for a close past the pattern\'s own invalidation level'),
    target: exitRule('pattern')
      .describe('Where a trade is taken: null (default) for no target, {type:"percent",pct} for pct above the entry (a fraction, 0.001–0.5), '
        + 'or {type:"pattern"} for the pattern\'s own target'),
    trailPct: z.number({ error: 'must be 0.001–0.5' }).min(PCT_MIN, 'must be 0.001–0.5').max(PCT_MAX, 'must be 0.001–0.5').nullable().default(null)
      .describe('A trailing stop this far below the highest high since the entry, as a fraction (0.08 is 8%); null (default) for none'),
    maxHold: z.int({ error: 'must be a whole number from 1 to 250' }).min(1, 'must be a whole number from 1 to 250').max(MAX_HOLD, 'must be a whole number from 1 to 250')
      .default(20).describe('The most bars a trade is held, counted from the signal day; it exits at that bar\'s close (default 20, 1–250). '
        + 'A signal counts as a trade only once that bar exists, even if a stop or target was hit earlier; until then it is in leftOut.open.'),
    costPct: z.number({ error: 'must be 0–0.05' }).min(0, 'must be 0–0.05').max(MAX_COST, 'must be 0–0.05').default(0)
      .describe('The round trip\'s cost as a fraction of the entry value, taken off every trade once (default 0; 0.004 is 0.4%)'),
    buyCostPct: z.number({ error: 'must be 0–0.05' }).min(0, 'must be 0–0.05').max(MAX_COST, 'must be 0–0.05').optional()
      .describe('Optional explicit buy-side fee as a fraction (e.g. 0.0015 = 0.15% buy). When buyCostPct or '
        + 'sellCostPct is given, fees are applied per side instead of costPct; omitted sides default to 0.'),
    sellCostPct: z.number({ error: 'must be 0–0.05' }).min(0, 'must be 0–0.05').max(MAX_COST, 'must be 0–0.05').optional()
      .describe('Optional explicit sell-side fee as a fraction (e.g. 0.0025 = 0.25% sell incl. PPh Final). '
        + 'When buyCostPct or sellCostPct is given, fees are applied per side instead of costPct.'),
    longOnly: z.boolean({ error: 'must be true or false' }).optional()
      .describe('Skip bearish (short) signals when true; omitted/false trades them as shorts, as the legacy engine does'),
    respectLimits: z.boolean({ error: 'must be true or false' }).optional()
      .describe('Block entries on zero-volume or ARA/ARB limit-locked bars and defer exits past locks when true; omitted/false ignores limits'),
  }),
  get_broker_flow: z.object({
    stock: code.optional().describe('An IDX stock: who sells and buys it, and where each of those brokers moved'),
    broker: z.string({ error: 'must be a broker code such as YP' }).regex(/^[A-Z0-9]{2,4}$/, 'must be a broker code such as YP').optional()
      .describe('A broker code as IDX writes it (YP, BK, CC): what it is leaving, what it is entering and which of those are still held back'),
    limit,
  }).refine(v => v.stock === undefined || v.broker === undefined, { error: 'give stock or broker, not both' }),
  get_journal_summary: z.object({
    bookId: journalBook,
    timeframe: journalTimeframe('all'),
  }),
  search_trades: z.object({
    bookId: journalBook,
    timeframe: journalTimeframe('all'),
    query: z.string({ error: 'must be text' }).max(80, 'must be at most 80 characters').optional()
      .describe('Case-insensitive text matched in the code, setup, thesis, notes, tags, mistakes and emotions'),
    side: z.enum(['all', 'long', 'short'], { error: 'must be all, long or short' }).default('all'),
    result: z.enum(['all', 'wins', 'losses'], { error: 'must be all, wins or losses' }).default('all')
      .describe('all, wins (net P&L above zero) or losses (net P&L below zero)'),
    review: z.enum(['all', 'reviewed', 'unreviewed'], { error: 'must be all, reviewed or unreviewed' }).default('all'),
    setup: z.string({ error: 'must be a setup name' }).max(80, 'must be at most 80 characters').optional()
      .describe('One setup name, matched exactly ignoring case'),
    mistake: z.string({ error: 'must be a mistake tag' }).max(40, 'must be at most 40 characters').optional()
      .describe('One mistake tag, matched exactly ignoring case'),
    limit: int(1, 200, 50).describe('The most rows to return (default 50, at most 200)'),
  }),
  get_trade_context: z.object({
    bookId: journalBook,
    tradeId: z.string({ error: 'must be a trade id' }).min(1, 'must be a trade id').max(128, 'must be a trade id')
      .describe('A trade id from search_trades or get_review'),
  }),
  compare_cohorts: z.object({
    bookId: journalBook,
    timeframe: journalTimeframe('all'),
    dimension: z.enum(COHORT_DIMENSIONS, { error: `must be one of ${COHORT_DIMENSIONS.join(', ')}` })
      .describe('What to group the closed trades by: setup, symbol, side, exit-reason, mistake, emotion or weekday'),
  }),
  get_review: z.object({
    bookId: journalBook,
    timeframe: journalTimeframe('30d'),
  }),
  ...WRITE_SCHEMAS,
} satisfies Record<ToolName, z.ZodObject>;

/** What each tool takes once `parseArgs` has checked it and applied the defaults. */
export type ToolArgs = { [N in ToolName]: z.output<(typeof SCHEMAS)[N]> };

const DESCRIPTIONS: Record<ToolName, string> = {
  get_status: 'The latest data date, whether live bars are showing, the last sync (status and finish time), the app version, and the progress of the '
    + 'pattern rescan and the backtest build (running, done, total). Use it first to see how fresh Chartwizard\'s data is, and to wait for a rebuild.',
  list_tickers: 'Up to 50 tickers with code, name and last bar date, COMPOSITE included. Pass query to match on code or name; '
    + 'use it to find the code another tool needs.',
  get_watchlist: 'The ticker codes on the user\'s watchlist. Use it to see which stocks the user follows.',
  list_indicators: 'The indicator catalogue: id, name, category, placement and params (min, max, step, default, choices). '
    + 'Use it to learn which indicators get_chart_data and get_chart_image accept.',
  get_chart_data: 'The latest bars of one ticker as CSV (date,open,high,low,close,volume), with the indicators asked for aligned to those bars '
    + 'and the chart patterns found in that window. Use it for exact numbers; use get_chart_image to see the chart.',
  get_chart_image: 'A PNG of the chart as Chartwizard draws it, with the chosen indicators, patterns and theme, plus a short caption. '
    + 'Use it to look at the chart; use get_chart_data for exact numbers.',
  scan_patterns: 'Chart patterns found across a market (IDX by default; US or CC with market) on the latest bars, as rows of code, name, pattern, kind, bias, status, score, '
    + 'dates, 20-day average value and volume ratio. Use it to find tickers with a given setup.',
  list_screens: 'The Screener\'s presets and the user\'s saved screens of one market (IDX by default; US or CC with market): id, name, '
    + 'description, rules; and that market\'s metric keys with their labels and units (money in Rp for IDX, $ for US and CC; CC has no '
    + 'company data). Use it before run_screen, with the same market.',
  run_screen: 'Runs a screen over a market (IDX by default; US or CC with market) and returns the matching rows (code, name, sector and the chosen metrics), the data date and '
    + 'the state of the fundamentals snapshot and, for IDX, of foreign flow (enabled, newest downloaded day, days missing of the last 20), which say '
    + 'why those metrics may be blank. Give screen (an id from list_screens) or filters, not both.',
  get_sectors: 'COMPOSITE returns, and for each sector its returns, member count and relative-rotation quadrant. '
    + 'With an Arthara key the groups are IDX-IC at the level asked for (sector, subsector or industry); `source` says whether they are '
    + 'IDX-IC or the bar provider\'s sectors. Use it to see which sectors lead or lag the market.',
  get_engine_settings: 'The pattern engine\'s thresholds: the defaults, the user\'s saved overrides, and the settings that must be whole numbers '
    + '(by dotted path, with the least value each takes). Use it before set_engine_settings.',
  set_engine_settings: 'CHANGES THE APP: replaces the user\'s saved engine thresholds, exactly as Save in the Settings tab does. Every pattern is then '
    + 'rescanned and the backtest rebuilt from nothing, which takes about 25 minutes and discards the previous backtest; changing back costs the same again. '
    + 'So read get_engine_settings and get_backtest first and keep the numbers to compare against, then set, wait until get_status shows scan and backtest '
    + 'no longer running, and read get_backtest again. Tell the user what you changed, and restore their overrides when an experiment is over.',
  get_backtest: 'How every pattern performed on IDX daily bars under the current engine settings: per pattern, entry status and bias, the number of past '
    + 'signals, win rate, median and mean return, return over the index, and how often the target or the invalidation came first (all fractions: 0.56 is 56%). '
    + 'complete is false while a rescan or the build runs or stocks are still missing; the numbers are then partial. A group with fewSignals has under 30.',
  run_strategy: 'Backtests the stored pattern signals as trades under exit rules, on IDX daily bars: entry at the next day\'s open, exit by a stop, a target, '
    + 'a trailing stop or after maxHold bars, optionally less a round-trip cost. Read-only and takes seconds; call it several times to compare rules. '
    + 'Stops and targets fill at their level or at the open after a gap, a bar touching both counts as the stop, there is no slippage, and bearish trades '
    + 'are shorts that IDX does not offer; every signal is its own trade, so the numbers are not a portfolio return. Baseline: a random IDX stock-day held '
    + '20 bars as a long is up 42.9% of the time with a median of −1.3%, so judge a win rate against that, not against 50%.',
  get_broker_flow: 'Who is buying and selling on IDX, from the broker summary Arthara publishes, over the last 5 sessions against the 15 before. '
    + 'With no argument: the most traded stocks (price move, RSI, 52-week position, volume ratio, largest buyers and sellers) and the most active brokers '
    + '(gross, net, largest buys and sells). With stock: its sellers and buyers with each one\'s net, conviction (net over gross), footprint (share of '
    + 'turnover) and daily net, and where each of them moved in other stocks. With broker: the stocks it sold into strength, the stocks it bought, which of '
    + 'those are still held back (price flat or falling below its averages), who is on the other side, whether it bought before or after the stock\'s best '
    + 'day, and what to watch for. Money is whole rupiah; returns and ratios are fractions. A net is zero-sum: one broker\'s net buying is another\'s net '
    + 'selling, never new money; a broker code pools many clients; this describes what was traded and forecasts nothing.',
  get_journal_summary: 'The user\'s personal paper-trading journal for one book (default: first active IDR book): the book\'s identity and status, trade and open counts, '
    + 'realized and open P&L, return percent, the KPI for the timeframe, open positions, and the top five setup, mistake and exit-reason breakdowns. Read-only and free; '
    + 'values are in the book currency (major units). Not investment advice.',
  search_trades: 'Searches the closed trades of one paper book (default: first active IDR book) within a timeframe, by side, win/loss, review status, '
    + 'exact setup or mistake tag, and free text across code, setup, thesis, notes, tags, mistakes and emotions. Returns compact rows and how many matched. Read-only and free.',
  get_trade_context: 'One closed trade in full from the user\'s paper journal, with its metadata and playbook checklist snapshot. Give bookId to look in one book, '
    + 'or leave it out to search every paper book. Use update_trade_journal to change the metadata.',
  compare_cohorts: 'Compares closed trades of one paper book (default: first active IDR book) by setup, symbol, side, exit-reason, mistake, emotion or weekday: '
    + 'trades, net P&L, win rate and average R per group, with smallSample true under 20 trades. Read-only and free; groups with fewer than 20 trades are not an edge.',
  get_review: 'A review sheet for one paper book (default timeframe 30d): KPI, top mistake leaks (impact is the loss when the group lost money), top setups, '
    + 'and the newest unreviewed trades to review. Built only from the user\'s own journal records; not investment advice. Read-only and free.',
  ...WRITE_DESCRIPTIONS,
};

/** The tools that need the user's leave to change things (Settings → AI agents), off until they give it. */
export const WRITE_TOOLS: ReadonlySet<ToolName> = new Set(
  (Object.keys(WRITE_SCHEMAS) as WriteToolName[]).filter(n => !READ_ONLY_HERE.includes(n)),
);

/** Every tool, in the order `tools/list` shows them. */
export const TOOLS: readonly ToolDef[] = (Object.keys(DESCRIPTIONS) as ToolName[]).map(name => ({
  name, description: DESCRIPTIONS[name], input: SCHEMAS[name],
  readOnly: !WRITE_TOOLS.has(name) && name !== 'set_engine_settings',
}));

const pathText = (path: readonly PropertyKey[]): string => path.map(String).join('.');

/**
 * The arguments of a call to `name`, checked and with the defaults applied, or one line per problem, each beginning with the
 * field it is about (`bars must be 20–500`), for the agent to read and correct.
 */
export function parseArgs<N extends ToolName>(name: N, args: unknown): { ok: true; value: ToolArgs[N] } | { ok: false; message: string } {
  const input = args ?? {};
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, message: 'arguments must be an object' };
  const parsed = SCHEMAS[name].safeParse(input);
  if (parsed.success) return { ok: true, value: parsed.data as ToolArgs[N] };
  const lines = parsed.error.issues.map(i => (i.path.length === 0 ? i.message : `${pathText(i.path)} ${i.message}`));
  return { ok: false, message: [...new Set(lines)].join('\n') };
}
