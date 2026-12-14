// Synthetic market-data twins for the public test suite: EODHD, IDX, Yahoo Finance and the screener snapshots.
// The recordings they replace stay in the private platform repository and never enter the public one.
// Every file is deterministic: one seeded mulberry32 PRNG per file, no clock, no Math.random(), a fixed key order, and
// each is written as JSON.stringify(value, null, 2) + '\n'. Run it from the repository root to rewrite the files:
//   node scripts/fixtures/synth-market.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mulberry32, pick, round } from './prng.mjs';

// One seed per fixture file: a change to one twin never moves another's numbers.
const SEED_EOD_HISTORY = 20261008;
const SEED_EOD_BULK = 20261012;
const SEED_IDX_TRADING_DAY = 20261016;
const SEED_YAHOO_5M = 20261110;
const SEED_YAHOO_4H = 20261106;

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), '../../test/fixtures');

// EODHD. The wire field names and types are EODHD's: numbers, numeric strings, "NA", null and blank prices a parser must
// drop, a US row and another day's row it must ignore, and a split and a dividend row plus the rows it must ignore.

/** A whole-rupiah daily bar walked from `close`: open within 1% of it, close within 2% of the open. */
function dailyBar(rand, close) {
  const open = round(close * (1 + (rand() - 0.5) * 0.02), 0);
  const next = round(open * (1 + (rand() - 0.5) * 0.04), 0);
  return {
    open,
    close: next,
    high: round(Math.max(open, next) * (1 + rand() * 0.01), 0),
    low: round(Math.min(open, next) * (1 - rand() * 0.01), 0),
    volume: round(20e6 + rand() * 150e6, 0),
  };
}

/** `eod-BBCA.JK.json`: numeric rows, one row of numeric strings, a flat no-trade day, and the rows a parser drops. */
function eodHistory() {
  const rand = mulberry32(SEED_EOD_HISTORY);
  let close = round(6000 + rand() * 2000, 0);
  const bar = (date, over = {}) => {
    const b = dailyBar(rand, close);
    close = b.close;
    return { date, open: b.open, high: b.high, low: b.low, close: b.close, adjusted_close: b.close, volume: b.volume, ...over };
  };
  const numeric = bar('2026-10-08');
  const text = bar('2026-10-09');
  return [
    numeric,
    // EODHD sends some numbers as strings, the adjusted close with four decimals.
    {
      date: text.date,
      open: String(text.open),
      high: String(text.high),
      low: String(text.low),
      close: String(text.close),
      adjusted_close: `${text.adjusted_close}.0000`,
      volume: String(text.volume),
    },
    // A day that did not trade: a flat row and no volume.
    { date: '2026-10-10', open: text.close, high: text.close, low: text.close, close: text.close, adjusted_close: text.close, volume: 0 },
    bar('2026-10-12', { open: 'NA' }), // a price EODHD could not fill
    bar('2026-10-13', { volume: 'NA' }), // a volume it could not fill: the row stays with volume 0
    bar('2026-10-14', { high: null }),
    bar('2026-10-15', { low: '' }),
  ];
}

/** `eod-bulk-last-day-JK-2026-10-12.json`: two symbols of the symbol list, a US row and another day's row. */
function eodBulk() {
  const rand = mulberry32(SEED_EOD_BULK);
  const row = (code, exchange, date) => {
    const previous = round(1000 + rand() * 8000, 0);
    const open = round(previous * (1 + (rand() - 0.5) * 0.02), 0);
    const close = round(open * (1 + (rand() - 0.5) * 0.03), 0);
    return {
      code,
      exchange_short_name: exchange,
      date,
      open,
      high: round(Math.max(open, close) * (1 + rand() * 0.01), 0),
      low: round(Math.min(open, close) * (1 - rand() * 0.01), 0),
      close,
      adjusted_close: close,
      volume: round(1e6 + rand() * 2e8, 0),
      prev_close: previous,
      change: round(close - previous, 2),
      change_p: round((close / previous - 1) * 100, 2),
    };
  };
  return [row('BBCA', 'JK', '2026-10-12'), row('TLKM', 'JK', '2026-10-12'), row('BBCA', 'US', '2026-10-12'), row('ASII', 'JK', '2026-10-09')];
}

/** `eod-bulk-last-day-JK-2026-10-12-splits.json`: a JK split, and a US split a parser must drop. */
const eodSplits = () => [
  { code: 'TLKM', exchange: 'JK', date: '2026-10-12', split: '5.000000/1.000000' },
  { code: 'CXAI', exchange: 'US', date: '2026-10-12', split: '1.000000/50.000000' },
];

