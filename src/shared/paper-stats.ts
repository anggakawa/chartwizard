// Portfolio metrics, trade statistics and CSV export for paper trading. Pure.
import { barLabel } from './bar-time';
import type { PaperAccount, PaperCurrency, PaperPosition, PaperState, PaperTrade } from './paper';
import { unrealizedPnl } from './paper-engine';

export type AccountSummary = {
  currency: PaperCurrency;
  startingBalance: number;
  balance: number;
  unrealizedPnl: number;
  equity: number;
  realizedPnl: number;
  totalReturnPct: number;
  openCount: number;
  pendingCount: number;
  tradeCount: number;
  winRate: number | null;
  profitFactor: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  maxDrawdownPct: number;
};

/** Computes live equity, unrealized/realized P&L and closed-trade statistics for one currency wallet. */
export function accountSummary(
  state: PaperState,
  currency: PaperCurrency,
  markPrices: ReadonlyMap<string, number>,
): AccountSummary {
  const account: PaperAccount = state.accounts[currency];
  const positions = state.positions.filter(p => p.currency === currency);
  const orders = state.orders.filter(o => o.currency === currency);
  const trades = state.trades.filter(t => t.currency === currency);

  let openPnl = 0;
  for (const p of positions) {
    const mark = markPrices.get(p.code) ?? p.avgEntry;
    openPnl += unrealizedPnl(p, mark).pnl;
  }

  const equity = account.balance + openPnl;
  const realizedPnl = trades.reduce((sum, t) => sum + t.netPnl, 0);
  const totalReturnPct = account.startingBalance > 0 ? ((equity - account.startingBalance) / account.startingBalance) * 100 : 0;

  let wins = 0;
  let winSum = 0;
  let losses = 0;
  let lossSum = 0;
  for (const t of trades) {
    if (t.netPnl > 0) {
      wins += 1;
      winSum += t.netPnl;
    } else if (t.netPnl < 0) {
      losses += 1;
      lossSum += Math.abs(t.netPnl);
    }
  }

  const winRate = trades.length > 0 ? (wins / trades.length) * 100 : null;
  const profitFactor = losses > 0 ? winSum / lossSum : wins > 0 ? Infinity : null;
  const avgWin = wins > 0 ? winSum / wins : null;
  const avgLoss = losses > 0 ? -(lossSum / losses) : null;

  // Max peak-to-trough drawdown across chronological equity snapshots.
  const chrono = [...trades].reverse();
  let peak = account.startingBalance;
  let running = account.startingBalance;
  let maxDd = 0;
  for (const t of chrono) {
    running += t.netPnl;
    if (running > peak) peak = running;
    if (peak > 0) {
      const dd = ((peak - running) / peak) * 100;
      if (dd > maxDd) maxDd = dd;
    }
  }
  if (equity < peak && peak > 0) {
    const dd = ((peak - equity) / peak) * 100;
    if (dd > maxDd) maxDd = dd;
  }

  return {
    currency,
    startingBalance: account.startingBalance,
    balance: account.balance,
    unrealizedPnl: openPnl,
    equity,
    realizedPnl,
    totalReturnPct,
    openCount: positions.length,
    pendingCount: orders.length,
    tradeCount: trades.length,
    winRate,
    profitFactor,
    avgWin,
    avgLoss,
    maxDrawdownPct: maxDd,
  };
}

/** Total active items badge (`positions + pending orders`) across both wallets. */
export function activePaperCount(state: PaperState): number {
  return state.positions.length + state.orders.length;
}

/** Exports closed trades for a wallet as RFC-4180 CSV text. */
export function tradesToCsv(trades: readonly PaperTrade[]): string {
  const header = 'Code,Currency,Side,Qty,Entry Price,Exit Price,Entry Time,Exit Time,Gross P&L,Fees,Net P&L,Return %,Reason';
  const rows = trades.map(t => [
    t.code,
    t.currency,
    t.side,
    t.qty,
    t.entryPrice,
    t.exitPrice,
    barLabel(t.entryTime),
    barLabel(t.exitTime),
    t.grossPnl.toFixed(2),
    t.fees.toFixed(2),
    t.netPnl.toFixed(2),
    t.returnPct.toFixed(2),
    t.exitReason,
  ].join(','));
  return [header, ...rows].join('\n');
}

/** Helper to look up a single open position by code. */
export function positionForCode(state: PaperState, code: string): PaperPosition | null {
  const upper = code.toUpperCase();
  return state.positions.find(p => p.code === upper) ?? null;
}
