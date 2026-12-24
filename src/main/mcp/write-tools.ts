// The MCP tools that change things: paper orders, the trade journal, the watchlist, saved screens, price alerts and the sync,
// plus the lists an agent reads before it does. Each goes through the handler the window uses, so the same rules apply.
// `service.ts` refuses the changing ones while the user has them switched off.
import { randomUUID } from 'node:crypto';
import type { ToolArgs } from '../../mcp/tools';
import type { WriteToolName } from '../../mcp/write-tools';
import { MESSAGES, type WireResult } from '../../mcp/wire';
import { ymdToIso } from '../../renderer/format';
import { DEFAULT_COLUMNS_BY_MARKET } from '../../renderer/screener/presets';
import { dayOf, laterKey, minuteKey } from '../../shared/bar-time';
import type { IdxInvoke, OutsideChange, PaperSnapshot } from '../../shared/ipc';
import { WIB_OFFSET_S } from '../../shared/live-feed';
import { marketOf } from '../../shared/markets';
import type { PaperOrder, PaperPosition } from '../../shared/paper';
import { screenMarket, type Screen } from '../../shared/screener';
import { addIdxTradingDays, idxDateOfEpochMs, idxSessionAtEpochMs, isIdxTradingDay } from '../../shared/trading/calendar';
import { getLotSize } from '../../shared/trading/rulebook';
import type { PriceAlert } from '../../shared/alerts';
import { McpError } from './errors';

export type WriteToolDeps = {
  handlers: Pick<IdxInvoke, 'getStatus' | 'listTickers' | 'getSettings' | 'loadChart' | 'getSavedScreens' | 'setSavedScreens' | 'journalGetBooks' | 'journalGetBook'
    | 'paperGetState' | 'paperPlaceOrder' | 'paperModifyOrder' | 'paperCancelOrder' | 'paperUpdateBrackets' | 'paperClosePosition'
    | 'journalUpdateTradeMeta' | 'journalListPlaybooks' | 'setWatchlist' | 'syncNow' | 'listPriceAlerts' | 'createPriceAlert' | 'deletePriceAlert'>;
  now: () => number;
  /** The paper account changed: the open window shows it. */
  paperChanged: (s: PaperSnapshot) => void;
  /** Something else the open window shows changed. */
  changed: (what: OutsideChange) => void;
  warn: (m: string) => void;
};

/** The tag every trade an agent's order opened carries in the journal. */
export const AGENT_TAG = 'AI agent';
/** Minutes after midnight WIB: from here the day's prices may already be older than an order made now. */
const IDX_PRE_OPEN_MINUTE = 8 * 60 + 45;
const DAY_MS = 86_400_000;

const json = (v: unknown): WireResult => ({ text: JSON.stringify(v) });
const invalid = (message: string): McpError => new McpError('invalid_input', message);
const dateText = (key: number): string => ymdToIso(dayOf(key));

/** Runs a handler; what it refuses (a price off its tick, not enough cash) reaches the agent as written. A database fault does not. */
async function asked<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof McpError || !(e instanceof Error) || e.name === 'SqliteError' || e instanceof TypeError) throw e;
    throw invalid(e.message);
  }
}

