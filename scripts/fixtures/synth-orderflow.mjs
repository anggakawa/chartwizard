// The deterministic stand-ins for the recorded Invezgo and Arthara order-flow answers under `test/fixtures/{invezgo,arthara}`.
// Write them with `node scripts/fixtures/synth-orderflow.mjs`; never edit them by hand. The generator draws from the seeded PRNG
// in `prng.mjs` only, so two runs write the same bytes, and `test/scripts/synth-orderflow.test.ts` holds them to that.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mulberry32, pick, round } from './prng.mjs';

/** 52 made-up exchange members: AA..AZ, then BA..BZ. */
const BROKER_CODES = Array.from({ length: 52 }, (_, i) => `${i < 26 ? 'A' : 'B'}${String.fromCharCode(65 + (i % 26))}`);
/** Every (broker, desk) pair of a broker summary; a ticker cannot hold a pair twice. */
const DESKS = BROKER_CODES.flatMap((broker) => [{ residency: 'local', broker }, { residency: 'foreign', broker }]);
const STOCKS = ['BBCA', 'BBRI', 'TLKM', 'ASII', 'BMRI'];

const INVEZGO_DAY = '20261119';
const ARTHARA_PAGE1_DAY = '2026-11-11';
const ARTHARA_SPLIT_DAY = '2026-11-13';

// -------------------------------------------------------------------------------------------------------------------------
// Invezgo: the account, the broker list, one broker's day, the order book and the three order-flow reads of one session.

/** `/usage/api`: the account the tests read. The Advance plan's quota, unmoved. */
function invezgoUsage() {
  return {
    usage: 0,
    remaining: 50000,
    limit: 50000,
    isBlocked: false,
    expire: '2026-12-20T08:07:18.798Z',
    role: 'ADVANCE',
    addonQuota: 0,
  };
}

/** `/analysis/list/broker`: 12 made-up members. */
function invezgoBrokers() {
  return BROKER_CODES.slice(0, 12).map((code) => ({ code, name: `${code} SEKURITAS` }));
}

/** `/analysis/order-book/BBCA`: ten bid and ten offer levels around 5,650. */
function invezgoOrderBook() {
  const rand = mulberry32(0x0b00c);
  const level = (side, i) => ({
    [`${side}${i + 1}price`]: (side === 'bid' ? 5650 : 5675) + (side === 'bid' ? -25 : 25) * i,
    [`${side}${i + 1}lot`]: 1000 + Math.floor(rand() * 50_000),
    [`${side}${i + 1}freq`]: 10 + Math.floor(rand() * 900),
  });
  return {
    code: 'BBCA',
    date: '2026-11-19T10:00:00.000Z',
    bid: Array.from({ length: 10 }, (_, i) => level('bid', i)),
    offer: Array.from({ length: 10 }, (_, i) => level('offer', i)),
  };
}

/** `/analysis/price-table/BBCA`: five price levels, lowest first, one side of a level sometimes empty. */
function invezgoPriceTable() {
  const rand = mulberry32(0x0b9e1);
  return [5300, 5325, 5350, 5375, 5400].map((price, i) => {
    if (i === 0) return { price, buy_volume: 1500, sell_volume: 0, buy_freq: 1, sell_freq: 0 };
    const buyVol = i === 3 ? 0 : 100 * (1 + Math.floor(rand() * 20));
    const sellVol = 100 * (1 + Math.floor(rand() * 20));
    return {
      price,
      buy_volume: buyVol,
      sell_volume: sellVol,
      buy_freq: buyVol === 0 ? 0 : 1 + Math.floor(rand() * 9),
      sell_freq: 1 + Math.floor(rand() * 9),
    };
  });
}

/** `/analysis/time-table/BBCA`: five 5-minute intervals, oldest first, lots (not shares) with an odd-lot fraction. */
function invezgoTimeTable() {
  const rand = mulberry32(0x0e7ab);
  return ['15:45', '16:00', '16:05', '16:10', '16:20'].map((time, i) => {
    let buy = round(1 + rand() * 4000, 2);
    let sell = round(rand() * 4000, 2);
    if (i === 3) [buy, sell] = [12665, 332];
    if (i === 4) [buy, sell] = [0.78, 0];
    const total = buy + sell;
    return {
      time,
      buy_lot: buy,
      sell_lot: sell,
      buy_percentage: total === 0 ? 0 : round((buy / total) * 100, 2),
      sell_percentage: total === 0 ? 0 : round((sell / total) * 100, 2),
    };
  });
}

