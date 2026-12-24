// The tools that manage the paper account, the journal, the watchlist, saved screens, price alerts and the sync: their
// arguments and descriptions. Part of `tools.ts`, and like it free of `electron` and main-process imports.
import { z } from 'zod';
import { CODE_PATTERN } from '../shared/codes';
import { MARKETS, type Market } from '../shared/markets';
import { METRIC_KEYS, parseRule, type ScreenFilter } from '../shared/screener';
import { JOURNAL_PROCESS_GRADES } from '../shared/trading/journal-types';

const codeText = 'must be a ticker code such as BBCA or AAPL.US';
const code = z.string({ error: codeText }).regex(CODE_PATTERN, codeText);
const price = z.number({ error: 'must be a price above 0' }).positive('must be a price above 0');
const lots = z.int({ error: 'must be a whole number of lots' }).positive('must be a whole number of lots').optional()
  .describe('How many lots (IDX only; 1 lot is 100 shares)');
const qty = z.number({ error: 'must be above 0' }).positive('must be above 0').optional()
  .describe('How many shares or coins, instead of lots');
const id = (what: string) => z.string({ error: `must be ${what}` }).min(1, `must be ${what}`).max(128, `must be ${what}`);
const text = (max: number) => z.string({ error: 'must be text' }).max(max, `must be at most ${max} characters`);
const isoDate = z.string({ error: 'must be a date as YYYY-MM-DD' }).regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date as YYYY-MM-DD');
const list = (max: number) => z.array(text(40), { error: 'must be a list of text' }).max(max, `must have at most ${max} entries`).optional();
const rule = z.unknown().refine(v => parseRule(v) !== null, 'must be a valid rule, as run_screen takes them') as z.ZodType<ScreenFilter>;
const metricKey = z.enum(METRIC_KEYS, { error: 'must be a metric key (see list_screens)' });

const oneSize = (v: { lots?: number; qty?: number }) => (v.lots === undefined) !== (v.qty === undefined);
const upToOneSize = (v: { lots?: number; qty?: number }) => v.lots === undefined || v.qty === undefined;
const ONE_SIZE = 'give lots or qty, exactly one';
const UP_TO_ONE_SIZE = 'give lots or qty, not both';

