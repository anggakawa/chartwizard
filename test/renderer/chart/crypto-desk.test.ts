// The crypto order book desk as the window renders it: books, tape, exchange credit and every empty state.
import { expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NEEDS_CRYPTO_LIVE } from '../../../src/shared/crypto-live';
import type { LiveOrderbook, LiveTick } from '../../../src/shared/live-feed';
import type { CryptoDeskViewProps } from '../../../src/renderer/chart/CryptoDesk';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
vi.mock('../../../src/renderer/api', () => ({ api: {} }));
const { CryptoDeskView } = await import('../../../src/renderer/chart/CryptoDesk');

const level = (price: number, lot: number, freq = 0) => ({ price, lot, freq, pct: null });

const bookOf = (over: Partial<LiveOrderbook> = {}): LiveOrderbook => ({
  code: 'BTC-USD',
  ts: 1_700_000_000_000,
  lastPrice: 46851.51,
  change: 0,
  changePct: null,
  prevClose: 0,
  ara: 0,
  arb: 0,
  vwap: 0,
  stats: { open: 0, high: 0, low: 0, prev: 0, ara: 0, arb: 0, lot: 0, val: 0, avg: 0, fBuy: null, fSell: null, freq: 0 },
  bids: [level(46851.51, 0.125), level(46850.02, 1.5)],
  offers: [level(46852.02, 2.5), level(46853.1, 0.75)],
  totals: { bidFreq: 0, bidLot: 1.625, offerLot: 3.25, offerFreq: 0, bidSharePct: null, offerSharePct: null },
  events: [],
  source: 'binance',
  ...over,
});

const tick = (over: Partial<LiveTick> = {}): LiveTick => ({
  code: 'BTC-USD',
  price: 46852.02,
  lot: 0.5,
  value: 23426.01,
  side: 'BUY',
  ts: Date.UTC(2026, 11, 20, 5, 4, 3),
  ...over,
});

const renderDesk = (over: Partial<CryptoDeskViewProps> = {}): string => renderToStaticMarkup(createElement(CryptoDeskView, {
  code: 'BTC-USD.CC',
  live: true,
  book: bookOf(),
  ticks: [],
  venues: {},
  problems: {},
  onPickPrice: () => {},
  onOpenSettings: () => {},
  ...over,
}));

it('shows a BTC book with two-decimal prices, fractional coin amounts, dollar spread and bps', () => {
  const html = renderDesk();
  expect(html).toContain('46,851.51');
  expect(html).toContain('46,852.02');
  expect(html).toContain('46,850.02');
  expect(html).toContain('46,853.10');
  expect(html).toContain('0.125');
  expect(html).toContain('2.5');
  expect(html).toContain('Bid Amount (BTC)');
  expect(html).toContain('Offer Amount (BTC)');
  expect(html).toContain('Bids 33%');
  expect(html).toContain('Offers 67%');
  expect(html).toContain('aria-label="Bid share 33%"');
  expect(html).toContain('Spread');
  expect(html).toContain('$0.51');
  expect(html).toContain('0.11 bps');
  expect(html).toContain('Live from Binance');
  expect(html).toContain('data-testid="crypto-desk-credit"');
  expect(html).not.toContain('Orders');
  expect(html).toContain('aria-label="Choose bid price 46,851.51"');
  expect(html).toContain('aria-label="Choose offer price 46,852.02"');
  expect(html).toContain('title="Buy at 46,851.51"');
});

it('shows the tape with Buy/Sell sides, coin amounts, dollar value and the buy share shown', () => {
  const html = renderDesk({
    ticks: [
      tick({ side: 'SELL', price: 46851.51, lot: 0.25, value: 11712.8775 }),
      tick({ side: 'BUY', price: 46852.02, lot: 0.5, value: 23426.01 }),
    ],
  });
  expect(html).toContain('Live trades');
  expect(html).toContain('Amount (BTC)');
  expect(html).toContain('>Buy</span>');
  expect(html).toContain('>Sell</span>');
  expect(html).toContain('$23.43 K');
  expect(html).toContain('$11.71 K');
  expect(html).toContain('Buy share 67%');
  expect(html).toMatch(/\d\d:\d\d:\d\d/);
});