/**
 * `/analysis/running-trade/BBCA`: one page of five fills, largest first. `order_id` is past 2^53 on purpose: the client must
 * never carry it (JSON loses its last digits), while its raw text is what the public tape test checks.
 */
function invezgoRunningTrade() {
  const rand = mulberry32(0x0adde);
  const times = ['08:58:00', '09:02:17', '09:15:07', '10:31:44', '14:02:59'];
  const volumes = [500_000, 300_000, 150_000, 50_000, 1_200];
  const types = ['SELL', 'BUY', 'BUY', 'SELL', 'UNKNOWN'];
  const data = times.map((time, i) => {
    const price = 5600 + (i % 4) * 25;
    return {
      order_id: 202611190000000000 + i * 1000,
      buy_order_id: 400 + i * 7,
      sell_order_id: 13_000 + i * 11,
      board: 'RG',
      time,
      price,
      volume: volumes[i],
      buyer: pick(rand, BROKER_CODES),
      seller: pick(rand, BROKER_CODES),
      buyer_dom: pick(rand, ['F', 'D']),
      seller_dom: pick(rand, ['F', 'D']),
      type: types[i],
      avg_price: round(price - 10 + rand() * 20, 2),
    };
  });
  return { totalPage: 28, page: 1, nextPage: 2, data };
}

/** The 422 body of a `limit` past Invezgo's cap. The message is Invezgo's wording (the client parses the cap from it); the
 * timestamp and path are synthetic, so the twin never equals the recording byte for byte. */
function invezgoLimitRefusal() {
  return {
    message: '`limit`: Number must be less than or equal to 500',
    error: 'Unprocessable Entity',
    statusCode: 422,
    timestamp: '2026-01-05T02:00:00.000Z',
    path: '/analysis/running-trade/BBCA?date=2026-01-05&market=RG&orderby=VOLUME&sort=DESC&limit=1000&minimum=100',
    requestId: '00000000-0000-4000-8000-000000000000',
  };
}

/** One row of `/analysis/summary/broker/<code>`: figures are strings, as Invezgo sends them. */
function invezgoSummaryRow(code, buyVol, buyVal, sellVol, sellVal) {
  const buyFreq = buyVol === 0 ? 0 : Math.max(1, Math.round(buyVol / 1000));
  const sellFreq = sellVol === 0 ? 0 : Math.max(1, Math.round(sellVol / 1000));
  const average = (value, volume) => (volume === 0 ? '0' : (value / volume).toFixed(10));
  return {
    code,
    buy_freq: String(buyFreq),
    buy_volume: String(buyVol),
    buy_value: String(buyVal),
    sell_freq: String(sellFreq),
    sell_volume: String(sellVol),
    sell_value: String(sellVal),
    buy_avg: average(buyVal, buyVol),
    sell_avg: average(sellVal, sellVol),
    net_value: String(buyVal - sellVal),
    net_volume: String(buyVol - sellVol),
    net_freq: String(buyFreq - sellFreq),
  };
}

/** Five stocks for one broker and side; one stock is bought only, another sold only, so both sides appear. */
function invezgoSummaryRows(seed, broker, side) {
  const rand = mulberry32(seed);
  const rows = STOCKS.map((code, i) => {
    const price = 1000 + Math.floor(rand() * 80) * 25;
    const buyVol = i === 2 ? 0 : 100 * (1 + Math.floor(rand() * 90));
    const sellVol = i === 3 ? 0 : 100 * (1 + Math.floor(rand() * 90));
    return invezgoSummaryRow(code, buyVol, buyVol * price, sellVol, sellVol * price);
  });
  // The two rows the public client test pins: the foreign and domestic desk of BBCA.
  if (broker === 'AA' && side === 'f') rows[0] = invezgoSummaryRow('BBCA', 735_100, 4_121_170_000, 5_020_000, 28_419_647_500);
  if (broker === 'AA' && side === 'd') {
    const seeded = rows[0];
    rows[0] = invezgoSummaryRow('BBCA', 38_913_700, 221_419_302_500, Number(seeded.sell_volume), Number(seeded.sell_value));
  }
  return rows;
}

