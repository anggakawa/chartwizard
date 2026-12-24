// The MCP tools that change things, over the app's real handlers and an in-memory database: the three paper trades of 24 Dec 2026
// (SGER, RAJA, AKRA), what is refused, and price alerts.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPriceAlerts, type PriceAlerts } from '../../../src/main/alerts';
import { upsertBars } from '../../../src/main/db/bars';
import { createHandlers, type HandlerDeps } from '../../../src/main/ipc/handlers';
import type { McpError } from '../../../src/main/mcp/errors';
import { createMcpService, type McpService } from '../../../src/main/mcp/service';
import { journalDbFor } from '../../../src/main/trading/context';
import { evaluateOpenPaperTickers } from '../../../src/main/trading/service';
import type { PriceAlert } from '../../../src/shared/alerts';
import type { LiveTickerQuote } from '../../../src/shared/live-feed';
import type { ToolName } from '../../../src/mcp/tools';
import { makeAppEnv, type AppEnv } from '../../helpers/app-env';
import { seedTickers } from '../../helpers/app-db';
import { fakeSafe } from '../../helpers/fake-safe';

const bar = (t: number, o: number, h: number, l: number, c: number) => ({ t, o, h, l, c, v: 1e6 });
/** Evening of 24 December 2026, WIB; the newest data is of the 22nd. */
const EVENING = Date.parse('2026-12-24T12:00:00Z');

let env: AppEnv;
let now: number;
let service: McpService;
let handlers: ReturnType<typeof createHandlers>;
let alerts: PriceAlerts;
let fired: PriceAlert[];
const paperChanged = vi.fn();
const changed = vi.fn();
let canWrite: boolean;

