// The built-in screens of each market, grouped the way the sidebar lists them. Every screen uses only data the market has:
// technicals from the local daily history, and for stocks market cap, EPS and dividend yield from EODHD's screener snapshot.
// Crypto pairs have no company data, so crypto has only the Popular and Technical screens.
import type { AddonScreenerPresetContribution } from '../../shared/addon-sdk';
import type { Market } from '../../shared/markets';
import { parseRule, type MetricKey, type RuleOp, type Screen, type ScreenFilter } from '../../shared/screener';

export type PresetCategory = { id: string; title: string; subtitle: string; icon: 'flame' | 'trend' | 'tag' | 'coins' | 'building'; screens: Screen[] };

const BN = 1e9;
const T = 1e12;
/** Dollar millions and billions. */
const USD_M = 1e6;
const USD_B = 1e9;
const gte = (metric: MetricKey, value: number): ScreenFilter => ({ metric, op: 'gte', value });
const lte = (metric: MetricKey, value: number): ScreenFilter => ({ metric, op: 'lte', value });
const gt = (metric: MetricKey, value: number): ScreenFilter => ({ metric, op: 'gt', value });
/** `metric op factor × other`, within `days` bars for a crossover. */
const ratio = (metric: MetricKey, op: RuleOp, factor: number, other: MetricKey, days?: number): ScreenFilter =>
  ({ metric, op, factor, other, ...(days === undefined ? {} : { days }) });
/** Liquid enough to trade: Rp `bn` billion a day on average. */
const liquid = (bn: number) => gte('avgValue20', bn * BN);

/** What a new IDX screen shows before any column is added. */
export const DEFAULT_COLUMNS: MetricKey[] = ['price', 'change1d', 'change1m', 'rs6m', 'avgValue20', 'marketCap', 'pe', 'dividendYield'];

/** What a new screen shows in each market: crypto without the company data it does not have. */
export const DEFAULT_COLUMNS_BY_MARKET: Readonly<Record<Market, MetricKey[]>> = {
  IDX: DEFAULT_COLUMNS, US: DEFAULT_COLUMNS, CC: ['price', 'change1d', 'change1m', 'rs6m', 'avgValue20'],
};

