// Runtime validators for trading-book IPC requests. Pure.
import type { FeePresetKind, IdxBoard } from './types';
import type { CreatePaperBookInput, PaperBookSettingsPatch } from './views';
import type { PaperCurrency } from '../paper';

const FEE_PRESETS: readonly FeePresetKind[] = [
  'idx-online-standard', 'idx-component', 'custom-bps', 'legacy-bps', 'none',
];
const BOARDS: readonly IdxBoard[] = ['main', 'development', 'new-economy', 'acceleration', 'watchlist'];
const MAX_BPS = 500;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isCurrency = (v: unknown): v is PaperCurrency => v === 'IDR' || v === 'USD';
const isPreset = (v: unknown): v is FeePresetKind => typeof v === 'string' && (FEE_PRESETS as readonly string[]).includes(v);
const isBoard = (v: unknown): v is IdxBoard => typeof v === 'string' && (BOARDS as readonly string[]).includes(v);

function checkBps(v: unknown, label: string): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_BPS) {
    throw new Error(`${label} must be between 0 and ${MAX_BPS / 100}%`);
  }
  return v;
}

export function parsePaperBookSettingsPatch(raw: unknown): PaperBookSettingsPatch {
  if (!isRecord(raw)) throw new Error('Invalid book settings');
  if (!isCurrency(raw.currency)) throw new Error('Currency must be IDR or USD');
  const out: PaperBookSettingsPatch = { currency: raw.currency };
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || raw.name.trim().length === 0 || raw.name.length > 80) {
      throw new Error('Book name must be 1 to 80 characters');
    }
    out.name = raw.name.trim();
  }
  if (raw.feePreset !== undefined) {
    if (!isPreset(raw.feePreset)) throw new Error('Unknown fee preset');
    out.feePreset = raw.feePreset;
  }
  const buyBps = checkBps(raw.buyBps, 'Buy fee');
  const sellBps = checkBps(raw.sellBps, 'Sell fee');
  if (buyBps !== undefined) out.buyBps = buyBps;
  if (sellBps !== undefined) out.sellBps = sellBps;
  if (raw.dayTrade !== undefined) {
    if (typeof raw.dayTrade !== 'boolean') throw new Error('Day trade must be true or false');
    out.dayTrade = raw.dayTrade;
  }
  if (raw.board !== undefined) {
    if (!isBoard(raw.board)) throw new Error('Unknown IDX board');
    out.board = raw.board;
  }
  return out;
}

export function parseCreatePaperBookInput(raw: unknown): CreatePaperBookInput {
  if (!isRecord(raw)) throw new Error('Invalid paper book');
  if (!isCurrency(raw.currency)) throw new Error('Currency must be IDR or USD');
  const out: CreatePaperBookInput = { currency: raw.currency };
  if (raw.name !== undefined) {
    if (typeof raw.name !== 'string' || raw.name.trim().length === 0 || raw.name.length > 80) {
      throw new Error('Book name must be 1 to 80 characters');
    }
    out.name = raw.name.trim();
  }
  if (raw.startingBalance !== undefined) {
    if (typeof raw.startingBalance !== 'number' || !Number.isFinite(raw.startingBalance) || raw.startingBalance <= 0 || raw.startingBalance > 1e15) {
      throw new Error('Starting balance must be positive');
    }
    out.startingBalance = raw.startingBalance;
  }
  if (raw.feePreset !== undefined) {
    if (!isPreset(raw.feePreset)) throw new Error('Unknown fee preset');
    out.feePreset = raw.feePreset;
  }
  const buyBps = checkBps(raw.buyBps, 'Buy fee');
  const sellBps = checkBps(raw.sellBps, 'Sell fee');
  if (buyBps !== undefined) out.buyBps = buyBps;
  if (sellBps !== undefined) out.sellBps = sellBps;
  if (raw.dayTrade !== undefined) {
    if (typeof raw.dayTrade !== 'boolean') throw new Error('Day trade must be true or false');
    out.dayTrade = raw.dayTrade;
  }
  if (raw.board !== undefined) {
    if (!isBoard(raw.board)) throw new Error('Unknown IDX board');
    out.board = raw.board;
  }
  return out;
}