/** The six broker-summary answers: two brokers, each for all investors and each desk. */
function invezgoBrokerSummaries() {
  const seeds = {
    'AA-all': 0x51a1, 'AA-d': 0x51a2, 'AA-f': 0x51a3,
    'BB-all': 0x51b1, 'BB-d': 0x51b2, 'BB-f': 0x51b3,
  };
  const files = {};
  for (const broker of ['AA', 'BB']) {
    for (const side of ['all', 'd', 'f']) {
      const seed = seeds[`${broker}-${side}`];
      files[`invezgo/summary-broker-${broker}-${side}-${INVEZGO_DAY}.json`] = invezgoSummaryRows(seed, broker, side);
    }
  }
  return files;
}

// -------------------------------------------------------------------------------------------------------------------------
// Arthara: the account, the EOD status, a foreign-flow example and two broker-summary pages.

/** `/v1/usage`: the tests read the plan, the batch size, the three family quotas and the reset. */
function artharaUsage() {
  return {
    data: {
      limits: { batch_max: 3, concurrency: 2, history_years: 3, rate_per_min: 60, rows_per_page: 5000 },
      period: { end: '2026-12-16T08:58:32Z', start: '2026-11-16T08:58:32Z' },
      plan: { code: 'api_investor_monthly', licence: 'personal', name: 'Investor (1 month)', tier: 'investor' },
      quota: {
        families: {
          financials: { limit: 2000, name: 'Financials', remaining: 2000 },
          macro: { limit: 500, name: 'Macro', remaining: 500 },
          market: { limit: 7500, name: 'Market', remaining: 7500 },
        },
        limit: 10000,
        remaining: 10000,
        resets_at: '2026-12-16T08:58:32Z',
      },
      status: 'active',
    },
    meta: { as_of: null, cost: 0, licence: 'personal', next_cursor: null, request_id: '00000000-0000-4000-8000-000000000001' },
  };
}

/** `/v1/status/eod`: Monday 16 Nov 2026, both datasets as of Friday 13 Nov. */
function artharaStatusEod() {
  return {
    data: {
      datasets: [
        { as_of: '2026-11-13', dataset: 'prices_daily', ready: false },
        { as_of: '2026-11-13', dataset: 'broker_summary', ready: false },
        { as_of: '2026-11-13', dataset: 'foreign_flow', ready: false },
      ],
      expected_by: '19:00',
      next_session: '2026-11-17',
      ready: false,
      session: '2026-11-16',
      timezone: 'Asia/Jakarta',
      today: '2026-11-16',
      trading_day: true,
    },
    meta: { as_of: '2026-11-13', cost: 0, licence: 'personal', next_cursor: null, request_id: '00000000-0000-4000-8000-000000000002' },
  };
}

/** `/v1/foreign-flow`: BBCA's three days and one zero day of MAPI, the shape the client and collector tests read. */
function artharaForeignFlow() {
  return {
    data: [
      { ticker: 'BBCA', date: '2026-10-27', currency: 'IDR', foreign_buy_value: 917_336_899_000, foreign_sell_value: 977_086_064_000, foreign_net_value: -59_749_165_000 },
      { ticker: 'BBCA', date: '2026-10-28', currency: 'IDR', foreign_buy_value: 2_180_167_240_000, foreign_sell_value: 1_005_468_896_000, foreign_net_value: 1_174_698_344_000 },
      { ticker: 'BBCA', date: '2026-10-29', currency: 'IDR', foreign_buy_value: 500_465_673_000, foreign_sell_value: 1_003_956_506_500, foreign_net_value: -503_490_833_500 },
      { ticker: 'MAPI', date: '2026-10-29', currency: 'IDR', foreign_buy_value: 0, foreign_sell_value: 0, foreign_net_value: 0 },
    ],
    meta: { as_of: '2026-10-29', cost: 1, licence: 'personal', next_cursor: null, from: '2026-10-27', to: '2026-10-29' },
  };
}