/** The IDX screens. */
export const PRESET_CATEGORIES: PresetCategory[] = [
  {
    id: 'popular', title: 'Popular', subtitle: 'What the market is trading today', icon: 'flame',
    screens: [
      { id: 'most-active', name: 'Most Active', description: 'The most traded stocks by average daily value over 20 days.',
        filters: [liquid(10)], sort: { key: 'avgValue20', dir: 'desc' },
        columns: ['price', 'change1d', 'volume', 'avgValue20', 'volRatio20', 'marketCap'] },
      { id: 'top-gainers', name: 'Top Gainers', description: 'Liquid stocks up 3% or more on the latest day.',
        filters: [gte('change1d', 3), liquid(1)], sort: { key: 'change1d', dir: 'desc' },
        columns: ['price', 'change1d', 'change1w', 'volRatio20', 'avgValue20', 'marketCap'] },
      { id: 'top-losers', name: 'Top Losers', description: 'Liquid stocks down 3% or more on the latest day.',
        filters: [lte('change1d', -3), liquid(1)], sort: { key: 'change1d', dir: 'asc' },
        columns: ['price', 'change1d', 'change1w', 'volRatio20', 'avgValue20', 'marketCap'] },
      { id: 'unusual-volume', name: 'Unusual Volume', description: 'Latest volume at least 2.5× its 20-day average: something is happening.',
        filters: [gte('volRatio20', 2.5), liquid(1)], sort: { key: 'volRatio20', dir: 'desc' },
        columns: ['price', 'change1d', 'volume', 'volMa20', 'volRatio20', 'avgValue20'] },
    ],
  },
  {
    id: 'technical', title: 'Technical', subtitle: 'Follow price and volume', icon: 'trend',
    screens: [
      { id: 'price-momentum', name: 'Price Momentum',
        description: 'Beat the IHSG over 6 months and 1 year but lagged it over the last month: a leader on a pullback.',
        filters: [gte('rs6m', 0), gte('rs1y', 0), lte('rs1m', 0), liquid(2)], sort: { key: 'rs6m', dir: 'desc' },
        columns: ['price', 'change1m', 'rs1m', 'rs6m', 'rs1y', 'avgValue20'] },
      { id: 'strong-uptrend', name: 'Strong Uptrend', description: 'Above its 20, 50 and 200-day averages, strongest 3-month gain first.',
        filters: [gte('vsMa20', 0), gte('vsMa50', 0), gte('vsMa200', 0), liquid(2)], sort: { key: 'change3m', dir: 'desc' },
        columns: ['price', 'change3m', 'vsMa20', 'vsMa50', 'vsMa200', 'rsi14', 'avgValue20'] },
      { id: 'near-high', name: 'Near 52-Week High', description: 'Within 3% of the 52-week high, where breakouts start.',
        filters: [gte('fromHigh52w', -3), liquid(2)], sort: { key: 'fromHigh52w', dir: 'desc' },
        columns: ['price', 'fromHigh52w', 'change1m', 'change6m', 'volRatio20', 'avgValue20'] },
      { id: 'oversold-uptrend', name: 'Oversold in an Uptrend', description: 'RSI 35 or lower while still above the 200-day average.',
        filters: [lte('rsi14', 35), gte('vsMa200', 0), liquid(1)], sort: { key: 'rsi14', dir: 'asc' },
        columns: ['price', 'rsi14', 'change1w', 'vsMa50', 'vsMa200', 'avgValue20'] },
      { id: 'volume-breakout', name: 'Volume Breakout', description: 'Up 2% or more on twice the usual volume, above the 20-day average.',
        filters: [gte('volRatio20', 2), gte('change1d', 2), gte('vsMa20', 0), liquid(1)], sort: { key: 'volRatio20', dir: 'desc' },
        columns: ['price', 'change1d', 'volRatio20', 'vsMa20', 'fromHigh52w', 'avgValue20'] },
      { id: 'above-sma20-50', name: 'Above SMA 20 & 50', description: 'Closing above both its 20-day and 50-day simple moving averages.',
        filters: [ratio('price', 'gt', 1, 'sma20'), ratio('price', 'gt', 1, 'sma50'), liquid(1)], sort: { key: 'change1m', dir: 'desc' },
        columns: ['price', 'change1m', 'sma20', 'sma50', 'vsMa20', 'avgValue20'] },
      { id: 'golden-cross', name: 'Golden Cross', description: 'SMA 50 crossed above SMA 200 in the last 5 days and is still above it.',
        filters: [ratio('sma50', 'crossAbove', 1, 'sma200', 5), liquid(1)], sort: { key: 'change1m', dir: 'desc' },
        columns: ['price', 'sma50', 'sma200', 'change1m', 'change3m', 'avgValue20'] },
      { id: 'volume-surge', name: 'Volume Surge', description: 'Up on the day on at least twice its 20-day average volume.',
        filters: [ratio('volume', 'gte', 2, 'volMa20'), gt('change1d', 0), liquid(1)], sort: { key: 'volRatio20', dir: 'desc' },
        columns: ['price', 'change1d', 'volume', 'volMa20', 'volRatio20', 'avgValue20'] },
    ],
  },
  {
    id: 'valuation', title: 'Valuation', subtitle: 'Cheap on earnings', icon: 'tag',
    screens: [
      { id: 'low-pe', name: 'Low P/E', description: 'Profitable, liquid stocks priced at 10× earnings or less.',
        filters: [lte('pe', 10), liquid(2)], sort: { key: 'pe', dir: 'asc' },
        columns: ['price', 'pe', 'earningsYield', 'marketCap', 'change6m', 'avgValue20'] },
      { id: 'cheap-blue-chips', name: 'Cheap Blue Chips', description: 'Market cap of Rp50 T or more at 15× earnings or less.',
        filters: [gte('marketCap', 50 * T), lte('pe', 15)], sort: { key: 'pe', dir: 'asc' },
        columns: ['price', 'marketCap', 'pe', 'dividendYield', 'change1y', 'avgValue20'] },
      { id: 'value-momentum', name: 'Value Momentum', description: 'P/E of 12 or less that is also beating the IHSG over 3 months.',
        filters: [lte('pe', 12), gte('rs3m', 0), liquid(2)], sort: { key: 'rs3m', dir: 'desc' },
        columns: ['price', 'pe', 'rs3m', 'change3m', 'vsMa200', 'avgValue20'] },
    ],
  },
  {
    id: 'dividend', title: 'Dividend', subtitle: 'Stocks that pay you to hold them', icon: 'coins',
    screens: [
      { id: 'high-yield', name: 'High Dividend Yield', description: 'A dividend yield of 5% or more, liquid enough to trade.',
        filters: [gte('dividendYield', 5), liquid(1)], sort: { key: 'dividendYield', dir: 'desc' },
        columns: ['price', 'dividendYield', 'pe', 'marketCap', 'change1y', 'avgValue20'] },
      { id: 'dividend-blue-chips', name: 'Dividend Blue Chips', description: 'Rp20 T or more in market cap with a yield of at least 3%.',
        filters: [gte('marketCap', 20 * T), gte('dividendYield', 3)], sort: { key: 'dividendYield', dir: 'desc' },
        columns: ['price', 'dividendYield', 'marketCap', 'pe', 'change1y', 'avgValue20'] },
      { id: 'dividend-uptrend', name: 'Dividend in an Uptrend', description: 'A 4% yield or more on a stock above its 200-day average.',
        filters: [gte('dividendYield', 4), gte('vsMa200', 0), liquid(1)], sort: { key: 'dividendYield', dir: 'desc' },
        columns: ['price', 'dividendYield', 'vsMa200', 'change6m', 'pe', 'avgValue20'] },
    ],
  },
  {
    id: 'size', title: 'Size', subtitle: 'Big caps and small-cap movers', icon: 'building',
    screens: [
      { id: 'big-caps', name: 'Big Caps', description: 'The largest companies on the exchange, Rp100 T and up.',
        filters: [gte('marketCap', 100 * T)], sort: { key: 'marketCap', dir: 'desc' },
        columns: ['price', 'marketCap', 'change1d', 'change1y', 'pe', 'dividendYield'] },
      { id: 'small-cap-momentum', name: 'Small-Cap Momentum', description: 'Rp500 bn to Rp5 T in market cap, up 20% or more in 3 months.',
        filters: [gte('marketCap', 500 * BN), lte('marketCap', 5 * T), gte('change3m', 20), liquid(1)], sort: { key: 'change3m', dir: 'desc' },
        columns: ['price', 'marketCap', 'change3m', 'rs3m', 'volRatio20', 'avgValue20'] },
    ],
  },
];