beforeEach(() => {
  env = makeAppEnv();
  now = EVENING;
  canWrite = true;
  fired = [];
  paperChanged.mockClear();
  changed.mockClear();
  seedTickers(env.db, {
    SGER: [bar(20261221, 590, 600, 585, 595), bar(20261222, 595, 605, 590, 600)],
    RAJA: [bar(20261221, 480, 490, 460, 470), bar(20261222, 464, 496, 460, 462)],
    AKRA: [bar(20261221, 1200, 1205, 1185, 1195), bar(20261222, 1195, 1200, 1165, 1175)],
  });
  alerts = createPriceAlerts({ db: env.db, now: () => now, fire: a => fired.push(a), changed: () => changed('alerts') });
  handlers = createHandlers({
    db: env.db, ax: env.ax, ctrl: env.ctrl, worker: env.worker, dialogs: {} as HandlerDeps['dialogs'], safe: fakeSafe, appVersion: '0.1.0', noticesFile: '',
    log: env.deps.log, now: () => new Date(now), restart: () => {}, license: { isPro: () => false } as HandlerDeps['license'], addon: { view: () => ({ enabled: false }) } as HandlerDeps['addon'],
    update: {} as HandlerDeps['update'], mcp: {} as HandlerDeps['mcp'], alerts,
  } as HandlerDeps);
  service = createMcpService({
    handlers, isPro: () => false, canWrite: () => canWrite, now: () => now, paperChanged, changed, warn: () => {},
    render: async () => '', runStrategy: async () => null,
  });
});
afterEach(async () => {
  await env.ctrl.whenIdle();
  env.cleanup();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (tool: ToolName, args: unknown = {}): Promise<any> => JSON.parse((await service.call(tool, args)).text);
const refusal = async (tool: ToolName, args: unknown): Promise<string> => {
  try { await service.call(tool, args); } catch (e) { return `${(e as McpError).code}: ${(e as Error).message}`; }
  throw new Error('was not refused');
};
/** A session's bar arrives with the evening sync. */
function session(code: string, b: ReturnType<typeof bar>): void {
  upsertBars(env.db, [{ code, date: b.t, open: b.o, high: b.h, low: b.l, close: b.c, adjClose: b.c, volume: b.v, suspect: false }]);
  now = Date.parse(`${String(b.t).replace(/(....)(..)(..)/, '$1-$2-$3')}T11:00:00Z`);
  evaluateOpenPaperTickers({ marketDb: env.db, journalDb: journalDbFor(env.db) }, now);
}

const SGER = { code: 'SGER', side: 'buy', type: 'limit', lots: 125, price: 580, sl: 540, tp: 700, expiresInSessions: 10, note: 'Swing plan' };
const RAJA = {
  code: 'RAJA', side: 'buy', type: 'limit', lots: 108, price: 436, sl: 390, stopToEntry: true, expiresInSessions: 10,
  targets: [{ price: 535, lots: 54 }, { price: 585, lots: 54 }],
};
const AKRA = { code: 'AKRA', side: 'buy', type: 'limit', lots: 100, price: 1185, sl: 1135, tp: 1300, condition: { kind: 'reversal-up' }, cancelIfCloseBelow: 1155, expiresInSessions: 10 };

it('places the three planned trades, marked as the agent\'s, and tells the window', async () => {
  const s = await call('place_paper_order', SGER);
  expect(s).toMatchObject({ placed: 'waiting', latestPrice: 600, latestPriceDate: '2026-12-22' });
  expect(s.openOrders).toEqual([expect.objectContaining({ code: 'SGER', lots: 125, qty: 12_500, price: 580, sl: 540, tp: 700, placedBy: 'AI agent' })]);
  await call('place_paper_order', RAJA);
  await call('place_paper_order', AKRA);
  expect(paperChanged).toHaveBeenCalledTimes(3);
  const { openOrders, accounts } = await call('list_paper_orders');
  expect(openOrders).toHaveLength(3);
  expect(openOrders[1]).toMatchObject({ targets: [{ price: 535, lots: 54 }, { price: 585, lots: 54 }], stopToEntry: true });
  expect(openOrders[2]).toMatchObject({ condition: { kind: 'reversal-up' }, conditionMetOn: null, cancelIfCloseBelow: 1155 });
  expect(accounts.map((a: { currency: string }) => a.currency).sort()).toEqual(['IDR', 'USD']);
});

it('counts the expiry from the next session: today before the open, else the next trading day', async () => {
  const expiry = async (at: string, sessions: number) => {
    now = Date.parse(at);
    const r = await call('place_paper_order', { ...SGER, price: 575 - sessions * 5, sl: 500, expiresInSessions: sessions });
    return r.openOrders.at(-1).expiresOn;
  };
  expect(await expiry('2026-12-28T00:30:00Z', 1)).toBe('2026-12-28'); // 07:30 WIB
  expect(await expiry('2026-12-28T03:00:00Z', 2)).toBe('2026-12-30'); // 10:00 WIB: the 29th, then the 30th
});

it('a filled order carries its tag and note into the trade journal', async () => {
  await call('place_paper_order', { ...SGER, tags: ['breakout'] });
  session('SGER', bar(20261223, 575, 585, 570, 580)); // before the order was made: never fills it
  expect((await call('list_paper_orders')).positions).toEqual([]);
  session('SGER', bar(20261228, 590, 592, 578, 585));
  const { positions } = await call('list_paper_orders');
  expect(positions).toEqual([expect.objectContaining({ code: 'SGER', lots: 125, avgEntry: 580 })]);
  session('SGER', bar(20261229, 650, 710, 645, 700));
  const [trade] = (await call('search_trades')).rows;
  expect(trade).toMatchObject({ code: 'SGER', avgExit: 700, tags: ['AI agent', 'breakout'] });
  const { trade: full } = await call('get_trade_context', { tradeId: trade.id });
  expect(full.meta.notes).toBe('Swing plan');
  expect((await call('update_trade_journal', { tradeId: trade.id, setup: 'Pullback', reviewStatus: 'reviewed' })).meta)
    .toMatchObject({ setup: 'Pullback', notes: 'Swing plan', reviewStatus: 'reviewed' });
});

it('refuses the same order twice unless told to, also when both calls arrive together', async () => {
  const [a, b] = await Promise.allSettled([call('place_paper_order', SGER), call('place_paper_order', SGER)]);
  expect([a.status, b.status]).toEqual(['fulfilled', 'rejected']);
  expect(await refusal('place_paper_order', SGER)).toContain('The same order is already open');
  expect((await call('place_paper_order', { ...SGER, allowDuplicate: true })).openOrders).toHaveLength(2);
  await call('place_paper_order', { code: 'RAJA', side: 'buy', type: 'market', lots: 1 });
  expect(await refusal('place_paper_order', { code: 'RAJA', side: 'buy', type: 'market', lots: 1 })).toContain('already an open long position');
});

it('passes on what the trading engine refuses, in its words', async () => {
  expect(await refusal('place_paper_order', { ...SGER, price: 583 })).toMatch(/^invalid_input: .*tick/);
  expect(await refusal('place_paper_order', { ...SGER, lots: 1_000_000 })).toMatch(/^invalid_input: .*cash/i);
  expect(await refusal('place_paper_order', { ...SGER, code: 'ZZZZ' })).toContain('ZZZZ');
  expect(await refusal('cancel_paper_order', { orderId: 'nope' })).toContain("No waiting order 'nope'");
});

it('modifies, cancels, moves a stop and closes part of a position', async () => {
  const { openOrders: [order] } = await call('place_paper_order', SGER);
  expect((await call('modify_paper_order', { orderId: order.orderId, price: 570 })).openOrders[0]).toMatchObject({ price: 570, sl: 540, tp: 700, lots: 125 });
  expect((await call('cancel_paper_order', { orderId: order.orderId })).openOrders).toEqual([]);
  expect((await call('place_paper_order', { code: 'SGER', side: 'buy', type: 'market', lots: 10, sl: 540, tp: 700 })).placed).toContain('filled at 600');
  expect((await call('update_paper_brackets', { code: 'SGER', sl: 550 })).position).toMatchObject({ sl: 550, tp: 700 });
  expect(await refusal('close_paper_position', { code: 'SGER', lots: 11 })).toContain('less than');
});

it('is refused while changes are off, but still lists', async () => {
  canWrite = false;
  expect(await refusal('place_paper_order', SGER)).toMatch(/^write_off: /);
  expect((await call('list_paper_orders')).openOrders).toEqual([]);
});

it('adds to and takes from the watchlist without losing codes, also when two calls arrive together', async () => {
  await handlers.setWatchlist(['SGER']);
  await Promise.all([call('update_watchlist', { add: ['RAJA'] }), call('update_watchlist', { add: ['AKRA'], remove: ['SGER'] })]);
  expect((await call('get_watchlist')).sort()).toEqual(['AKRA', 'RAJA']);
  expect(changed).toHaveBeenCalledWith('watchlist');
  expect(await refusal('update_watchlist', { add: ['ZZZZ'] })).toContain('Unknown codes: ZZZZ');
});

it('saves a screen beside the user\'s own, and overwrites one only when told to', async () => {
  const screen = { name: 'Swing', filters: [{ metric: 'price', op: 'gt', value: 100 }] };
  const first = await call('save_screen', screen);
  expect(await refusal('save_screen', { ...screen, name: 'swing' })).toContain('replace: true');
  expect(await call('save_screen', { ...screen, description: 'v2', replace: true })).toEqual({ screen: first.screen, name: 'Swing', replaced: true });
  expect(await handlers.getSavedScreens()).toEqual([expect.objectContaining({ id: first.screen, description: 'v2' })]);
});

it('an alert fires once, on the next bar that reaches it or on a live quote', async () => {
  const a = await call('create_price_alert', { code: 'SGER', when: 'above', price: 650, note: 'target near' });
  expect(await call('create_price_alert', { code: 'SGER', when: 'above', price: 650 })).toEqual(a);
  expect(await refusal('create_price_alert', { code: 'SGER', when: 'above', price: 590 })).toContain('already above 590');
  await call('create_price_alert', { code: 'RAJA', when: 'below', price: 436 });
  expect(alerts.codes()).toEqual(['RAJA', 'SGER']);

  // The day it was made: only the close counts, as the high may be from before.
  session('SGER', bar(20261224, 600, 660, 600, 640));
  alerts.swept();
  expect(fired).toEqual([]);
  session('SGER', bar(20261228, 640, 655, 630, 635));
  alerts.swept();
  alerts.swept();
  expect(fired.map(f => [f.code, f.fired?.price])).toEqual([['SGER', 655]]);

  now = Date.parse('2026-12-29T03:00:00Z');
  const quote = { code: 'RAJA', date: 20261229, asOf: now / 1000, lastPrice: 434 } as LiveTickerQuote;
  alerts.quotes([quote]);
  alerts.quotes([quote]);
  expect(fired.map(f => f.code)).toEqual(['SGER', 'RAJA']);
  expect(await call('delete_price_alert', { alertId: a.alertId })).toHaveLength(1);
});
