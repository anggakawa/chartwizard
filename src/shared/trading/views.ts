// Renderer-safe views of v2 trading books. Pure types only.
import type {
  BookSummary,
  Currency,
  FeePresetKind,
  FeeSchedule,
  IdxBoard,
  SettlementPolicy,
  TradingMode,
  TradingOrderStatus,
} from './types';

export type TradingBookInfo = {
  id: string;
  name: string;
  kind: TradingMode;
  currency: Currency;
  status: 'active' | 'archived';
  version: number;
  rulebookVersion: string;
  board: IdxBoard;
  feeSchedule: FeeSchedule;
  settlementPolicy: SettlementPolicy;
  allowShort: boolean;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
  summary: BookSummary;
};

export type PaperBookSettingsPatch = {
  currency: Currency;
  name?: string;
  feePreset?: FeePresetKind;
  buyBps?: number;
  sellBps?: number;
  dayTrade?: boolean;
  board?: IdxBoard;
};

export type CreatePaperBookInput = {
  currency: Currency;
  name?: string;
  startingBalance?: number;
  feePreset?: FeePresetKind;
  buyBps?: number;
  sellBps?: number;
  dayTrade?: boolean;
  board?: IdxBoard;
};

export type PaperBooksSnapshot = {
  books: Record<Currency, TradingBookInfo>;
  archivedCounts: Record<Currency, number>;
};

// Re-export useful status type for UI badges.
export type { TradingOrderStatus };