export const WRITE_SCHEMAS = {
  list_paper_orders: z.object({}),
  place_paper_order: z.object({
    code,
    side: z.enum(['buy', 'sell'], { error: 'must be buy or sell' }),
    type: z.enum(['market', 'limit', 'stop'], { error: 'must be market, limit or stop' })
      .describe('market fills at once at the latest price Chartwizard has; limit and stop wait for their price'),
    lots, qty,
    price: price.optional().describe('The limit or stop price; not for a market order'),
    sl: price.optional().describe('Stop loss'),
    tp: price.optional().describe('Take profit for the whole position; use targets instead to leave in steps'),
    targets: z.array(z.object({ price, lots, qty }, { error: 'must be { price, lots }' }).refine(oneSize, { error: ONE_SIZE }), { error: 'must be a list' })
      .min(2, 'must have 2 to 5 entries').max(5, 'must have 2 to 5 entries').optional()
      .describe('Staged targets of a buy, prices rising; their sizes add up to the order\'s size'),
    stopToEntry: z.boolean({ error: 'must be true or false' }).optional()
      .describe('With targets: once the first one fills, move the stop to the entry price, from the next bar on'),
    condition: z.object({
      kind: z.enum(['reversal-up', 'close-above', 'close-below'], { error: 'must be reversal-up, close-above or close-below' }),
      price: price.optional(),
    }, { error: 'must be { kind, price? }' }).refine(v => (v.kind === 'reversal-up') === (v.price === undefined), { error: 'price goes with close-above and close-below only' }).optional()
      .describe('The order waits until a finished daily bar, after today, meets this, and may fill from the next session: reversal-up is a close above '
        + 'the bar\'s open and above the previous close; close-above and close-below compare the close with price'),
    cancelIfCloseBelow: price.optional().describe('Cancel the order when a finished daily bar closes below this before it fills'),
    expiresInSessions: z.int({ error: 'must be 1–250' }).min(1, 'must be 1–250').max(250, 'must be 1–250').optional()
      .describe('IDX only: how many sessions the order may fill in, counting the next one as 1. Left out, it waits until cancelled'),
    expiresOn: isoDate.optional().describe('The last day the order may fill, instead of expiresInSessions'),
    tags: list(9),
    note: text(500).optional().describe('A journal note for the trade'),
    allowDuplicate: z.boolean({ error: 'must be true or false' }).optional()
      .describe('Place it even though the same order is already open, or a market order would add to an open position'),
  }).refine(oneSize, { error: ONE_SIZE })
    .refine(v => (v.type === 'market') === (v.price === undefined), { error: 'price is needed for a limit or stop order, and not for a market order' })
    .refine(v => v.tp === undefined || v.targets === undefined, { error: 'give tp or targets, not both' })
    .refine(v => v.expiresOn === undefined || v.expiresInSessions === undefined, { error: 'give expiresOn or expiresInSessions, not both' }),
  modify_paper_order: z.object({
    orderId: id('an order id'),
    price: price.optional(), lots, qty,
    sl: price.nullable().optional().describe('The new stop loss; null removes it, left out keeps it'),
    tp: price.nullable().optional().describe('The new take profit; null removes it, left out keeps it. It replaces staged targets'),
  }).refine(upToOneSize, { error: UP_TO_ONE_SIZE }),
  cancel_paper_order: z.object({ orderId: id('an order id') }),
  update_paper_brackets: z.object({
    code,
    sl: price.nullable().optional().describe('The new stop loss; null removes it, left out keeps it'),
    tp: price.nullable().optional().describe('The new take profit; null removes it, left out keeps it. It replaces staged targets'),
  }).refine(v => v.sl !== undefined || v.tp !== undefined, { error: 'give sl, tp or both' }),
  close_paper_position: z.object({ code, lots, qty }).refine(upToOneSize, { error: UP_TO_ONE_SIZE }),
  update_trade_journal: z.object({
    bookId: id('a book id').optional().describe('Left out, every paper book is searched for the trade'),
    tradeId: id('a trade id'),
    setup: text(80).nullable().optional(),
    thesis: text(4000).optional(),
    notes: text(4000).optional(),
    tags: list(10), mistakes: list(10), emotions: list(10),
    confidence: z.int({ error: 'must be 1–5' }).min(1, 'must be 1–5').max(5, 'must be 1–5').nullable().optional(),
    followedPlan: z.boolean({ error: 'must be true, false or null' }).nullable().optional(),
    processGrade: z.enum(JOURNAL_PROCESS_GRADES, { error: 'must be A, B, C or D' }).nullable().optional(),
    reviewStatus: z.enum(['unreviewed', 'reviewed'], { error: 'must be unreviewed or reviewed' }).optional(),
  }),
  list_playbooks: z.object({}),
  update_watchlist: z.object({
    add: z.array(code, { error: 'must be a list of codes' }).max(100, 'must have at most 100 entries').default([]),
    remove: z.array(code, { error: 'must be a list of codes' }).max(100, 'must have at most 100 entries').default([]),
  }).refine(v => v.add.length + v.remove.length > 0, { error: 'give add, remove or both' }),
  save_screen: z.object({
    name: text(200).trim().min(1, 'must not be empty'),
    description: text(200).default(''),
    market: z.enum(MARKETS as [Market, ...Market[]], { error: `must be one of ${MARKETS.join(', ')}` }).optional().describe('IDX (default), US or CC'),
    filters: z.array(rule, { error: 'must be a list of rules' }).min(1, 'must have at least 1 rule').max(30, 'must have at most 30 rules')
      .describe('Rules as run_screen takes them'),
    sort: z.object({
      key: z.enum([...METRIC_KEYS, 'code'], { error: 'must be code or a metric key (see list_screens)' }),
      dir: z.enum(['asc', 'desc'], { error: 'must be asc or desc' }),
    }, { error: 'must be { key, dir }' }).default({ key: 'code', dir: 'asc' }),
    columns: z.array(metricKey, { error: 'must be a list of metric keys' }).optional(),
    replace: z.boolean({ error: 'must be true or false' }).default(false).describe('Overwrite the user\'s screen of the same name'),
  }),
  sync_now: z.object({}),
  list_price_alerts: z.object({}),
  create_price_alert: z.object({
    code,
    when: z.enum(['above', 'below'], { error: 'must be above or below' }).describe('above: the price reaches it from below; below: from above'),
    price,
    note: text(200).default('').describe('Shown in the notification'),
  }),
  delete_price_alert: z.object({ alertId: id('an alert id') }),
} satisfies Record<string, z.ZodObject>;