export function createWriteTools(d: WriteToolDeps): { [N in WriteToolName]: (args: ToolArgs[N]) => Promise<WireResult> } {
  const h = d.handlers;

  /** Sizes in shares or coins: lots are for IDX. */
  function sizeOf(code: string, s: { lots?: number; qty?: number }): number | undefined {
    if (s.lots === undefined) return s.qty;
    if (marketOf(code) !== 'IDX') throw invalid(`${code} does not trade in lots: give qty`);
    return s.lots * getLotSize(idxDateOfEpochMs(d.now()));
  }
  const sizeView = (code: string, qty: number) => (marketOf(code) === 'IDX' ? { qty, lots: qty / getLotSize(idxDateOfEpochMs(d.now())) } : { qty });

  /** The latest price the app has, and up to when prices are old news to an order made now. */
  async function market(code: string): Promise<{ price: number; barTime: number; seenAt: number; priceDate: string }> {
    const { bars } = await asked(() => h.loadChart({ code, tf: 'D', adjusted: false }));
    const last = bars.at(-1);
    if (last === undefined) throw new McpError('no_data', MESSAGES.no_data.replace('{code}', code));
    const nowMs = d.now();
    // IDX before the open: today's bar is all new. Otherwise it may hold prices from before the order, so it does not count.
    const seen = marketOf(code) !== 'IDX' ? Number(new Date(nowMs).toISOString().slice(0, 10).replaceAll('-', ''))
      : idxSessionAtEpochMs(nowMs).minuteOfDay < IDX_PRE_OPEN_MINUTE ? idxDateOfEpochMs(nowMs - DAY_MS)
        : minuteKey(Math.floor(nowMs / 1000), WIB_OFFSET_S);
    return { price: last.c, barTime: last.t, seenAt: laterKey(last.t, seen), priceDate: dateText(last.t) };
  }

  /** The last day an order may fill in, `sessions` IDX sessions from the next one on. */
  function lastSession(sessions: number): number {
    const { date, minuteOfDay } = idxSessionAtEpochMs(d.now());
    const first = isIdxTradingDay(date) && minuteOfDay < IDX_PRE_OPEN_MINUTE ? date : addIdxTradingDays(date, 1);
    return sessions === 1 ? first : addIdxTradingDays(first, sessions - 1);
  }

  const orderView = (o: PaperOrder) => ({
    orderId: o.id, code: o.code, side: o.side, type: o.orderType, ...sizeView(o.code, o.qty), price: o.price, sl: o.sl, tp: o.tp,
    ...(o.targets === undefined ? {} : { targets: o.targets.map(t => ({ price: t.price, ...sizeView(o.code, t.qty) })) }),
    ...(o.stopToEntry ? { stopToEntry: true } : {}),
    ...(o.trigger === undefined ? {} : { condition: o.trigger, conditionMetOn: o.armedAt === undefined ? null : dateText(o.armedAt) }),
    ...(o.cancelIfCloseBelow === undefined ? {} : { cancelIfCloseBelow: o.cancelIfCloseBelow }),
    ...(o.expiresOn === undefined ? {} : { expiresOn: dateText(o.expiresOn) }),
    placedBy: o.origin === 'agent' ? 'AI agent' : 'user',
  });
  const positionView = (p: PaperPosition, marks: Record<string, number>) => ({
    code: p.code, side: p.side, ...sizeView(p.code, p.qty), avgEntry: p.avgEntry, lastPrice: marks[p.code] ?? null, sl: p.sl, tp: p.tp,
    ...(p.targets === undefined ? {} : { targets: p.targets.map(t => ({ price: t.price, ...sizeView(p.code, t.qty) })) }),
    openedAt: dateText(p.openedAt), tradeId: p.tradeId ?? null,
  });

  /** Tells the window, then answers with what the change left of `code`. */
  function paperResult(s: PaperSnapshot, code: string, more: Record<string, unknown> = {}): WireResult {
    d.paperChanged(s);
    return json({
      ...more,
      openOrders: s.state.orders.filter(o => o.code === code).map(orderView),
      position: s.state.positions.filter(p => p.code === code).map(p => positionView(p, s.markPrices))[0] ?? null,
      note: 'Paper trading: simulated money.',
    });
  }

  const alertView = (a: PriceAlert) => ({
    alertId: a.id, code: a.code, when: a.when, price: a.price, note: a.note, createdAt: new Date(a.createdAt).toISOString(),
    fired: a.fired && { at: new Date(a.fired.at).toISOString(), price: a.fired.price },
  });

  async function orderById(id: string): Promise<PaperOrder> {
    const order = (await h.paperGetState()).state.orders.find(o => o.id === id);
    if (order === undefined) throw invalid(`No waiting order '${id}'. Use list_paper_orders.`);
    return order;
  }
  async function positionOn(code: string): Promise<PaperPosition> {
    const pos = (await h.paperGetState()).state.positions.find(p => p.code === code);
    if (pos === undefined) throw invalid(`No open paper position on ${code}. Use list_paper_orders.`);
    return pos;
  }

  /** Screens and the watchlist are stored as whole lists: one change at a time, so two calls never lose each other's. */
  let queue: Promise<unknown> = Promise.resolve();
  function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run, run);
    queue = next.catch(() => {});
    return next;
  }

  return {
    async list_paper_orders() {
      const s = await h.paperGetState();
      return json({
        accounts: Object.values(s.books ?? {}).map(b => ({ bookId: b.id, name: b.name, currency: b.currency, cash: b.summary.availableCash, equity: b.summary.equity })),
        openOrders: s.state.orders.map(orderView),
        positions: s.state.positions.map(p => positionView(p, s.markPrices)),
        note: 'Paper trading: simulated money.',
      });
    },

    place_paper_order: a => oneAtATime(async () => {
      const { code } = a;
      const qty = sizeOf(code, a) as number;
      if (a.expiresInSessions !== undefined && marketOf(code) !== 'IDX') throw invalid('expiresInSessions is for IDX: give expiresOn');
      const m = await market(code);
      const price = a.price ?? m.price;
      if (a.allowDuplicate !== true) {
        const { state } = await h.paperGetState();
        const same = state.orders.find(o => o.code === code && o.side === a.side && o.orderType === a.type && o.price === price && o.qty === qty);
        if (same !== undefined) throw invalid(`The same order is already open (${same.id}). Pass allowDuplicate: true to place another.`);
        const held = state.positions.find(p => p.code === code);
        if (a.type === 'market' && held !== undefined && (held.side === 'long') === (a.side === 'buy')) {
          throw invalid(`There is already an open ${held.side} position of ${held.qty} on ${code}. Pass allowDuplicate: true to add to it.`);
        }
      }
      const s = await asked(() => h.paperPlaceOrder({
        code, side: a.side, orderType: a.type, qty, price, currentPrice: m.price, barTime: m.barTime, seenAt: m.seenAt,
        sl: a.sl ?? null, tp: a.tp ?? null,
        ...(a.targets === undefined ? {} : { targets: a.targets.map(t => ({ price: t.price, qty: sizeOf(code, t) as number })) }),
        ...(a.stopToEntry === undefined ? {} : { stopToEntry: a.stopToEntry }),
        ...(a.condition === undefined ? {} : {
          trigger: a.condition.kind === 'reversal-up' ? { kind: a.condition.kind } : { kind: a.condition.kind, price: a.condition.price as number },
        }),
        ...(a.cancelIfCloseBelow === undefined ? {} : { cancelIfCloseBelow: a.cancelIfCloseBelow }),
        ...(a.expiresOn !== undefined ? { expiresOn: Number(a.expiresOn.replaceAll('-', '')) }
          : a.expiresInSessions !== undefined ? { expiresOn: lastSession(a.expiresInSessions) } : {}),
        tags: [...new Set([AGENT_TAG, ...(a.tags ?? [])])],
        ...(a.note === undefined ? {} : { note: a.note }),
        origin: 'agent',
      }));
      return paperResult(s, code, {
        placed: a.type === 'market' ? `filled at ${price}, the latest price Chartwizard has (${m.priceDate})` : 'waiting',
        latestPrice: m.price, latestPriceDate: m.priceDate,
      });
    }),

    async modify_paper_order(a) {
      const order = await orderById(a.orderId);
      const m = await market(order.code);
      const qty = sizeOf(order.code, a);
      const s = await asked(() => h.paperModifyOrder({
        id: a.orderId, seenAt: m.seenAt, currentPrice: m.price,
        ...(a.price === undefined ? {} : { price: a.price }), ...(qty === undefined ? {} : { qty }),
        ...(a.sl === undefined ? {} : { sl: a.sl }), ...(a.tp === undefined ? {} : { tp: a.tp }),
      }));
      return paperResult(s, order.code);
    },

    async cancel_paper_order(a) {
      const order = await orderById(a.orderId);
      return paperResult(await asked(() => h.paperCancelOrder(a.orderId)), order.code, { cancelled: a.orderId });
    },

    async update_paper_brackets(a) {
      const pos = await positionOn(a.code);
      const m = await market(a.code);
      const s = await asked(() => h.paperUpdateBrackets({
        code: a.code, sl: a.sl === undefined ? pos.sl : a.sl, tp: a.tp === undefined ? pos.tp : a.tp, seenAt: m.seenAt, currentPrice: m.price,
      }));
      return paperResult(s, a.code);
    },

    async close_paper_position(a) {
      const pos = await positionOn(a.code);
      const m = await market(a.code);
      const qty = sizeOf(a.code, a);
      if (qty !== undefined && qty > pos.qty) throw invalid(`The position is ${pos.qty}, less than ${qty}.`);
      const s = await asked(() => h.paperClosePosition({
        code: a.code, price: m.price, barTime: laterKey(m.barTime, pos.openedAt), ...(qty === undefined ? {} : { qty }),
      }));
      return paperResult(s, a.code, { closedAt: m.price, latestPriceDate: m.priceDate });
    },

    async update_trade_journal({ bookId, tradeId, ...patch }) {
      const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      if (Object.keys(given).length === 0) throw invalid('Give at least one field to change.');
      let book = bookId;
      if (book === undefined) {
        for (const b of await h.journalGetBooks()) {
          const { analytics } = await h.journalGetBook({ bookId: b.id, timeframe: 'all' });
          if (analytics.trades.some(t => t.id === tradeId) || analytics.openPositions.some(p => p.tradeId === tradeId)) {
            book = b.id;
            break;
          }
        }
      }
      if (book === undefined) throw new McpError('no_data', `Trade '${tradeId}' was not found in any paper book.`);
      const target = book;
      return json({ meta: await asked(() => h.journalUpdateTradeMeta({ bookId: target, tradeId, patch: given })) });
    },

    async list_playbooks() {
      return json((await h.journalListPlaybooks()).map(p => ({
        id: p.id, name: p.name, description: p.description, version: p.version, checklist: p.checklist,
      })));
    },

    update_watchlist: a => oneAtATime(async () => {
      const add = a.add.map(c => c.toUpperCase());
      const remove = new Set(a.remove.map(c => c.toUpperCase()));
      const known = new Set((await h.listTickers()).map(t => t.code));
      const unknown = add.filter(c => !known.has(c));
      if (unknown.length > 0) throw invalid(`Unknown codes: ${unknown.join(', ')}. Use list_tickers.`);
      const both = add.filter(c => remove.has(c));
      if (both.length > 0) throw invalid(`${both.join(', ')} is in both add and remove.`);
      const before = (await h.getSettings()).watchlist;
      const { watchlist } = await asked(() => h.setWatchlist([...before.filter(c => !remove.has(c)), ...add.filter(c => !before.includes(c))]));
      d.changed('watchlist');
      return json({ watchlist });
    }),

    save_screen: a => oneAtATime(async () => {
      const mkt = a.market ?? 'IDX';
      const saved = await h.getSavedScreens();
      const same = saved.find(s => screenMarket(s) === mkt && s.name.toLowerCase() === a.name.toLowerCase());
      if (same !== undefined && !a.replace) throw invalid(`A screen named '${same.name}' exists. Pass replace: true to overwrite it, or pick another name.`);
      const screen: Screen = {
        id: same?.id ?? randomUUID(), name: a.name, description: a.description, filters: a.filters, sort: a.sort,
        columns: a.columns ?? [...DEFAULT_COLUMNS_BY_MARKET[mkt]], ...(mkt === 'IDX' ? {} : { market: mkt }),
      };
      await asked(() => h.setSavedScreens(same === undefined ? [...saved, screen] : saved.map(s => (s.id === same.id ? screen : s))));
      d.changed('screens');
      return json({ screen: screen.id, name: screen.name, replaced: same !== undefined });
    }),

    async sync_now() {
      if ((await h.getStatus()).sync.running) return json({ started: false, reason: 'A sync is already running. Follow it with get_status.' });
      h.syncNow().catch((e: unknown) => d.warn(`the sync an AI agent started failed: ${e instanceof Error ? e.message : String(e)}`));
      return json({ started: true, next: 'Follow it with get_status: lastRun shows how it ended.' });
    },

    async list_price_alerts() {
      return json((await h.listPriceAlerts()).map(alertView));
    },

    async create_price_alert(a) {
      const all = await asked(() => h.createPriceAlert(a));
      const made = all.find(x => x.fired === null && x.code === a.code && x.when === a.when && x.price === a.price);
      return json(made === undefined ? null : alertView(made));
    },

    async delete_price_alert(a) {
      return json((await asked(() => h.deletePriceAlert(a.alertId))).map(alertView));
    },
  };
}
