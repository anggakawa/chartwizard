// Tests for Settings → Data, rendered without a window: a row a kind of data, its picker and what it shows.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { AppStatus } from '../../../src/shared/ipc';
import { cryptoSourceShown } from '../../../src/shared/crypto-live';
import { settingsView as view, type ViewOver } from '../../helpers/settings-view';

// The renderer's api module reads the preload bridge (window.idx) when it loads, and there is no window under Node.
const apiMock = vi.hoisted(() => ({ setIntradayStore: vi.fn() }));
vi.mock('../../../src/renderer/api', () => ({ api: apiMock }));
const { cryptoChoice, DataSection } = await import('../../../src/renderer/settings/DataSection');

const section = (over: ViewOver = {}, status: AppStatus | null = null): string =>
  renderToStaticMarkup(createElement(DataSection, { settings: view(over), status, onSettings: () => {} }));

/** The `<select>` with that test id: its opening tag, and its options as `[value, text, selected]`. */
function select(html: string, testId: string): { tag: string; options: [string, string][]; value: string | null } {
  const m = new RegExp(`<select[^>]*data-testid="${testId}"[^>]*>(.*?)</select>`, 's').exec(html);
  if (m === null) throw new Error(`no select ${testId}`);
  const options: [string, string][] = [];
  let value: string | null = null;
  for (const o of m[1].matchAll(/<option value="([^"]*)"( selected="")?>([^<]*)<\/option>/g)) {
    options.push([o[1], o[3]]);
    if (o[2]) value = o[1];
  }
  return { tag: m[0].slice(0, m[0].indexOf('>') + 1), options, value };
}