export type WriteToolName = keyof typeof WRITE_SCHEMAS;

const CHANGES = 'CHANGES THE APP, so the user must have switched on changes by AI agents. ';
const SIMULATED = 'Paper trading only: simulated money, never a real order. ';

export const WRITE_DESCRIPTIONS: Record<WriteToolName, string> = {
  list_paper_orders: 'The user\'s active paper accounts (cash and equity), waiting orders with their id, condition, expiry and staged targets, and open positions. '
    + `${SIMULATED}Use it before changing anything, and after a call that got no answer.`,
  place_paper_order: `${CHANGES}Places an order in the user's active paper account (IDR for IDX, USD for US and CC). ${SIMULATED}`
    + 'It can wait for a daily candle (condition), leave in steps (targets), and expire. Chartwizard checks lots, price ticks, ARA/ARB limits and cash, and marks '
    + 'the order as placed by an AI agent. Orders fill on daily bars after a sync, or on live quotes where the user has them. An order that would open beyond its '
    + 'stop or target is cancelled. Place only what the user asked for, and tell them what was placed.',
  modify_paper_order: `${CHANGES}Changes the price, size, stop or target of a waiting paper order. ${SIMULATED}`,
  cancel_paper_order: `${CHANGES}Cancels a waiting paper order. ${SIMULATED}`,
  update_paper_brackets: `${CHANGES}Changes the stop loss or take profit of an open paper position. ${SIMULATED}`,
  close_paper_position: `${CHANGES}Closes a paper position, or part of it with lots or qty, at the latest price Chartwizard has. It cannot be undone. ${SIMULATED}`,
  update_trade_journal: `${CHANGES}Fills in the journal of one paper trade: setup, thesis, notes, tags, mistakes, emotions, confidence, grade, review status. `
    + 'A field left out keeps its value; one given replaces it, so read get_trade_context first and keep what the user wrote.',
  list_playbooks: 'The user\'s trading playbooks: name, description and checklist. Use it to follow the user\'s own rules for a setup.',
  update_watchlist: `${CHANGES}Adds codes to the user's watchlist or takes codes off it; the others stay.`,
  save_screen: `${CHANGES}Saves a screen to the user's Screener. Try the rules with run_screen first.`,
  sync_now: `${CHANGES}Starts downloading the newest market data and returns at once. Follow it with get_status until the sync is over; waiting paper orders and alerts are checked then.`,
  list_price_alerts: 'The user\'s price alerts, waiting and fired.',
  create_price_alert: `${CHANGES}Adds a price alert. It fires once, as a notification on the user's computer, from a live quote or, without one, from the next daily bar.`,
  delete_price_alert: `${CHANGES}Deletes a price alert.`,
};

/** The tools above that only read; the others need the user's leave to change things. */
export const READ_ONLY_HERE: readonly WriteToolName[] = ['list_paper_orders', 'list_playbooks', 'list_price_alerts'];