/** `eod-bulk-last-day-JK-2026-10-12-dividends.json`: a JK dividend, and another day's row a parser must drop. */
const eodDividends = () => [
  {
    code: 'BBCA',
    exchange: 'JK',
    date: '2026-10-12',
    dividend: '55.00000',
    currency: 'IDR',
    declarationDate: '2026-09-20',
    recordDate: '2026-10-13',
    paymentDate: '2026-10-30',
    period: 'Interim',
    unadjustedValue: '55.0000000000',
  },
  {
    code: 'BBRI',
    exchange: 'JK',
    date: '2026-10-09',
    dividend: '100',
    currency: 'IDR',
    declarationDate: null,
    recordDate: null,
    paymentDate: null,
    period: null,
    unadjustedValue: '100',
  },
];

/** `exchange-symbol-list-JK.json`: common stocks, an ETF, a warrant with no ISIN, and a US duplicate a parser must drop. */
const eodSymbols = () => [
  { Code: 'BBCA', Name: 'Bank Central Asia Tbk', Country: 'Indonesia', Exchange: 'JK', Currency: 'IDR', Type: 'Common Stock', Isin: 'ID1000109507' },
  { Code: 'TLKM', Name: 'Telkom Indonesia (Persero) Tbk', Country: 'Indonesia', Exchange: 'JK', Currency: 'IDR', Type: 'Common Stock', Isin: 'ID1000129000' },
  { Code: 'BBCA', Name: 'BBCA Holdings', Country: 'USA', Exchange: 'US', Currency: 'USD', Type: 'Common Stock', Isin: null },
  { Code: 'XETF', Name: 'Example ETF', Country: 'Indonesia', Exchange: 'JK', Currency: 'IDR', Type: 'ETF', Isin: '' },
  { Code: 'XWAR', Name: 'Example Warrant', Country: 'Indonesia', Exchange: 'JK', Currency: 'IDR', Type: 'Warrant', Isin: '' },
];

// IDX. One trading day of 30 stocks, 4 of which did not trade (the parser drops them), and one day with no trading at all.

/** The stocks that traded on the synthetic day. */
const IDX_TRADED = [
  'BBCA', 'BBRI', 'BMRI', 'BBNI', 'TLKM', 'ASII', 'UNVR', 'ICBP', 'INDF', 'KLBF', 'ADRO', 'ANTM', 'PTBA', 'INCO', 'MDKA',
  'TPIA', 'BRPT', 'CPIN', 'JPFA', 'SMGR', 'INTP', 'WIKA', 'EXCL', 'ISAT', 'MAPI', 'ACES',
];
/** The stocks that did not trade: zero volume and value, so the parser drops every one of them. */
const IDX_IDLE = ['ABBA', 'ADCP', 'BIMA', 'CMPP'];
/** Remarks codes IDX sends, kept as they are so a parser meets the same strings. */
const IDX_REMARKS = ['--MO1SD0F70000A121------------', '--U-4100000000E614-E---------X', '--UO2135000000H111M-----------'];

/** One IDX stock summary row; an idle stock kept its previous close and traded nothing. */
function idxRow(rand, code, no, traded, date) {
  const previous = round(50 + rand() * 9000, 0);
  const open = traded ? round(previous * (1 + (rand() - 0.5) * 0.02), 0) : 0;
  const close = traded ? round(open * (1 + (rand() - 0.5) * 0.06), 0) : previous;
  const volume = traded ? round(1e5 + rand() * 4e8, 0) : 0;
  const value = traded ? round(volume * ((previous + close) / 2), 0) : 0;
  const high = traded ? round(Math.max(open, close) * (1 + rand() * 0.01), 0) : 0;
  const low = traded ? round(Math.min(open, close) * (1 - rand() * 0.01), 0) : 0;
  return {
    No: no,
    IDStockSummary: 4000000 + no,
    Date: `${date}T00:00:00`,
    StockCode: code,
    StockName: `${code} Tbk.`,
    Remarks: pick(rand, IDX_REMARKS),
    Previous: previous,
    OpenPrice: open,
    FirstTrade: open,
    High: high,
    Low: low,
    Close: close,
    Change: close - previous,
    Volume: volume,
    Value: value,
    Frequency: traded ? round(50 + rand() * 3e4, 0) : 0,
    IndexIndividual: round(close / 10, 1),
    Offer: traded ? round(close * 1.001, 0) : 0,
    OfferVolume: traded ? round(rand() * 1e6, 0) : 0,
    Bid: traded ? round(close * 0.999, 0) : 0,
    BidVolume: traded ? round(rand() * 1e6, 0) : 0,
    ListedShares: round((1 + rand() * 40) * 1e9, 0),
    TradebleShares: round((1 + rand() * 40) * 1e9, 0),
    WeightForIndex: round((0.01 + rand()) * 1e9, 0),
    ForeignSell: traded ? round(volume * rand() * 0.3, 0) : 0,
    ForeignBuy: traded ? round(volume * rand() * 0.3, 0) : 0,
    DelistingDate: '',
    NonRegularVolume: traded ? round(rand() * 2e5, 0) : 0,
    NonRegularValue: traded ? round(rand() * 5e9, 0) : 0,
    NonRegularFrequency: traded ? round(rand() * 10, 0) : 0,
    persen: null,
    percentage: null,
  };
}