/**
 * The Popular and Technical screens of a dollar market, which hold one liquidity floor `liq` throughout. `noun` names what
 * the market lists, `bench` its benchmark as a sentence names it ("the S&P 500", "BTC"), and `cap` is the market cap
 * column where the market has one.
 */
function dollarCore(liq: ScreenFilter, noun: 'stocks' | 'coins', bench: string, cap: MetricKey[]): PresetCategory[] {
  return [
    {
      id: 'popular', title: 'Popular', subtitle: 'What the market is trading today', icon: 'flame',
      screens: [
        { id: 'most-active', name: 'Most Active', description: `The most traded ${noun} by average daily value over 20 days.`,
          filters: [liq], sort: { key: 'avgValue20', dir: 'desc' },
          columns: ['price', 'change1d', 'volume', 'avgValue20', 'volRatio20', ...cap] },
        { id: 'top-gainers', name: 'Top Gainers', description: `Liquid ${noun} up 3% or more on the latest day.`,
          filters: [gte('change1d', 3), liq], sort: { key: 'change1d', dir: 'desc' },
          columns: ['price', 'change1d', 'change1w', 'volRatio20', 'avgValue20', ...cap] },
        { id: 'top-losers', name: 'Top Losers', description: `Liquid ${noun} down 3% or more on the latest day.`,
          filters: [lte('change1d', -3), liq], sort: { key: 'change1d', dir: 'asc' },
          columns: ['price', 'change1d', 'change1w', 'volRatio20', 'avgValue20', ...cap] },
        { id: 'unusual-volume', name: 'Unusual Volume', description: 'Latest volume at least 2.5× its 20-day average: something is happening.',
          filters: [gte('volRatio20', 2.5), liq], sort: { key: 'volRatio20', dir: 'desc' },
          columns: ['price', 'change1d', 'volume', 'volMa20', 'volRatio20', 'avgValue20'] },
      ],
    },
    {
      id: 'technical', title: 'Technical', subtitle: 'Follow price and volume', icon: 'trend',
      screens: [
        { id: 'price-momentum', name: 'Price Momentum',
          description: `Beat ${bench} over 6 months and 1 year but lagged it over the last month: a leader on a pullback.`,
          filters: [gte('rs6m', 0), gte('rs1y', 0), lte('rs1m', 0), liq], sort: { key: 'rs6m', dir: 'desc' },
          columns: ['price', 'change1m', 'rs1m', 'rs6m', 'rs1y', 'avgValue20'] },
        { id: 'strong-uptrend', name: 'Strong Uptrend', description: 'Above its 20, 50 and 200-day averages, strongest 3-month gain first.',
          filters: [gte('vsMa20', 0), gte('vsMa50', 0), gte('vsMa200', 0), liq], sort: { key: 'change3m', dir: 'desc' },
          columns: ['price', 'change3m', 'vsMa20', 'vsMa50', 'vsMa200', 'rsi14', 'avgValue20'] },
        { id: 'near-high', name: 'Near 52-Week High', description: 'Within 3% of the 52-week high, where breakouts start.',
          filters: [gte('fromHigh52w', -3), liq], sort: { key: 'fromHigh52w', dir: 'desc' },
          columns: ['price', 'fromHigh52w', 'change1m', 'change6m', 'volRatio20', 'avgValue20'] },
        { id: 'oversold-uptrend', name: 'Oversold in an Uptrend', description: 'RSI 35 or lower while still above the 200-day average.',
          filters: [lte('rsi14', 35), gte('vsMa200', 0), liq], sort: { key: 'rsi14', dir: 'asc' },
          columns: ['price', 'rsi14', 'change1w', 'vsMa50', 'vsMa200', 'avgValue20'] },
        { id: 'volume-breakout', name: 'Volume Breakout', description: 'Up 2% or more on twice the usual volume, above the 20-day average.',
          filters: [gte('volRatio20', 2), gte('change1d', 2), gte('vsMa20', 0), liq], sort: { key: 'volRatio20', dir: 'desc' },
          columns: ['price', 'change1d', 'volRatio20', 'vsMa20', 'fromHigh52w', 'avgValue20'] },
        { id: 'above-sma20-50', name: 'Above SMA 20 & 50', description: 'Closing above both its 20-day and 50-day simple moving averages.',
          filters: [ratio('price', 'gt', 1, 'sma20'), ratio('price', 'gt', 1, 'sma50'), liq], sort: { key: 'change1m', dir: 'desc' },
          columns: ['price', 'change1m', 'sma20', 'sma50', 'vsMa20', 'avgValue20'] },
        { id: 'golden-cross', name: 'Golden Cross', description: 'SMA 50 crossed above SMA 200 in the last 5 days and is still above it.',
          filters: [ratio('sma50', 'crossAbove', 1, 'sma200', 5), liq], sort: { key: 'change1m', dir: 'desc' },
          columns: ['price', 'sma50', 'sma200', 'change1m', 'change3m', 'avgValue20'] },
        { id: 'volume-surge', name: 'Volume Surge', description: 'Up on the day on at least twice its 20-day average volume.',
          filters: [ratio('volume', 'gte', 2, 'volMa20'), gt('change1d', 0), liq], sort: { key: 'volRatio20', dir: 'desc' },
          columns: ['price', 'change1d', 'volume', 'volMa20', 'volRatio20', 'avgValue20'] },
      ],
    },
  ];
}

