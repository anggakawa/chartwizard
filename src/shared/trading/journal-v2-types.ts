// Journal v2 contracts: versioned playbooks, per-trade checklist snapshots, insights, rule lab, suggestions and reports.
import type { JournalTradeRow } from './journal-types';

export type PlaybookChecklistItem = { id: string; label: string };

export type Playbook = {
  id: string;
  name: string;
  description: string;
  checklist: PlaybookChecklistItem[];
  version: number;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
};

export type PlaybookInput = {
  id?: string;
  name: string;
  description?: string;
  checklist: string[];
};

export type TradeChecklistItem = { id: string; label: string; checked: boolean };

export type TradeChecklist = {
  tradeId: string;
  bookId: string;
  playbookId: string | null;
  playbookVersion: number | null;
  items: TradeChecklistItem[];
  updatedAt: number;
};

export type TradeChecklistInput = {
  bookId: string;
  tradeId: string;
  playbookId: string | null;
  items: TradeChecklistItem[];
};

// --- Insights -------------------------------------------------------------

export type LeakLedgerRow = {
  key: string;
  label: string;
  trades: number;
  netPnl: number;
  winRate: number | null;
  avgR: number | null;
  /** Rupiah/currency loss attributable to this leak (-netPnl; positive means a loss). */
  impact: number;
};

export type RuleLabRules = {
  /** Max closed trades taken per WIB day; null = off. */
  maxTradesPerDay: number | null;
  /** Stop taking trades for the rest of a WIB day once cumulative R <= -limit; null = off. */
  dailyLossLimitR: number | null;
  /** Mistake tags to skip (case-insensitive match); empty = off. */
  skipMistakes: string[];
};

export type RuleLabStats = {
  trades: number;
  netPnl: number;
  winRate: number | null;
  avgR: number | null;
  maxDrawdownPct: number;
};

export type RuleLabSkipReason = 'max-trades' | 'daily-loss-limit' | 'mistake';

export type RuleLabSkipped = {
  tradeId: string;
  code: string;
  reason: RuleLabSkipReason;
  detail: string;
};

export type RuleLabResult = {
  rules: RuleLabRules;
  baseline: RuleLabStats;
  simulated: RuleLabStats & {
    kept: number;
    skipped: number;
    deltaNetPnl: number;
    deltaTrades: number;
  };
  skipped: RuleLabSkipped[];
};

export type WeeklyReview = {
  fromDate: number;
  toDate: number;
  trades: number;
  netPnl: number;
  winRate: number | null;
  avgR: number | null;
  bestTrade: JournalTradeRow | null;
  worstTrade: JournalTradeRow | null;
  topLeak: LeakLedgerRow | null;
  unreviewedCount: number;
  suggestion: string;
};

// --- Evidence-based review suggestions -----------------------------------

export type ReviewSuggestionKind = 'mistake' | 'tag';

export type ReviewSuggestion = {
  id: string;
  kind: ReviewSuggestionKind;
  /** Value to add to the matching metadata array (mistakes or tags). */
  value: string;
  /** Button label, e.g. Tag "no stop". */
  label: string;
  reason: string;
  evidence: string;
  confidence: 'high' | 'medium' | 'low';
};

// --- Exports --------------------------------------------------------------

export type JournalReportPreset = 'public' | 'coach' | 'full';