it('shows SHIB prices without an exponent', () => {
  const html = renderDesk({
    code: 'SHIB-USD.CC',
    book: bookOf({
      code: 'SHIB-USD',
      bids: [level(0.00001234, 1_250_000), level(0.00001232, 500_000)],
      offers: [level(0.00001236, 2_000_000)],
    }),
    ticks: [tick({ code: 'SHIB-USD', price: 0.00001235, lot: 1000, value: 0.01235 })],
  });
  expect(html).toContain('0.00001234');
  expect(html).toContain('0.00001232');
  expect(html).toContain('0.00001236');
  expect(html).toContain('0.00001235');
  expect(html).toContain('$0.00000002');
  expect(html).not.toMatch(/[0-9]e[-+][0-9]/i);
});

it('shows order-count columns for OKX and its best-5-levels note', () => {
  const html = renderDesk({
    book: bookOf({
      source: 'okx',
      bids: [level(46851.51, 0.125, 12), level(46850.02, 1.5, 4)],
      offers: [level(46852.02, 2.5, 8)],
    }),
  });
  expect(html).toContain('Orders');
  expect(html).toContain('>12<');
  expect(html).toContain('>8<');
  expect(html).toContain('Live from OKX');
  expect(html).toContain('best 5 levels');
  expect(html).toContain('data-testid="crypto-desk-credit"');

  const noCounts = renderDesk({ book: bookOf({ source: 'okx' }) });
  expect(noCounts).not.toContain('Orders');
});

it('never shows more than ten book rows', () => {
  const bids = Array.from({ length: 15 }, (_, i) => level(1000 + i, 1));
  const offers = Array.from({ length: 15 }, (_, i) => level(2000 + i, 1));
  const html = renderDesk({ book: bookOf({ bids, offers }) });
  expect(html).toContain('1,014');
  expect(html).toContain('2,009');
  expect(html).not.toContain('1,004');
  expect(html).not.toContain('2,010');
  expect(html.match(/class="ob-px-btn"/g)?.length).toBe(20);
});

it('asks for Binance + OKX in Settings when crypto is not live', () => {
  const html = renderDesk({ live: false, book: null });
  expect(html).toContain('Crypto order books need Binance + OKX');
  expect(html).toContain(NEEDS_CRYPTO_LIVE);
  expect(html).toContain('>Settings</button>');
  expect(html).not.toContain('Connect a Local Live Feed');
});

it('names the coin and the problem when it has no live book', () => {
  const html = renderDesk({ book: null, problems: { 'BTC-USD': 'Binance is unreachable right now.' }, venues: { 'BTC-USD': 'binance' } });
  expect(html).toContain('No live order book for BTC-USD');
  expect(html).toContain('Binance is unreachable right now.');
  expect(html).not.toContain('Connecting to Binance');
});

it('says which exchange it is finding or connecting to before a book arrives', () => {
  expect(renderDesk({ book: null, venues: { 'BTC-USD': 'binance' } })).toContain('Connecting to Binance…');
  expect(renderDesk({ book: null, venues: { 'BTC-USD': 'okx' } })).toContain('Connecting to OKX…');
  expect(renderDesk({ book: null, venues: {} })).toContain('Finding the exchange…');
});

it('says no live trades yet on an empty tape', () => {
  const html = renderDesk({ ticks: [] });
  expect(html).toContain('No live trades yet.');
  expect(html).not.toContain('Buy share');
});

it('never names IDX limits, lots, rupiah, foreign flow or the local feed', () => {
  const pages = [
    renderDesk({ ticks: [tick()] }),
    renderDesk({ book: null }),
    renderDesk({ live: false, book: null }),
  ];
  for (const html of pages) {
    expect(html).not.toMatch(/\b(?:HAKA|HAKI|Rp|Lot|lots|ARA|ARB|foreign|IDX)\b/i);
    expect(html).not.toContain('Connect a Local Live Feed');
    expect(html).not.toContain('Active books');
    expect(html).not.toContain('IDX tickers only');
  }
});
it('shows the spread with the prices\' own decimals, not the rounding error of subtracting them', () => {
  const level = (price: number) => ({ price, lot: 1, freq: 0, pct: null });
  const html = renderDesk({ book: bookOf({ bids: [level(46851.51)], offers: [level(46851.52)] }) });   // 0.00999999999476…
  expect(html).toContain('$0.01<');
});