/** Liquid enough to trade on the US list: $20 M a day on average. */
const usLiquid = gte('avgValue20', 20 * USD_M);

/** The US screens: the IDX categories, in dollars (blue chips from $50 B, big caps from $200 B, small caps $2 B to $10 B). */
const US_CATEGORIES: PresetCategory[] = [
  ...dollarCore(usLiquid, 'stocks', 'the S&P 500', ['marketCap']),
  {
    id: 'valuation', title: 'Valuation', subtitle: 'Cheap on earnings', icon: 'tag',
    screens: [
      { id: 'low-pe', name: 'Low P/E', description: 'Profitable, liquid stocks priced at 10× earnings or less.',
        filters: [lte('pe', 10), usLiquid], sort: { key: 'pe', dir: 'asc' },
        columns: ['price', 'pe', 'earningsYield', 'marketCap', 'change6m', 'avgValue20'] },
      { id: 'cheap-blue-chips', name: 'Cheap Blue Chips', description: 'Market cap of $50 B or more at 15× earnings or less.',
        filters: [gte('marketCap', 50 * USD_B), lte('pe', 15)], sort: { key: 'pe', dir: 'asc' },
        columns: ['price', 'marketCap', 'pe', 'dividendYield', 'change1y', 'avgValue20'] },
      { id: 'value-momentum', name: 'Value Momentum', description: 'P/E of 12 or less that is also beating the S&P 500 over 3 months.',
        filters: [lte('pe', 12), gte('rs3m', 0), usLiquid], sort: { key: 'rs3m', dir: 'desc' },
        columns: ['price', 'pe', 'rs3m', 'change3m', 'vsMa200', 'avgValue20'] },
    ],
  },
  {
    id: 'dividend', title: 'Dividend', subtitle: 'Stocks that pay you to hold them', icon: 'coins',
    screens: [
      { id: 'high-yield', name: 'High Dividend Yield', description: 'A dividend yield of 5% or more, liquid enough to trade.',
        filters: [gte('dividendYield', 5), usLiquid], sort: { key: 'dividendYield', dir: 'desc' },
        columns: ['price', 'dividendYield', 'pe', 'marketCap', 'change1y', 'avgValue20'] },
      { id: 'dividend-blue-chips', name: 'Dividend Blue Chips', description: '$50 B or more in market cap with a yield of at least 3%.',
        filters: [gte('marketCap', 50 * USD_B), gte('dividendYield', 3)], sort: { key: 'dividendYield', dir: 'desc' },
        columns: ['price', 'dividendYield', 'marketCap', 'pe', 'change1y', 'avgValue20'] },
      { id: 'dividend-uptrend', name: 'Dividend in an Uptrend', description: 'A 4% yield or more on a stock above its 200-day average.',
        filters: [gte('dividendYield', 4), gte('vsMa200', 0), usLiquid], sort: { key: 'dividendYield', dir: 'desc' },
        columns: ['price', 'dividendYield', 'vsMa200', 'change6m', 'pe', 'avgValue20'] },
    ],
  },
  {
    id: 'size', title: 'Size', subtitle: 'Big caps and small-cap movers', icon: 'building',
    screens: [
      { id: 'big-caps', name: 'Big Caps', description: 'The largest companies on the list, $200 B and up.',
        filters: [gte('marketCap', 200 * USD_B)], sort: { key: 'marketCap', dir: 'desc' },
        columns: ['price', 'marketCap', 'change1d', 'change1y', 'pe', 'dividendYield'] },
      { id: 'small-cap-momentum', name: 'Small-Cap Momentum', description: '$2 B to $10 B in market cap, up 20% or more in 3 months.',
        filters: [gte('marketCap', 2 * USD_B), lte('marketCap', 10 * USD_B), gte('change3m', 20), usLiquid], sort: { key: 'change3m', dir: 'desc' },
        columns: ['price', 'marketCap', 'change3m', 'rs3m', 'volRatio20', 'avgValue20'] },
    ],
  },
];