/** One split-desk row: a small, whole figure per side, priced per share. */
function artharaBrokerRow(rand, ticker, date, { residency, broker }) {
  const price = 100 + Math.floor(rand() * 90) * 10;
  const buyVol = 100 * (1 + Math.floor(rand() * 9));
  const sellVol = 100 * (1 + Math.floor(rand() * 9));
  return {
    ticker,
    broker_code: broker,
    date,
    buy_volume: buyVol,
    buy_value: buyVol * price,
    sell_volume: sellVol,
    sell_value: sellVol * price,
    residency,
  };
}

/** Page 1 of `/v1/broker-summary`: one whole session (three tickers) and a cursor, exactly as the client test counts it. */
function artharaBrokerSummaryPage1() {
  const rand = mulberry32(0x1a2b3);
  const data = [];
  for (const [ticker, rows] of [['BBCA', 79], ['MAPI', 28], ['WIFI', 55]]) {
    for (let i = 0; i < rows; i++) data.push(artharaBrokerRow(rand, ticker, ARTHARA_PAGE1_DAY, DESKS[i]));
  }
  return {
    data,
    meta: { as_of: ARTHARA_PAGE1_DAY, cost: 1, licence: 'personal', next_cursor: 'AWwOGmUri2eu0t-z4W0nkA', from: ARTHARA_PAGE1_DAY, to: '2026-11-13' },
  };
}

/**
 * One split day: 208 rows, the first of them the row the client test pins. The BBCA rows keep their (broker, desk) pair unique,
 * so a store of them holds one row each.
 */
function artharaBrokerSummarySplit() {
  const rand = mulberry32(0x4c5d6);
  const first = {
    ticker: 'BBCA', broker_code: 'AF', date: ARTHARA_SPLIT_DAY,
    buy_volume: 9000, buy_value: 49_500_000, sell_volume: 18_900, sell_value: 105_840_000, residency: 'local',
  };
  const rest = DESKS.filter(({ residency, broker }) => !(residency === 'local' && broker === 'AF'));
  let next = 0;
  const data = [first];
  for (const [ticker, rows] of [['BBCA', 97], ['MAPI', 55], ['WIFI', 55]]) {
    for (let i = 0; i < rows; i++) data.push(artharaBrokerRow(rand, ticker, ARTHARA_SPLIT_DAY, rest[next++ % rest.length]));
  }
  return {
    data,
    meta: { as_of: ARTHARA_SPLIT_DAY, cost: 1, licence: 'personal', next_cursor: null, from: ARTHARA_SPLIT_DAY, to: ARTHARA_SPLIT_DAY },
  };
}

/** Every synthetic twin, keyed by its path relative to `test/fixtures/`. Pure: two calls give equal values. */
export function buildOrderflowFixtures() {
  return {
    'invezgo/usage.json': invezgoUsage(),
    'invezgo/list-broker.json': invezgoBrokers(),
    'invezgo/order-book-BBCA-20261119.json': invezgoOrderBook(),
    'invezgo/price-table-BBCA-20261119.json': invezgoPriceTable(),
    'invezgo/running-trade-BBCA-20261119.json': invezgoRunningTrade(),
    'invezgo/running-trade-limit-422.json': invezgoLimitRefusal(),
    'invezgo/time-table-BBCA-20261119.json': invezgoTimeTable(),
    ...invezgoBrokerSummaries(),
    'arthara/usage.json': artharaUsage(),
    'arthara/status-eod.json': artharaStatusEod(),
    'arthara/foreign-flow-example.json': artharaForeignFlow(),
    'arthara/broker-summary-page1-2026-11-11.json': artharaBrokerSummaryPage1(),
    'arthara/broker-summary-split-2026-11-13.json': artharaBrokerSummarySplit(),
  };
}

/** The files a `node scripts/fixtures/synth-orderflow.mjs` run writes: `test/fixtures/<relative path>`. */
function writeFixtures() {
  const out = resolve(dirname(fileURLToPath(import.meta.url)), '../../test/fixtures');
  for (const [rel, value] of Object.entries(buildOrderflowFixtures())) {
    const file = resolve(out, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
    console.log(`wrote test/fixtures/${rel}`);
  }
}

if (process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) writeFixtures();