/** `stocksummary_20261016_excerpt.json`: the trading day, in one response. */
function idxSummary() {
  const rand = mulberry32(SEED_IDX_TRADING_DAY);
  const codes = [...IDX_TRADED, ...IDX_IDLE];
  const data = codes.map((code, i) => idxRow(rand, code, i + 1, IDX_TRADED.includes(code), '2026-10-16'));
  return { draw: 0, recordsTotal: data.length, recordsFiltered: data.length, data };
}

/** `stocksummary_20261018_no_trading.json`: a day IDX has no rows for. */
const idxNoTrading = () => ({ draw: 0, recordsTotal: 0, recordsFiltered: 0, data: [] });

// Yahoo. A chart response's shape: meta, timestamp and one quote indicator whose open/high/low/close/volume columns hold
// null for a session with no trade.

const pad2 = (n) => String(n).padStart(2, '0');

/** Unix seconds of a WIB wall-clock time on `day`, which is what the chart's timestamps are. */
const wib = (day, time) => Date.parse(`${day}T${time}:00+07:00`) / 1000;

/** The stamps of a WIB session, every `step` minutes from `from` to `to`. */
function sessionStamps(day, from, to, step) {
  const [fh, fm] = from.split(':').map(Number);
  const [th, tm] = to.split(':').map(Number);
  const stamps = [];
  for (let m = fh * 60 + fm; m <= th * 60 + tm; m += step) stamps.push(wib(day, `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`));
  return stamps;
}

/** Yahoo's five quote columns for `stamps`, walked from a seeded price; the `holed` stamp, the lunch break, is all null. */
function yahooQuote(rand, stamps, holed = null) {
  const columns = { open: [], high: [], low: [], close: [], volume: [] };
  let close = round(4000 + rand() * 2000, 0);
  for (const ts of stamps) {
    if (ts === holed) {
      for (const column of Object.values(columns)) column.push(null);
      continue;
    }
    const open = close;
    close = round(open * (1 + (rand() - 0.5) * 0.02), 0);
    columns.open.push(open);
    columns.close.push(close);
    columns.high.push(round(Math.max(open, close) * (1 + rand() * 0.003), 0));
    columns.low.push(round(Math.min(open, close) * (1 - rand() * 0.003), 0));
    columns.volume.push(round(1e3 + rand() * 5e5, 0));
  }
  return { columns, close };
}

/** A chart response in the shape Yahoo sends: meta, timestamp, one quote indicator. */
function yahooChart({ granularity, range, stamps, columns, regularMarketTime }) {
  const known = (column) => column.filter((x) => x !== null);
  const close = known(columns.close).at(-1);
  return {
    chart: {
      result: [
        {
          meta: {
            currency: 'IDR',
            symbol: 'BBCA.JK',
            exchangeName: 'JKT',
            fullExchangeName: 'Jakarta',
            instrumentType: 'EQUITY',
            gmtoffset: 25200,
            timezone: 'WIB',
            exchangeTimezoneName: 'Asia/Jakarta',
            regularMarketPrice: close,
            regularMarketTime,
            regularMarketDayHigh: Math.max(...known(columns.high)),
            regularMarketDayLow: Math.min(...known(columns.low)),
            regularMarketVolume: known(columns.volume).reduce((sum, v) => sum + v, 0),
            chartPreviousClose: columns.open[0],
            previousClose: known(columns.open).at(-1),
            scale: 3,
            priceHint: 2,
            dataGranularity: granularity,
            range,
            validRanges: ['1d', '5d', '1mo', '3mo', '6mo', '1y', '2y', '5y', '10y', 'ytd', 'max'],
          },
          timestamp: stamps,
          indicators: { quote: [columns] },
        },
      ],
      error: null,
    },
  };
}

