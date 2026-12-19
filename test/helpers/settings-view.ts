// A whole SettingsView for the Settings tests: both keys saved, Invezgo the extra source, order flow and broker summary on.
import type { ArtharaView } from '../../src/shared/arthara';
import type { FundamentalsView } from '../../src/shared/fundamentals';
import type { IntradaySource } from '../../src/shared/intraday';
import type { ExtraSource, InvezgoAccount, InvezgoMode, InvezgoView } from '../../src/shared/invezgo';
import type { SettingsView } from '../../src/shared/ipc';
import type { OrderflowLiquidCount, OrderflowMode, OrderflowSource, OrderflowView } from '../../src/shared/orderflow';
import type { ProviderId } from '../../src/shared/providers';

export type ViewOver = {
  provider?: ProviderId; hasToken?: boolean; tokenMask?: string | null; acceptedNotices?: ProviderId[]; cryptoProvider?: ProviderId | '';
  extraSource?: ExtraSource; artharaAddonEnabled?: boolean; intradaySource?: IntradaySource; flowEnabled?: boolean;
  /** `null` leaves the part out, as an install without it does. */
  arthara?: null; invezgo?: null; orderflow?: null;
  artharaHasKey?: boolean; invezgoHasKey?: boolean;
  /** `null`: the Arthara account was not read yet. */
  artharaAccount?: null; artharaFinancialsRemaining?: number;
  fundamentals?: FundamentalsView | null;
  invezgoMode?: InvezgoMode; invezgoAccount?: null; invezgoRemaining?: number;
  orderflowMode?: OrderflowMode; orderflowLiquidCount?: OrderflowLiquidCount; orderflowStored?: number; orderflowSource?: OrderflowSource;
  intradayStore?: Partial<SettingsView['intradayStore']>;
};

export function settingsView(over: ViewOver = {}): SettingsView {
  const artharaHasKey = over.artharaHasKey ?? true;
  const arthara: ArtharaView = {
    hasKey: artharaHasKey, keyMask: artharaHasKey ? '••••••••c1b2' : null, noticeAccepted: artharaHasKey,
    settings: { brokersMode: 'open', flowMode: 'weekly', liquidMin: 1e9, history: 60, reserve: 500 },
    universe: 700, liquid: 240,
    estimates: { off: 0, open: 300, weekly: 1200, liquidDaily: 2500, daily: 13000 },
    brokers: { stocks: 12, current: 10, through: 20261119, historyLeft: 0 },
    flow: { stocks: 12, current: 10, through: 20261119 },
    account: artharaHasKey && over.artharaAccount !== null ? {
      plan: 'Investor', batchMax: 3, historyYears: 5, market: { limit: 7500, remaining: 4000 },
      financials: { limit: 2000, remaining: over.artharaFinancialsRemaining ?? 1000 }, macro: { limit: 1000, remaining: 1000 }, resetsAt: '2026-12-20T00:00:00+07:00',
    } : null,
    lastAttempt: null, classificationAt: null,
  };
  const invezgoHasKey = over.invezgoHasKey ?? true;
  const account: InvezgoAccount = {
    plan: 'ADVANCE', limit: 50000, remaining: over.invezgoRemaining ?? 10000, blocked: false, resetsAt: '2026-12-20T08:07:18.798Z',
  };
  const invezgo: InvezgoView = {
    hasKey: invezgoHasKey, keyMask: invezgoHasKey ? '••••••••_key' : null, noticeAccepted: invezgoHasKey,
    settings: { mode: over.invezgoMode ?? 'daily', history: 20, reserve: 2000 },
    brokers: 95, perSession: 190, monthly: 3990, historyCost: { 20: 3800, 60: 11400, 250: 47500, 480: 91200 },
    stored: { sessions: 17, through: 20261119, missing: 3 },
    account: !invezgoHasKey || over.invezgoAccount === null ? null : account,
    lastAttempt: null,
  };
  const stored = over.orderflowStored ?? 120;
  const orderflow: OrderflowView = {
    settings: { mode: over.orderflowMode ?? 'daily', liquidCount: over.orderflowLiquidCount ?? 150 },
    source: over.orderflowSource ?? 'invezgo',
    collection: 182, watchlist: 32, universe: 700, monthly: 11466, historyLeft: 14333, historyCost: 43000,
    stored: { stockSessions: stored, stocks: stored === 0 ? 0 : 60, first: stored === 0 ? null : 20261118, through: stored === 0 ? null : 20261119 },
    floor: null, lastAttempt: null,
  };
  return {
    provider: over.provider ?? 'eodhd', hasToken: over.hasToken ?? true, tokenMask: over.tokenMask === undefined ? '••••T123' : over.tokenMask,
    acceptedNotices: over.acceptedNotices ?? ['eodhd', 'yahoo'], cryptoProvider: over.cryptoProvider ?? '', autoSyncTime: '17:00', engineOverrides: {}, watchlist: [], appVersion: '9.9.9',
    sectorMinValue: 1e9, sectorLevel: 'sector',
    flow: { enabled: over.flowEnabled ?? false, stored: 0, wanted: 0, through: null, lastAttempt: null },
    arthara: over.arthara === null ? null : arthara,
    extraSource: over.extraSource ?? 'invezgo',
    artharaAddonEnabled: over.artharaAddonEnabled ?? false,
    intradaySource: over.intradaySource ?? 'yahoo',
    intradayStore: { enabled: false, available: false, refusal: 'The intraday store could not be opened; see the log.', stocks: 0, firstDay: null, firstDays: { '5m': null, '1h': null }, bytes: 0, source: null, lastRun: null, ...over.intradayStore },
    invezgo: over.invezgo === null ? null : invezgo,
    orderflow: over.orderflow === null ? null : orderflow,
    fundamentals: over.fundamentals ?? null,
  } as SettingsView;
}