/** The crypto screens: Popular and Technical only, liquid at $10 M a day, and no company data anywhere. */
const CC_CATEGORIES: PresetCategory[] = dollarCore(gte('avgValue20', 10 * USD_M), 'coins', 'BTC', []);

/** Every market's screens, as the sidebar lists them. */
export const PRESETS_BY_MARKET: Readonly<Record<Market, PresetCategory[]>> = { IDX: PRESET_CATEGORIES, US: US_CATEGORIES, CC: CC_CATEGORIES };

const FLAT: Readonly<Record<Market, Screen[]>> = {
  IDX: PRESET_CATEGORIES.flatMap(c => c.screens), US: US_CATEGORIES.flatMap(c => c.screens), CC: CC_CATEGORIES.flatMap(c => c.screens),
};

let communityPresets: Screen[] = [];
const presetListeners = new Set<() => void>();
let presetVersion = 0;

export function subscribePresets(fn: () => void): () => void {
  presetListeners.add(fn);
  return () => { presetListeners.delete(fn); };
}

export const presetsVersion = (): number => presetVersion;

/** Registers screener presets contributed by active community add-ons. */
export function setAddonScreenerPresets(items: readonly (AddonScreenerPresetContribution & { readonly addonId: string })[]): void {
  communityPresets = items.map(item => ({
    id: `${item.addonId}:${item.id}`,
    name: item.name,
    description: item.description || `Community screen from ${item.addonId}`,
    filters: item.filters.map(parseRule).filter((r): r is ScreenFilter => r !== null),
    sort: { key: item.sort.key as MetricKey | 'code', dir: item.sort.dir },
    columns: item.columns as MetricKey[],
    ...(item.market !== undefined ? { market: item.market } : {}),
  }));
  presetVersion += 1;
  for (const fn of presetListeners) fn();
}

/** A market's screens in sidebar order, including active community presets for that market. */
export const presetsFor = (market: Market): Screen[] => {
  const extra = communityPresets.filter(p => (p.market ?? 'IDX') === market);
  return extra.length === 0 ? FLAT[market] : [...FLAT[market], ...extra];
};

/** Every market's preset categories, appending a Community category when community presets are active. */
export function presetCategoriesFor(market: Market): PresetCategory[] {
  const base = PRESETS_BY_MARKET[market];
  const extra = communityPresets.filter(p => (p.market ?? 'IDX') === market);
  if (extra.length === 0) return base;
  return [...base, { id: 'community', title: 'Community', subtitle: 'From installed add-ons', icon: 'flame', screens: extra }];
}

/** The IDX screens in sidebar order. */
export const PRESETS: Screen[] = FLAT.IDX;