/** The crypto capabilities list as `[feature, source]` rows. */
function cryptoList(html: string): string[][] {
  const m = /<ul[^>]*data-testid="crypto-list"[^>]*>(.*?)<\/ul>/s.exec(html);
  if (m === null) throw new Error('no crypto list');
  return [...m[1].matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map(li =>
    [...li[1].matchAll(/<span[^>]*>(.*?)<\/span>/g)].map(s => s[1]));
}

it('draws the IDX stocks rows in order, each with its picker', () => {
  const html = section({ artharaAddonEnabled: true, fundamentals: fund('prices') });
  const idx = html.slice(html.indexOf('data-testid="data-group-idx"'), html.indexOf('data-testid="data-group-crypto"'));
  const rows = [
    'Prices', 'Intraday prices', 'Store intraday history', 'Fundamentals and sectors', 'Foreign flow (estimated)',
    'Broker summary and exact foreign flow', 'Order flow',
  ];
  const at = rows.map(l => idx.indexOf(`>${l}<`));
  expect(at.every(i => i >= 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  for (const id of ['flow-source', 'extra-source', 'orderflow-mode']) expect(idx).toContain(`data-testid="${id}"`);
  expect(idx).toContain('aria-label="Data provider"');
});

it('splits Data into the three groups in order, with every select once', () => {
  const html = section({ artharaAddonEnabled: true, fundamentals: fund('prices'), cryptoProvider: 'crypto' });
  const groups = ['data-group-idx', 'data-group-crypto', 'data-group-other'];
  const at = groups.map(id => html.indexOf(`data-testid="${id}"`));
  expect(at.every(i => i >= 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
  expect(html).toMatch(/<section[^>]*data-testid="data-group-idx"[^>]*>\s*<h3>IDX stocks<\/h3>/);
  expect(html).toMatch(/<section[^>]*data-testid="data-group-crypto"[^>]*>\s*<h3>Crypto<\/h3>/);
  expect(html).toMatch(/<section[^>]*data-testid="data-group-other"[^>]*>\s*<h3>US &amp; other<\/h3>/);
  const ids = [...html.matchAll(/<select[^>]*data-testid="([^"]+)"/g)].map(m => m[1]);
  expect(ids.length).toBeGreaterThan(0);
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ['intraday-source', 'fundamentals-source', 'flow-source', 'extra-source', 'orderflow-mode', 'orderflow-liquid', 'crypto-provider']) {
    expect(html.match(new RegExp(`data-testid="${id}"`, 'g'))).toHaveLength(1);
  }
});

it('shows the crypto source that is really used', () => {
  expect(cryptoSourceShown('crypto', [], 'yahoo')).toBe('crypto');
  expect(cryptoSourceShown('eodhd', ['crypto'], 'eodhd')).toBe('eodhd');
  expect(cryptoSourceShown('', ['crypto', 'eodhd'], 'yahoo')).toBe('crypto');
  expect(cryptoSourceShown('', [], 'eodhd')).toBe('eodhd');
  expect(cryptoSourceShown('', ['eodhd'], 'eodhd')).toBe('eodhd');
  expect(cryptoSourceShown('', [], 'yahoo')).toBe('');
  expect(cryptoSourceShown('', ['yahoo'], 'yahoo')).toBe('');
});

it('offers Binance + OKX and EODHD for crypto, with Not set up only when none applies', () => {
  const unset = section({ acceptedNotices: [], provider: 'yahoo' });
  expect(select(unset, 'crypto-provider').options).toEqual([
    ['', 'Not set up'], ['crypto', 'Binance + OKX'], ['eodhd', 'EODHD (daily bars only)'],
  ]);
  expect(select(unset, 'crypto-provider').value).toBe('');

  const accepted = section({ acceptedNotices: ['crypto', 'eodhd'], provider: 'yahoo' });
  expect(select(accepted, 'crypto-provider')).toMatchObject({
    options: [['crypto', 'Binance + OKX'], ['eodhd', 'EODHD (daily bars only)']], value: 'crypto',
  });
  expect(select(section({ cryptoProvider: 'eodhd', provider: 'yahoo' }), 'crypto-provider').value).toBe('eodhd');
  expect(section({ cryptoProvider: 'crypto' })).not.toContain('Same as prices');
});

it('lists what each crypto source gives, with the Binance + OKX note only for it', () => {
  const binance = section({ cryptoProvider: 'crypto' });
  expect(cryptoList(binance)).toEqual([
    ['Daily and intraday prices', 'Binance + OKX'],
    ['Live price and trades', 'Binance + OKX'],
    ['Order book', 'Binance + OKX'],
    ['Buy and sell volume (Delta)', 'Binance'],
    ['Broker summary and foreign flow', 'Not available for crypto'],
    ['Order-flow levels and big trades', 'Not available for crypto'],
  ]);
  expect(binance).toContain(
    'No key needed. Each coin comes from Binance, or from OKX when Binance does not have it. Some internet providers block these exchanges.',
  );

  const eodhd = section({ cryptoProvider: 'eodhd', provider: 'yahoo' });
  expect(cryptoList(eodhd)).toEqual([
    ['Daily prices', 'EODHD'],
    ['Live price and trades', 'Needs Binance + OKX'],
    ['Order book', 'Needs Binance + OKX'],
    ['Buy and sell volume (Delta)', 'Needs Binance + OKX'],
    ['Broker summary and foreign flow', 'Not available for crypto'],
    ['Order-flow levels and big trades', 'Not available for crypto'],
  ]);
  expect(eodhd).not.toContain('No key needed.');
  expect(section({ acceptedNotices: [], provider: 'yahoo' })).not.toContain('data-testid="crypto-list"');
});

it('claims a missing EODHD token only when EODHD is the active price provider', () => {
  const active = section({ provider: 'eodhd', hasToken: false, cryptoProvider: 'eodhd' });
  expect(active).toMatch(/data-testid="crypto-no-key"[^>]*>Add the EODHD token under Providers\./);
  expect(section({ provider: 'eodhd', hasToken: true, cryptoProvider: 'eodhd' })).not.toContain('data-testid="crypto-no-key"');
  expect(section({ provider: 'yahoo', hasToken: false, cryptoProvider: 'eodhd' })).not.toContain('data-testid="crypto-no-key"');
  expect(section({ provider: 'eodhd', hasToken: false, cryptoProvider: 'crypto' })).not.toContain('data-testid="crypto-no-key"');
});

it('says what US stocks use, following the active price provider', () => {
  const eodhd = section({ provider: 'eodhd' });
  expect(eodhd).toContain('Daily prices: EODHD, the provider picked under IDX stocks → Prices.');
  expect(eodhd).toContain('Intraday and live prices are not offered for US stocks.');
  expect(eodhd).not.toContain('US charts need EODHD as the price provider.');
  const yahoo = section({ provider: 'yahoo' });
  expect(yahoo).toContain('US charts need EODHD as the price provider. Choose it under IDX stocks → Prices.');
  expect(yahoo).toContain('Intraday and live prices are not offered for US stocks.');
  expect(yahoo).not.toContain('Daily prices: EODHD');
  expect(eodhd).toContain('EODHD also serves US stocks.');
});

it('offers only the providers of each kind, and shows the one chosen', () => {
  const html = section();
  expect(select(html, 'extra-source')).toMatchObject({ options: [['arthara', 'Arthara'], ['invezgo', 'Invezgo']], value: 'invezgo' });
  expect(select(html, 'orderflow-mode')).toMatchObject({ options: [['off', 'Off'], ['invezgo', 'Invezgo']], value: 'invezgo' });
  expect(select(html, 'flow-source')).toMatchObject({ options: [['off', 'Off'], ['idx', 'idx.co.id']], value: 'off' });
  expect(select(section({ flowEnabled: true }), 'flow-source').value).toBe('idx');
  expect(select(section({ orderflowMode: 'off' }), 'orderflow-mode').value).toBe('off');
});

it('keeps what needs a key disabled without it, and says where to add it', () => {
  const html = section({ invezgoHasKey: false });
  expect(select(html, 'orderflow-mode').tag).toContain('disabled');
  expect(select(html, 'invezgo-mode').tag).toContain('disabled');
  expect(select(html, 'invezgo-history').tag).toContain('disabled');
  expect(select(html, 'orderflow-liquid').tag).toContain('disabled');
  expect(select(html, 'extra-source').tag).not.toContain('disabled');
  expect(html.match(/Add the Invezgo key under Providers\./g)).toHaveLength(2);
  expect(select(html, 'extra-source').options[1]).toEqual(['invezgo', 'Invezgo (no key)']);
  const arthara = section({ artharaHasKey: false, extraSource: 'arthara' });
  expect(select(arthara, 'extra-source').options[0]).toEqual(['arthara', 'Arthara (no key)']);
  expect(arthara).toContain('Add the Arthara key under Providers.');
  expect(select(arthara, 'arthara-brokers-mode').tag).toContain('disabled');
});

it('enables them with the key', () => {
  const html = section();
  for (const id of ['orderflow-mode', 'invezgo-mode', 'invezgo-history', 'orderflow-liquid']) expect(select(html, id).tag).not.toContain('disabled');
  expect(html).not.toContain('under Providers.');
});

it('shows the source’s own options and lines only', () => {
  const invezgo = section();
  expect(invezgo).toContain('data-testid="invezgo-history"');
  expect(invezgo).toContain('data-testid="invezgo-stored"');
  expect(invezgo).not.toContain('data-testid="arthara-history"');
  const arthara = section({ extraSource: 'arthara' });
  expect(arthara).toContain('data-testid="arthara-brokers-mode"');
  expect(arthara).toContain('data-testid="arthara-coverage"');
  expect(arthara).not.toContain('data-testid="invezgo-mode"');
});

it('shows what each paid kind of data costs a month', () => {
  const html = section();
  expect(html).toMatch(/data-testid="brokers-cost"[^>]*>about 3,990 requests a month \(190 a session\)</);
  expect(html).toMatch(/data-testid="orderflow-estimate"[^>]*>about 11,466 requests a month \(3 a stock a session\)</);
  expect(section({ extraSource: 'arthara' })).toMatch(/data-testid="brokers-cost"[^>]*>about 1,500 calls a month</);
});

it('leaves out the rows this install has no part for', () => {
  const html = section({ arthara: null, invezgo: null, orderflow: null });
  expect(html).not.toContain('Broker summary and exact foreign flow');
  expect(html).not.toContain('>Order flow<');
  expect(html).toContain('>Prices<');
  expect(html).toContain('>Foreign flow (estimated)<');
  // Arthara alone: the row is there, and Invezgo is not offered.
  const one = section({ invezgo: null, orderflow: null, extraSource: 'arthara' });
  expect(select(one, 'extra-source').options).toEqual([['arthara', 'Arthara']]);
});

it('offers the add-on for order flow only with its switch on, and needs no Invezgo key for it', () => {
  expect(select(section(), 'orderflow-mode').options.map(o => o[0])).toEqual(['off', 'invezgo']);
  const on = section({ artharaAddonEnabled: true });
  expect(select(on, 'orderflow-mode')).toMatchObject({
    options: [['off', 'Off'], ['invezgo', 'Invezgo'], ['artharaAddon', 'Arthara live (add-on)']], value: 'invezgo',
  });
  const addon = section({ artharaAddonEnabled: true, orderflowSource: 'artharaAddon', invezgoHasKey: false, extraSource: 'artharaAddon' });
  expect(select(addon, 'orderflow-mode')).toMatchObject({ value: 'artharaAddon' });
  expect(select(addon, 'orderflow-mode').options[1]).toEqual(['invezgo', 'Invezgo (no key)']);
  expect(select(addon, 'orderflow-mode').tag).not.toContain('disabled');
  expect(addon).toMatch(/data-testid="orderflow-estimate"[^>]*>included with the add-on</);
  expect(addon).toMatch(/data-testid="orderflow-collection"[^>]*>Every active IDX stock \(700 stocks\) is collected at the close\.</);
  expect(addon).not.toContain('data-testid="orderflow-options"');
  expect(addon).not.toContain('data-testid="orderflow-liquid"');
  expect(addon).not.toContain('data-testid="orderflow-last-run"');
  expect(addon).not.toContain('Add the Invezgo key under Providers.');
  // Off is Off, whoever the source is.
  expect(select(section({ artharaAddonEnabled: true, orderflowSource: 'artharaAddon', orderflowMode: 'off' }), 'orderflow-mode').value).toBe('off');
  // Without an Invezgo key and without the switch, the row stays as it was: disabled.
  expect(select(section({ invezgoHasKey: false }), 'orderflow-mode').tag).toContain('disabled');
});

it('opens Options when the data is on and nothing is stored yet', () => {
  expect(section({ orderflowStored: 0 })).toMatch(/<details[^>]*open[^>]*data-testid="orderflow-options"/);
  expect(section({ orderflowStored: 120 })).not.toMatch(/<details[^>]*open[^>]*data-testid="orderflow-options"/);
  expect(section({ orderflowStored: 0, orderflowMode: 'off' })).not.toMatch(/<details[^>]*open[^>]*data-testid="orderflow-options"/);
  expect(section()).toContain('data-testid="brokers-options"');
});

it('holds no key, account or reserve: those are under Providers', () => {
  const html = section();
  for (const id of ['invezgo-key', 'arthara-key', 'invezgo-account', 'arthara-account', 'invezgo-reserve', 'arthara-reserve']) {
    expect(html).not.toContain(`data-testid="${id}"`);
  }
});

it('names what the price provider lacks, and that switching starts a sync', () => {
  const yahoo = section({ provider: 'yahoo' });
  expect(yahoo).toContain('Yahoo Finance has no sectors (the Sectors tab stays empty).');
  expect(yahoo).toContain('Switching the provider starts a sync.');
  expect(section()).not.toContain('has no');
  const notAgreed = section({ acceptedNotices: [] });
  expect(notAgreed).toContain('Chartwizard downloads nothing from EODHD until you agree to its data notice.');
  expect(notAgreed).toContain('Read it under Providers.');
  // The status says it was agreed to since the settings were read.
  const since = renderToStaticMarkup(createElement(DataSection, { settings: view({ acceptedNotices: [] }), onSettings: () => {}, noticeAccepted: true }));
  expect(since).not.toContain('downloads nothing');
  expect(yahoo).toContain('<option value="yahoo" selected="">Yahoo Finance (experimental, free, may break)</option>');
  expect(yahoo).toContain('<option value="eodhd">EODHD</option>');
  expect(section({ hasToken: false, tokenMask: null })).toContain('Add the EODHD token under Providers.');
  expect(yahoo).not.toContain('token under Providers');
});

it('the foreign-flow row shows the live status view when a status is given', () => {
  const idle = { running: false, calls: 0, done: 0, total: 0, lastAttempt: null };
  const live = {
    flow: { enabled: true, stored: 15, wanted: 60, through: 20261109, lastAttempt: null },
    arthara: { ...idle, flowVersion: 0 }, invezgo: idle, orderflow: { ...idle, version: 0 },
  } as unknown as AppStatus;
  const html = section({}, live);
  expect(html).toContain('15 of 60 days, through 2026-11-09.');
  expect(select(html, 'flow-source').value).toBe('idx');
  expect(section()).toContain('Off. Chartwizard makes no request to idx.co.id.');
});

const fund = (source: 'prices' | 'arthara') => ({ source, perRefresh: 281, dueCalls: 281, monthly: 602, toReset: 562, stored: 700, lastAttempt: null });

it('leaves the fundamentals row out while its view is null, and draws it right after Prices', () => {
  expect(section()).not.toContain('data-testid="data-fundamentals"');
  const html = section({ fundamentals: fund('prices') });
  expect(html).toContain('data-testid="data-fundamentals"');
  expect(html.indexOf('>Prices<')).toBeLessThan(html.indexOf('>Fundamentals and sectors<'));
  expect(html.indexOf('>Fundamentals and sectors<')).toBeLessThan(html.indexOf('>Foreign flow (estimated)<'));
});

it('shows the stored fundamentals source, with the Arthara cost, status and note', () => {
  const html = section({ fundamentals: fund('arthara') });
  expect(select(html, 'fundamentals-source')).toMatchObject({ options: [['prices', 'Same as prices'], ['arthara', 'Arthara']], value: 'arthara' });
  expect(html).toContain('aria-label="Fundamentals and sectors provider"');
  expect(html).toMatch(/data-testid="fundamentals-cost"[^>]*>about 602 Financials requests a month</);
  expect(html).toMatch(/data-testid="fundamentals-status"[^>]*>Read for 700 of 700 stocks\./);
  expect(html).toContain(
    'data-testid="fundamentals-sectors">Sectors come from Arthara&#x27;s IDX-IC classification, which is read with the fundamentals when'
    + ' it is missing or a week old (about 2 Market requests); until it is read the price provider&#x27;s sectors are kept.',
  );
  expect(select(section({ fundamentals: fund('prices') }), 'fundamentals-source').value).toBe('prices');
});

it('with prices picked shows one note and no cost or status', () => {
  const html = section({ fundamentals: fund('prices'), provider: 'yahoo' });
  expect(html).not.toContain('data-testid="fundamentals-cost"');
  expect(html).not.toContain('data-testid="fundamentals-status"');
  expect(html).toContain('Yahoo Finance has no sectors (the Sectors tab stays empty).');
});

it('words a missing Arthara key as the brokers picker does', () => {
  const html = section({ fundamentals: fund('arthara'), artharaHasKey: false });
  expect(select(html, 'fundamentals-source').options[1]).toEqual(['arthara', 'Arthara (no key)']);
  expect(html).toMatch(/data-testid="fundamentals-cost"[^>]*>Add the Arthara key under Providers\.</);
  expect(html).toContain('Until then the price provider&#x27;s figures are used.');
  expect(html).not.toContain('data-testid="fundamentals-status"');
  expect(html).not.toContain('IDX-IC');
});

it('treats a missing Arthara part as no key', () => {
  const html = section({ fundamentals: fund('arthara'), arthara: null });
  expect(html).toMatch(/data-testid="fundamentals-cost"[^>]*>Add the Arthara key under Providers\.</);
});

it('offers the "Intraday prices" choice only while the developer switch is on, and credits the add-on when it is chosen', () => {
  expect(section()).not.toContain('data-testid="intraday-source"');
  expect(section({ intradaySource: 'artharaAddon' })).not.toContain('Data: Arthara');
  const on = section({ artharaAddonEnabled: true });
  expect(select(on, 'intraday-source')).toMatchObject({ options: [['yahoo', 'Yahoo Finance'], ['artharaAddon', 'Arthara live (add-on)']], value: 'yahoo' });
  expect(on).not.toContain('data-testid="intraday-credit"');
  const addon = section({ artharaAddonEnabled: true, intradaySource: 'artharaAddon' });
  expect(select(addon, 'intraday-source').value).toBe('artharaAddon');
  expect(addon).toMatch(/data-testid="intraday-credit"[^>]*>Data: Arthara</);
});

/** A status with only what the Data section's rows read, plus the intraday store run. */
const storeStatus = (store: AppStatus['intradayStore']): AppStatus => ({
  flow: { enabled: false, stored: 0, wanted: 0, through: null, lastAttempt: null },
  arthara: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 },
  invezgo: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null },
  orderflow: { running: false, part: null, calls: 0, done: 0, total: 0, lastAttempt: null, version: 0 },
  intradayStore: store,
}) as unknown as AppStatus;

/** The opening tag of the element with that test id. */
const tagOf = (html: string, testId: string): string => new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? '';

it('the store row shows a switch, the short line and the detail tooltip', () => {
  const detail = 'Tops them up after each sync. With the Arthara add-on the first fill takes everything Arthara holds (about 16 months of 5m and 13 years of 1h); a sync pauses it and it carries on afterwards.';
  const html = section({ intradayStore: { available: true, refusal: null } });
  expect(html).toContain('Store intraday history');
  expect(html).toContain('5m and 1h bars of liquid stocks, kept on this PC.');
  const sw = tagOf(html, 'intraday-store');
  expect(sw).toContain('type="button"');
  expect(sw).toContain('role="switch"');
  expect(sw).toContain('aria-checked="false"');
  expect(sw).toContain('aria-label="Store intraday history"');
  expect(sw).toContain('class="store-switch"');
  expect(html).toContain('<span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>');
  const info = tagOf(html, 'intraday-store-info');
  expect(info).toContain(`title="${detail}"`);
  expect(info).toContain(`aria-label="${detail}"`);
  expect(html).toContain('data-testid="intraday-store-info">ⓘ</span>');
});

it('the switch is disabled with Needs Pro Research without Pro Research', () => {
  const html = section({ intradayStore: { available: false, refusal: null } });
  expect(tagOf(html, 'intraday-store')).toContain('disabled');
  expect(html).toContain('Needs Pro Research');
  // A store that could not be opened says so instead of naming Pro Research.
  const unopened = section();
  expect(tagOf(unopened, 'intraday-store')).toContain('disabled');
  expect(unopened).toContain('The intraday store could not be opened; see the log.');
  expect(unopened).not.toContain('Needs Pro Research');
  // A refusal while available is a note under the switch; the switch stays usable.
  const refused = section({ intradayStore: { available: true, refusal: 'Yahoo Finance has no intraday bars.' } });
  expect(refused).toContain('Yahoo Finance has no intraday bars.');
  expect(refused).not.toContain('Needs Pro Research');
  expect(tagOf(refused, 'intraday-store')).not.toContain('disabled');
});

it('the progress bar shows done of total while storing', () => {
  const html = section({ intradayStore: { available: true, refusal: null, enabled: true } }, storeStatus({ running: true, done: 180, total: 296, startedAt: null }));
  const bar = tagOf(html, 'intraday-store-progress');
  expect(bar).toContain('class="store-progress"');
  expect(bar).toContain('role="progressbar"');
  expect(bar).toContain('aria-valuemin="0"');
  expect(bar).toContain('aria-valuemax="296"');
  expect(bar).toContain('aria-valuenow="180"');
  expect(html).toContain('180 / 296');
  expect(html).toContain('style="width:61%"');
  expect(section({ intradayStore: { available: true, refusal: null } })).not.toContain('data-testid="intraday-store-progress"');
});

it('the summary names stocks, 5m and 1h depth, size and source', () => {
  const html = section({ intradayStore: { available: true, refusal: null, stocks: 148, firstDay: 20250908, firstDays: { '5m': 20250908, '1h': 20140102 }, bytes: 1536 * 1024, source: 'arthara' } });
  expect(html).toMatch(/data-testid="intraday-store-summary"[^>]*>148 stocks · 5m from Sep 2025 · 1h from Jan 2014 · 1\.5 MB · Arthara</);
  const yahoo = section({ intradayStore: { available: true, refusal: null, stocks: 12, firstDay: 20250102, firstDays: { '5m': 20250102, '1h': null }, bytes: 512 * 1024, source: 'yahoo' } });
  expect(yahoo).toMatch(/data-testid="intraday-store-summary"[^>]*>12 stocks · 5m from Jan 2025 · 512 KB · Yahoo Finance</);
  expect(section({ intradayStore: { available: true, refusal: null, stocks: 0, firstDay: null, firstDays: { '5m': null, '1h': null }, bytes: 0, source: null } }))
    .not.toContain('data-testid="intraday-store-summary"');
});

it('the stopped note shows after an aborted fill', () => {
  const run = { ended: 'aborted' as const, source: 'arthara' as const, series: 2, stored: 5, failed: 5, message: 'HTTP 403', at: 123 };
  const html = section({ intradayStore: { available: true, refusal: null, lastRun: run } });
  expect(html).toContain('Last fill stopped: HTTP 403');
  expect(section({ intradayStore: { available: true, refusal: null, lastRun: { ...run, ended: 'done', message: null } } }))
    .not.toContain('Last fill stopped:');
  expect(section({ intradayStore: { available: true, refusal: null, lastRun: { ...run, message: null } } }))
    .not.toContain('Last fill stopped:');
  expect(section({ intradayStore: { available: true, refusal: null, lastRun: run } }, storeStatus({ running: true, done: 10, total: 20, startedAt: null })))
    .not.toContain('Last fill stopped:');
});

it('clicking the switch calls setIntradayStore(true)', async () => {
  vi.resetModules();
  apiMock.setIntradayStore.mockResolvedValue(view());
  let reads = 0;
  let slots: unknown[] = [];
  vi.doMock('react', () => ({
    useState(init: unknown) {
      const i = reads++;
      if (slots.length <= i) slots[i] = typeof init === 'function' ? (init as () => unknown)() : init;
      return [slots[i], (next: unknown) => { slots[i] = typeof next === 'function' ? (next as (old: unknown) => unknown)(slots[i]) : next; }];
    },
    useRef(init: unknown) { const i = reads++; if (slots.length <= i) slots[i] = { current: init }; return slots[i]; },
    useEffect() {},
    __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { recentlyCreatedOwnerStacks: 0 },
  }));
  type El = { type?: unknown; props?: Record<string, unknown> };
  const walk = (node: unknown, out: El[] = []): El[] => {
    if (Array.isArray(node)) { for (const n of node) walk(n, out); return out; }
    if (node === null || typeof node !== 'object') return out;
    const el = node as El;
    if (el.type === undefined || el.props === undefined) return out;
    out.push(el);
    walk(el.props.children, out);
    return out;
  };
  const { DataSection } = await import('../../../src/renderer/settings/DataSection');
  const tree = DataSection({ settings: view({ intradayStore: { available: true, refusal: null } }), status: null, onSettings: () => {} });
  const rowEl = walk(tree).find(el => typeof el.type === 'function' && (el.type as { name?: string }).name === 'IntradayStoreRow');
  expect(rowEl).toBeDefined();
  reads = 0;
  slots = [];
  const row = (rowEl!.type as (p: unknown) => unknown)(rowEl!.props);
  const sw = walk(row).find(el => el.type === 'button' && el.props?.role === 'switch');
  expect(sw).toBeDefined();
  (sw!.props!.onClick as () => void)();
  expect(apiMock.setIntradayStore).toHaveBeenCalledWith(true);
});

it('offers the add-on as a brokers source only while the developer switch is on', () => {
  expect(select(section(), 'extra-source').options.map(o => o[0])).toEqual(['arthara', 'invezgo']);
  const on = section({ artharaAddonEnabled: true, extraSource: 'artharaAddon' });
  expect(select(on, 'extra-source')).toMatchObject({ options: [['arthara', 'Arthara'], ['invezgo', 'Invezgo'], ['artharaAddon', 'Arthara live (add-on)']], value: 'artharaAddon' });
});

it('with the add-on as the brokers source, shows Arthara’s options enabled without a key, costed as included', () => {
  const html = section({ artharaAddonEnabled: true, extraSource: 'artharaAddon', artharaHasKey: false });
  for (const id of ['arthara-brokers-mode', 'arthara-flow-mode', 'arthara-liquid', 'arthara-history']) {
    expect(select(html, id).tag, id).not.toContain('disabled');
  }
  expect(html).toContain('data-testid="arthara-coverage"');
  expect(html).toContain('data-testid="arthara-last-run"');
  expect(html).not.toContain('data-testid="arthara-classification"');
  expect(html).not.toContain('Add the Arthara key under Providers.');
  expect(html).not.toMatch(/data-testid="arthara-estimate">[^<]*request/i);
  expect(html).toMatch(/data-testid="arthara-estimate">Included with the add-on/);
});

it('saves a crypto pick at once, but asks for the data notice of Binance + OKX first', () => {
  expect(cryptoChoice('crypto', false)).toBe('ask');
  expect(cryptoChoice('crypto', true)).toBe('crypto');
  expect(cryptoChoice('eodhd', false)).toBe('eodhd');
  expect(cryptoChoice('', true)).toBeNull();
});

it('offers the data notice when Binance + OKX is picked and its notice is not agreed to', () => {
  const html = section({ cryptoProvider: 'crypto', acceptedNotices: ['yahoo'] });
  expect(html).toMatch(/data-testid="crypto-notice-needed".*?<button[^>]*>Read the data notice</s);
  expect(section({ cryptoProvider: 'crypto', acceptedNotices: ['crypto'] })).not.toContain('crypto-notice-needed');
});