/** `BBCA.JK-5m.json`: two sessions, the lunch break as a row of nulls, and the off-grid quote stamp a parser drops. */
function yahoo5m() {
  const rand = mulberry32(SEED_YAHOO_5M);
  const day = '2026-11-10';
  const lunch = wib(day, '12:00');
  const stamps = [...sessionStamps(day, '09:00', '09:55', 5), lunch, ...sessionStamps(day, '13:30', '14:20', 5)];
  const { columns, close } = yahooQuote(rand, stamps, lunch);
  const quoteStamp = wib(day, '14:29');
  stamps.push(quoteStamp);
  for (const column of [columns.open, columns.high, columns.low, columns.close]) column.push(close);
  columns.volume.push(0);
  return yahooChart({ granularity: '5m', range: '2d', stamps, columns, regularMarketTime: quoteStamp });
}

/** `BBCA.JK-4h.json`: five sessions of two 4h bars; the last bar is the latest quote too. */
function yahoo4h() {
  const rand = mulberry32(SEED_YAHOO_4H);
  const stamps = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].flatMap((day) => [
    wib(day, '09:00'),
    wib(day, '13:00'),
  ]);
  const { columns } = yahooQuote(rand, stamps);
  return yahooChart({ granularity: '4h', range: '1mo', stamps, columns, regularMarketTime: stamps.at(-1) });
}

// The screener snapshots are fixed data, not a random walk: the IDX labels, help texts, units and presets the app shipped
// before US and crypto existed. Keeping them here keeps the generator the only writer of the files. The generatedBy mark
// says the file is a twin: a recording copied under a new name never carries it.

/** The mark every generated twin carries. */
const GENERATED_BY = 'scripts/fixtures/synth-market.mjs';

