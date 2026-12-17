// Journal v1 contracts shared by the main service, IPC and renderer. Pure types/constants only.
import type { Currency, IdxBoard, SettlementPolicy, TradingMode } from './types';
import type { TradeChecklist } from './journal-v2-types';

export const JOURNAL_TIMEFRAMES = ['all', 'today', '30d', '90d', 'ytd'] as const;
export type JournalTimeframe = (typeof JOURNAL_TIMEFRAMES)[number];

export const JOURNAL_REVIEW_STATUSES = ['unreviewed', 'reviewed'] as const;
export type JournalReviewStatus = (typeof JOURNAL_REVIEW_STATUSES)[number];

export const JOURNAL_PROCESS_GRADES = ['A', 'B', 'C', 'D'] as const;
export type JournalProcessGrade = (typeof JOURNAL_PROCESS_GRADES)[number];

export const JOURNAL_EMOTIONS = ['calm', 'confident', 'fearful', 'greedy', 'impatient', 'neutral'] as const;
export type JournalEmotion = (typeof JOURNAL_EMOTIONS)[number];

export const JOURNAL_MISTAKES = [
  'chased entry', 'no stop', 'oversized', 'revenge trade', 'early exit',
  'moved stop', 'fomo', 'averaged down', 'other',
] as const;
export type JournalMistake = (typeof JOURNAL_MISTAKES)[number];

export type TradeMetadata = {
  tradeId: string;
  bookId: string;
  setup: string | null;
  thesis: string;
  notes: string;
  tags: string[];
  mistakes: string[];
  emotions: string[];
  /** Integer 1..5, or null when unset. */
  confidence: number | null;
  followedPlan: boolean | null;
  processGrade: JournalProcessGrade | null;
  reviewStatus: JournalReviewStatus;
  /** Epoch ms when last marked reviewed; null while unreviewed. */
  reviewedAt: number | null;
  createdAt: number;
  updatedAt: number;
};

export type TradeMetadataPatch = Partial<Pick<TradeMetadata,
  'setup' | 'thesis' | 'notes' | 'tags' | 'mistakes' | 'emotions' |
  'confidence' | 'followedPlan' | 'processGrade' | 'reviewStatus'
>>;

export type JournalKpi = {
  /** Filtered closed trades net plus any partial-exit P&L already realized on still-open trades, major units. */
  realizedPnl: number;
  /** Current open positions, gross unrealized, major units. */
  openPnl: number;
  /** realizedPnl + openPnl. */
  netPnl: number;
  /** Current cash + signed market value of open positions (long +, short -), major units. */
  equity: number;
  grossPnl: number;
  fees: number;
  tradeCount: number;
  winCount: number;
  lossCount: number;
  /** Percentage 0..100; null with no closed trades. */
  winRate: number | null;
  profitFactor: number | null;
  avgWin: number | null;
  /** Negative number, or null with no losses. */
  avgLoss: number | null;
  expectancy: number | null;
  avgR: number | null;
  expectancyR: number | null;
  maxDrawdownPct: number;
  avgHoldingDays: number | null;
};

export type JournalTradeRow = {
  id: string;
  bookId: string;
  currency: Currency;
  code: string;
  side: 'long' | 'short';
  qty: number;
  closedQty: number;
  avgEntry: number;
  avgExit: number | null;
  /** Bar-time key (yyyymmdd or yyyymmddhhmm). */
  entryTime: number;
  exitTime: number | null;
  holdingDays: number | null;
  grossPnl: number;
  fees: number;
  netPnl: number;
  returnPct: number;
  rMultiple: number | null;
  /** Major units, signed engine excursion. */
  mae: number | null;
  mfe: number | null;
  exitReason: 'manual' | 'sl' | 'tp' | 'reverse' | null;
  meta: TradeMetadata;
};

export type JournalOpenPosition = {
  tradeId: string;
  code: string;
  side: 'long' | 'short';
  qty: number;
  avgEntry: number;
  mark: number;
  unrealizedPnl: number;
  unrealizedPct: number;
  sl: number | null;
  tp: number | null;
  openedAt: number;
};

export type JournalEquityPoint = {
  /** null = starting point. */
  tradeId: string | null;
  /** Exit bar-time key, null = start. */
  t: number | null;
  /** Major units, starts at 0. */
  cumulativeNet: number;
};

export type JournalCalendarDay = {
  /** yyyymmdd WIB. */
  date: number;
  netPnl: number;
  tradeCount: number;
};

export type JournalBreakdownRow = {
  key: string;
  label: string;
  trades: number;
  netPnl: number;
  winRate: number | null;
  expectancy: number | null;
  avgR: number | null;
};

export type JournalBookAnalytics = {
  timeframe: JournalTimeframe;
  /** yyyymmdd inclusive, null for all. */
  fromDate: number | null;
  /** yyyymmdd inclusive (asOfDate). */
  toDate: number;
  kpi: JournalKpi;
  /** Filtered closed trades, newest exit first. */
  trades: JournalTradeRow[];
  openPositions: JournalOpenPosition[];
  equityCurve: JournalEquityPoint[];
  /** Filtered closed trades, ascending date. */
  calendar: JournalCalendarDay[];
  bySymbol: JournalBreakdownRow[];
  bySide: JournalBreakdownRow[];
  byExitReason: JournalBreakdownRow[];
  bySetup: JournalBreakdownRow[];
  byMistake: JournalBreakdownRow[];
  byEmotion: JournalBreakdownRow[];
  byWeekday: JournalBreakdownRow[];
};

export type JournalBookSummary = {
  id: string;
  name: string;
  currency: Currency;
  kind: TradingMode;
  status: 'active' | 'archived';
  archivedAt: number | null;
  createdAt: number;
  /** Starting cash in major units, used for drawdown and rule-lab comparisons. */
  startingBalance: number;
  /** Closed trades. */
  tradeCount: number;
  /** Open positions. */
  openCount: number;
  /** All-time closed net, major units. */
  realizedPnl: number;
  /** Current open gross, major units. */
  openPnl: number;
  /** (realizedPnl + openPnl) / startingCash * 100. */
  returnPct: number;
  feeScheduleLabel: string;
  rulebookVersion: string;
  board: IdxBoard;
  settlementPolicy: SettlementPolicy;
};

export type JournalBookDetail = {
  book: JournalBookSummary;
  analytics: JournalBookAnalytics;
  /** yyyymmdd WIB. */
  asOfDate: number;
  /** Per-trade playbook checklist snapshots keyed by trade id (Journal v2). */
  checklists?: Record<string, TradeChecklist>;
};