const IDX_METRIC_META = {
  generatedBy: GENERATED_BY,
  "groups": [
    "Price & returns",
    "Relative to IHSG",
    "Trend",
    "Moving averages",
    "Volume & liquidity",
    "Fundamentals",
    "Foreign flow",
    "Brokers"
  ],
  "metrics": {
    "price": {
      "label": "Price",
      "group": "Price & returns",
      "help": "Last close, as quoted",
      "unit": ""
    },
    "change1d": {
      "label": "Change 1D",
      "group": "Price & returns",
      "help": "Return over the last trading day",
      "unit": "%"
    },
    "change1w": {
      "label": "Change 1W",
      "group": "Price & returns",
      "help": "Return over 5 trading days",
      "unit": "%"
    },
    "change1m": {
      "label": "Change 1M",
      "group": "Price & returns",
      "help": "Return over 21 trading days",
      "unit": "%"
    },
    "change3m": {
      "label": "Change 3M",
      "group": "Price & returns",
      "help": "Return over 63 trading days",
      "unit": "%"
    },
    "change6m": {
      "label": "Change 6M",
      "group": "Price & returns",
      "help": "Return over 126 trading days",
      "unit": "%"
    },
    "change1y": {
      "label": "Change 1Y",
      "group": "Price & returns",
      "help": "Return over 252 trading days",
      "unit": "%"
    },
    "changeYtd": {
      "label": "Change YTD",
      "group": "Price & returns",
      "help": "Return since the last close of last year",
      "unit": "%"
    },
    "rs1m": {
      "label": "vs IHSG 1M",
      "group": "Relative to IHSG",
      "help": "1-month return minus the IHSG’s, in percentage points",
      "unit": "%"
    },
    "rs3m": {
      "label": "vs IHSG 3M",
      "group": "Relative to IHSG",
      "help": "3-month return minus the IHSG’s, in percentage points",
      "unit": "%"
    },
    "rs6m": {
      "label": "vs IHSG 6M",
      "group": "Relative to IHSG",
      "help": "6-month return minus the IHSG’s, in percentage points",
      "unit": "%"
    },
    "rs1y": {
      "label": "vs IHSG 1Y",
      "group": "Relative to IHSG",
      "help": "1-year return minus the IHSG’s, in percentage points",
      "unit": "%"
    },
    "vsMa20": {
      "label": "vs MA20",
      "group": "Trend",
      "help": "Close above (+) or below (−) its 20-day average",
      "unit": "%"
    },
    "vsMa50": {
      "label": "vs MA50",
      "group": "Trend",
      "help": "Close above (+) or below (−) its 50-day average",
      "unit": "%"
    },
    "vsMa200": {
      "label": "vs MA200",
      "group": "Trend",
      "help": "Close above (+) or below (−) its 200-day average",
      "unit": "%"
    },
    "rsi14": {
      "label": "RSI 14",
      "group": "Trend",
      "help": "Wilder RSI over 14 days",
      "unit": ""
    },
    "fromHigh52w": {
      "label": "From 52W high",
      "group": "Trend",
      "help": "How far below its 52-week high (0 is at the high)",
      "unit": "%"
    },
    "fromLow52w": {
      "label": "From 52W low",
      "group": "Trend",
      "help": "How far above its 52-week low",
      "unit": "%"
    },
    "trendPct60": {
      "label": "Trend channel 60D",
      "group": "Trend",
      "help": "Linear-regression trend channel move over the last 60 trading days (positive: uptrend, negative: downtrend)",
      "unit": "%"
    },
    "trendR2": {
      "label": "Trend channel R²",
      "group": "Trend",
      "help": "How cleanly closes follow the 60-day linear-regression channel (0 = choppy, 1 = straight trend)",
      "unit": ""
    },
    "sma5": {
      "label": "SMA 5",
      "group": "Moving averages",
      "help": "Simple average of the last 5 closes, as a price",
      "unit": ""
    },
    "sma10": {
      "label": "SMA 10",
      "group": "Moving averages",
      "help": "Simple average of the last 10 closes, as a price",
      "unit": ""
    },
    "sma20": {
      "label": "SMA 20",
      "group": "Moving averages",
      "help": "Simple average of the last 20 closes, as a price",
      "unit": ""
    },
    "sma50": {
      "label": "SMA 50",
      "group": "Moving averages",
      "help": "Simple average of the last 50 closes, as a price",
      "unit": ""
    },
    "sma100": {
      "label": "SMA 100",
      "group": "Moving averages",
      "help": "Simple average of the last 100 closes, as a price",
      "unit": ""
    },
    "sma200": {
      "label": "SMA 200",
      "group": "Moving averages",
      "help": "Simple average of the last 200 closes, as a price",
      "unit": ""
    },
    "volume": {
      "label": "Volume",
      "group": "Volume & liquidity",
      "help": "Shares traded on the latest day",
      "unit": "shares"
    },
    "volMa5": {
      "label": "Volume MA5",
      "group": "Volume & liquidity",
      "help": "Average shares traded over 5 days",
      "unit": "shares"
    },
    "volMa20": {
      "label": "Volume MA20",
      "group": "Volume & liquidity",
      "help": "Average shares traded over 20 days",
      "unit": "shares"
    },
    "volMa50": {
      "label": "Volume MA50",
      "group": "Volume & liquidity",
      "help": "Average shares traded over 50 days",
      "unit": "shares"
    },
    "avgValue20": {
      "label": "Avg value 20D",
      "group": "Volume & liquidity",
      "help": "Average daily traded value over 20 days",
      "unit": "Rp bn"
    },
    "volRatio20": {
      "label": "Vol vs 20D",
      "group": "Volume & liquidity",
      "help": "Latest volume over the 20 days before it",
      "unit": "×"
    },
    "marketCap": {
      "label": "Market cap",
      "group": "Fundamentals",
      "help": "Market capitalisation, from the data provider",
      "unit": "Rp bn"
    },
    "eps": {
      "label": "EPS (TTM)",
      "group": "Fundamentals",
      "help": "Earnings per share, trailing 12 months, from the data provider",
      "unit": ""
    },
    "pe": {
      "label": "P/E",
      "group": "Fundamentals",
      "help": "Price over trailing EPS; empty for a loss",
      "unit": ""
    },
    "earningsYield": {
      "label": "Earnings yield",
      "group": "Fundamentals",
      "help": "Trailing EPS over price",
      "unit": "%"
    },
    "dividendYield": {
      "label": "Dividend yield",
      "group": "Fundamentals",
      "help": "Dividend yield, from the data provider",
      "unit": "%"
    },
    "foreignNet1d": {
      "label": "Net foreign 1D",
      "group": "Foreign flow",
      "help": "Estimated rupiah foreign investors net bought (+) or sold (−) on the latest trading day",
      "unit": "Rp bn"
    },
    "foreignNet5d": {
      "label": "Net foreign 5D",
      "group": "Foreign flow",
      "help": "Estimated net foreign rupiah over 5 trading days",
      "unit": "Rp bn"
    },
    "foreignNet20d": {
      "label": "Net foreign 20D",
      "group": "Foreign flow",
      "help": "Estimated net foreign rupiah over 20 trading days",
      "unit": "Rp bn"
    },
    "foreignStreak": {
      "label": "Foreign streak",
      "group": "Foreign flow",
      "help": "Days in a row of net foreign buying (+) or selling (−)",
      "unit": ""
    },
    "brokerAccum5d": {
      "label": "Broker accumulation 5D",
      "group": "Brokers",
      "help": "The three biggest net buyers minus the three biggest net sellers, as a share of the value traded over 5 trading days. Above zero: buying is more concentrated than selling",
      "unit": "%"
    },
    "brokerAccum20d": {
      "label": "Broker accumulation 20D",
      "group": "Brokers",
      "help": "The same over 20 trading days",
      "unit": "%"
    },
    "foreignDeskNet5d": {
      "label": "Foreign desks net 5D",
      "group": "Brokers",
      "help": "Rupiah the brokers' foreign client desks net bought (+) or sold (−) over 5 trading days",
      "unit": "Rp bn"
    },
    "foreignDeskNet20d": {
      "label": "Foreign desks net 20D",
      "group": "Brokers",
      "help": "The same over 20 trading days",
      "unit": "Rp bn"
    }
  }
};

const IDX_PRESETS = {
  generatedBy: GENERATED_BY,
  presets: [
    {
      "id": "popular",
      "title": "Popular",
      "subtitle": "What the market is trading today",
      "icon": "flame",
      "screens": [
        {
          "id": "most-active",
          "name": "Most Active",
          "description": "The most traded stocks by average daily value over 20 days.",
          "filters": [
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 10000000000
            }
          ],
          "sort": {
            "key": "avgValue20",
            "dir": "desc"
          },
          "columns": [
            "price",
            "change1d",
            "volume",
            "avgValue20",
            "volRatio20",
            "marketCap"
          ]
        },
        {
          "id": "top-gainers",
          "name": "Top Gainers",
          "description": "Liquid stocks up 3% or more on the latest day.",
          "filters": [
            {
              "metric": "change1d",
              "op": "gte",
              "value": 3
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "change1d",
            "dir": "desc"
          },
          "columns": [
            "price",
            "change1d",
            "change1w",
            "volRatio20",
            "avgValue20",
            "marketCap"
          ]
        },
        {
          "id": "top-losers",
          "name": "Top Losers",
          "description": "Liquid stocks down 3% or more on the latest day.",
          "filters": [
            {
              "metric": "change1d",
              "op": "lte",
              "value": -3
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "change1d",
            "dir": "asc"
          },
          "columns": [
            "price",
            "change1d",
            "change1w",
            "volRatio20",
            "avgValue20",
            "marketCap"
          ]
        },
        {
          "id": "unusual-volume",
          "name": "Unusual Volume",
          "description": "Latest volume at least 2.5× its 20-day average: something is happening.",
          "filters": [
            {
              "metric": "volRatio20",
              "op": "gte",
              "value": 2.5
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "volRatio20",
            "dir": "desc"
          },
          "columns": [
            "price",
            "change1d",
            "volume",
            "volMa20",
            "volRatio20",
            "avgValue20"
          ]
        }
      ]
    },
    {
      "id": "technical",
      "title": "Technical",
      "subtitle": "Follow price and volume",
      "icon": "trend",
      "screens": [
        {
          "id": "price-momentum",
          "name": "Price Momentum",
          "description": "Beat the IHSG over 6 months and 1 year but lagged it over the last month: a leader on a pullback.",
          "filters": [
            {
              "metric": "rs6m",
              "op": "gte",
              "value": 0
            },
            {
              "metric": "rs1y",
              "op": "gte",
              "value": 0
            },
            {
              "metric": "rs1m",
              "op": "lte",
              "value": 0
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 2000000000
            }
          ],
          "sort": {
            "key": "rs6m",
            "dir": "desc"
          },
          "columns": [
            "price",
            "change1m",
            "rs1m",
            "rs6m",
            "rs1y",
            "avgValue20"
          ]
        },
        {
          "id": "strong-uptrend",
          "name": "Strong Uptrend",
          "description": "Above its 20, 50 and 200-day averages, strongest 3-month gain first.",
          "filters": [
            {
              "metric": "vsMa20",
              "op": "gte",
              "value": 0
            },
            {
              "metric": "vsMa50",
              "op": "gte",
              "value": 0
            },
            {
              "metric": "vsMa200",
              "op": "gte",
              "value": 0
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 2000000000
            }
          ],
          "sort": {
            "key": "change3m",
            "dir": "desc"
          },
          "columns": [
            "price",
            "change3m",
            "vsMa20",
            "vsMa50",
            "vsMa200",
            "rsi14",
            "avgValue20"
          ]
        },
        {
          "id": "near-high",
          "name": "Near 52-Week High",
          "description": "Within 3% of the 52-week high, where breakouts start.",
          "filters": [
            {
              "metric": "fromHigh52w",
              "op": "gte",
              "value": -3
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 2000000000
            }
          ],
          "sort": {
            "key": "fromHigh52w",
            "dir": "desc"
          },
          "columns": [
            "price",
            "fromHigh52w",
            "change1m",
            "change6m",
            "volRatio20",
            "avgValue20"
          ]
        },
        {
          "id": "oversold-uptrend",
          "name": "Oversold in an Uptrend",
          "description": "RSI 35 or lower while still above the 200-day average.",
          "filters": [
            {
              "metric": "rsi14",
              "op": "lte",
              "value": 35
            },
            {
              "metric": "vsMa200",
              "op": "gte",
              "value": 0
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "rsi14",
            "dir": "asc"
          },
          "columns": [
            "price",
            "rsi14",
            "change1w",
            "vsMa50",
            "vsMa200",
            "avgValue20"
          ]
        },
        {
          "id": "volume-breakout",
          "name": "Volume Breakout",
          "description": "Up 2% or more on twice the usual volume, above the 20-day average.",
          "filters": [
            {
              "metric": "volRatio20",
              "op": "gte",
              "value": 2
            },
            {
              "metric": "change1d",
              "op": "gte",
              "value": 2
            },
            {
              "metric": "vsMa20",
              "op": "gte",
              "value": 0
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "volRatio20",
            "dir": "desc"
          },
          "columns": [
            "price",
            "change1d",
            "volRatio20",
            "vsMa20",
            "fromHigh52w",
            "avgValue20"
          ]
        },
        {
          "id": "above-sma20-50",
          "name": "Above SMA 20 & 50",
          "description": "Closing above both its 20-day and 50-day simple moving averages.",
          "filters": [
            {
              "metric": "price",
              "op": "gt",
              "factor": 1,
              "other": "sma20"
            },
            {
              "metric": "price",
              "op": "gt",
              "factor": 1,
              "other": "sma50"
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "change1m",
            "dir": "desc"
          },
          "columns": [
            "price",
            "change1m",
            "sma20",
            "sma50",
            "vsMa20",
            "avgValue20"
          ]
        },
        {
          "id": "golden-cross",
          "name": "Golden Cross",
          "description": "SMA 50 crossed above SMA 200 in the last 5 days and is still above it.",
          "filters": [
            {
              "metric": "sma50",
              "op": "crossAbove",
              "factor": 1,
              "other": "sma200",
              "days": 5
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "change1m",
            "dir": "desc"
          },
          "columns": [
            "price",
            "sma50",
            "sma200",
            "change1m",
            "change3m",
            "avgValue20"
          ]
        },
        {
          "id": "volume-surge",
          "name": "Volume Surge",
          "description": "Up on the day on at least twice its 20-day average volume.",
          "filters": [
            {
              "metric": "volume",
              "op": "gte",
              "factor": 2,
              "other": "volMa20"
            },
            {
              "metric": "change1d",
              "op": "gt",
              "value": 0
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "volRatio20",
            "dir": "desc"
          },
          "columns": [
            "price",
            "change1d",
            "volume",
            "volMa20",
            "volRatio20",
            "avgValue20"
          ]
        }
      ]
    },
    {
      "id": "valuation",
      "title": "Valuation",
      "subtitle": "Cheap on earnings",
      "icon": "tag",
      "screens": [
        {
          "id": "low-pe",
          "name": "Low P/E",
          "description": "Profitable, liquid stocks priced at 10× earnings or less.",
          "filters": [
            {
              "metric": "pe",
              "op": "lte",
              "value": 10
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 2000000000
            }
          ],
          "sort": {
            "key": "pe",
            "dir": "asc"
          },
          "columns": [
            "price",
            "pe",
            "earningsYield",
            "marketCap",
            "change6m",
            "avgValue20"
          ]
        },
        {
          "id": "cheap-blue-chips",
          "name": "Cheap Blue Chips",
          "description": "Market cap of Rp50 T or more at 15× earnings or less.",
          "filters": [
            {
              "metric": "marketCap",
              "op": "gte",
              "value": 50000000000000
            },
            {
              "metric": "pe",
              "op": "lte",
              "value": 15
            }
          ],
          "sort": {
            "key": "pe",
            "dir": "asc"
          },
          "columns": [
            "price",
            "marketCap",
            "pe",
            "dividendYield",
            "change1y",
            "avgValue20"
          ]
        },
        {
          "id": "value-momentum",
          "name": "Value Momentum",
          "description": "P/E of 12 or less that is also beating the IHSG over 3 months.",
          "filters": [
            {
              "metric": "pe",
              "op": "lte",
              "value": 12
            },
            {
              "metric": "rs3m",
              "op": "gte",
              "value": 0
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 2000000000
            }
          ],
          "sort": {
            "key": "rs3m",
            "dir": "desc"
          },
          "columns": [
            "price",
            "pe",
            "rs3m",
            "change3m",
            "vsMa200",
            "avgValue20"
          ]
        }
      ]
    },
    {
      "id": "dividend",
      "title": "Dividend",
      "subtitle": "Stocks that pay you to hold them",
      "icon": "coins",
      "screens": [
        {
          "id": "high-yield",
          "name": "High Dividend Yield",
          "description": "A dividend yield of 5% or more, liquid enough to trade.",
          "filters": [
            {
              "metric": "dividendYield",
              "op": "gte",
              "value": 5
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "dividendYield",
            "dir": "desc"
          },
          "columns": [
            "price",
            "dividendYield",
            "pe",
            "marketCap",
            "change1y",
            "avgValue20"
          ]
        },
        {
          "id": "dividend-blue-chips",
          "name": "Dividend Blue Chips",
          "description": "Rp20 T or more in market cap with a yield of at least 3%.",
          "filters": [
            {
              "metric": "marketCap",
              "op": "gte",
              "value": 20000000000000
            },
            {
              "metric": "dividendYield",
              "op": "gte",
              "value": 3
            }
          ],
          "sort": {
            "key": "dividendYield",
            "dir": "desc"
          },
          "columns": [
            "price",
            "dividendYield",
            "marketCap",
            "pe",
            "change1y",
            "avgValue20"
          ]
        },
        {
          "id": "dividend-uptrend",
          "name": "Dividend in an Uptrend",
          "description": "A 4% yield or more on a stock above its 200-day average.",
          "filters": [
            {
              "metric": "dividendYield",
              "op": "gte",
              "value": 4
            },
            {
              "metric": "vsMa200",
              "op": "gte",
              "value": 0
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "dividendYield",
            "dir": "desc"
          },
          "columns": [
            "price",
            "dividendYield",
            "vsMa200",
            "change6m",
            "pe",
            "avgValue20"
          ]
        }
      ]
    },
    {
      "id": "size",
      "title": "Size",
      "subtitle": "Big caps and small-cap movers",
      "icon": "building",
      "screens": [
        {
          "id": "big-caps",
          "name": "Big Caps",
          "description": "The largest companies on the exchange, Rp100 T and up.",
          "filters": [
            {
              "metric": "marketCap",
              "op": "gte",
              "value": 100000000000000
            }
          ],
          "sort": {
            "key": "marketCap",
            "dir": "desc"
          },
          "columns": [
            "price",
            "marketCap",
            "change1d",
            "change1y",
            "pe",
            "dividendYield"
          ]
        },
        {
          "id": "small-cap-momentum",
          "name": "Small-Cap Momentum",
          "description": "Rp500 bn to Rp5 T in market cap, up 20% or more in 3 months.",
          "filters": [
            {
              "metric": "marketCap",
              "op": "gte",
              "value": 500000000000
            },
            {
              "metric": "marketCap",
              "op": "lte",
              "value": 5000000000000
            },
            {
              "metric": "change3m",
              "op": "gte",
              "value": 20
            },
            {
              "metric": "avgValue20",
              "op": "gte",
              "value": 1000000000
            }
          ],
          "sort": {
            "key": "change3m",
            "dir": "desc"
          },
          "columns": [
            "price",
            "marketCap",
            "change3m",
            "rs3m",
            "volRatio20",
            "avgValue20"
          ]
        }
      ]
    }
  ]
};

/** Every synthetic market fixture, keyed by its path under test/fixtures. */
export function buildMarketFixtures() {
  return {
    'eodhd/eod-BBCA.JK.json': eodHistory(),
    'eodhd/eod-bulk-last-day-JK-2026-10-12-dividends.json': eodDividends(),
    'eodhd/eod-bulk-last-day-JK-2026-10-12-splits.json': eodSplits(),
    'eodhd/eod-bulk-last-day-JK-2026-10-12.json': eodBulk(),
    'eodhd/exchange-symbol-list-JK.json': eodSymbols(),
    'idx/stocksummary_20261016_excerpt.json': idxSummary(),
    'idx/stocksummary_20261018_no_trading.json': idxNoTrading(),
    'screener/idx-metric-meta.json': IDX_METRIC_META,
    'screener/idx-presets.json': IDX_PRESETS,
    'yahoo/intraday/BBCA.JK-4h.json': yahoo4h(),
    'yahoo/intraday/BBCA.JK-5m.json': yahoo5m(),
  };
}

/** Writes every fixture under `root` (default: this repository's test/fixtures) and returns the paths written. */
export function writeMarketFixtures(root = FIXTURES) {
  const files = buildMarketFixtures();
  for (const [rel, value] of Object.entries(files)) {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
  }
  return Object.keys(files);
}

// The CLI; the tests import buildMarketFixtures() and never run this.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const rel of writeMarketFixtures()) console.log(`wrote test/fixtures/${rel}`);
}
