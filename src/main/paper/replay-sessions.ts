// SQLite persistence for Bar Replay sessions (paper_replay_sessions, Migration #10).
import type { ChartTf, ReplaySessionRecord, ReplaySessionSummaryRow } from '../../shared/ipc';
import { currencyForCode, type PaperCurrency, type PaperState } from '../../shared/paper';
import type { ReplayEquityPoint } from '../../shared/paper-stats';
import type { Db } from '../db/open';

type SessionRow = {
  id: string;
  name: string;
  code: string;
  tf: string;
  adjusted: number;
  start_time: number;
  cut_time: number;
  bars_played: number;
  hide_patterns: number;
  hide_symbol: number;
  idx_long_only: number;
  respect_limits: number;
  state_json: string;
  equity_curve_json: string;
  created_at: number;
  updated_at: number;
};

const SELECT_COLUMNS = `id, name, code, tf, adjusted, start_time, cut_time, bars_played,
  hide_patterns, hide_symbol, idx_long_only, respect_limits, state_json, equity_curve_json, created_at, updated_at`;

function parseState(raw: string): PaperState | null {
  try {
    const parsed = JSON.parse(raw) as Partial<PaperState> | null;
    if (parsed === null || typeof parsed !== 'object') return null;
    if (parsed.accounts === null || typeof parsed.accounts !== 'object') return null;
    if (!Array.isArray(parsed.positions) || !Array.isArray(parsed.orders) || !Array.isArray(parsed.trades)) return null;
    return parsed as PaperState;
  } catch {
    return null;
  }
}

function parseEquity(raw: string): ReplayEquityPoint[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as ReplayEquityPoint[]) : [];
  } catch {
    return [];
  }
}

/** Lists saved replay sessions, newest-updated first, optionally filtered to one ticker. */
export function listReplaySessions(db: Db, code?: string): ReplaySessionSummaryRow[] {
  const rows = (code === undefined
    ? db.prepare(`SELECT ${SELECT_COLUMNS} FROM paper_replay_sessions ORDER BY updated_at DESC`).all()
    : db.prepare(`SELECT ${SELECT_COLUMNS} FROM paper_replay_sessions WHERE code = ? ORDER BY updated_at DESC`).all(code.toUpperCase())
  ) as SessionRow[];
  const out: ReplaySessionSummaryRow[] = [];
  for (const row of rows) {
    const state = parseState(row.state_json);
    if (state === null) continue;
    const currency: PaperCurrency = currencyForCode(row.code);
    const trades = state.trades.filter(t => t.currency === currency);
    const equity = parseEquity(row.equity_curve_json);
    const lastPoint = equity.length > 0 ? equity[equity.length - 1] : undefined;
    const account = state.accounts[currency];
    const computed = account && account.startingBalance > 0
      ? ((account.balance - account.startingBalance) / account.startingBalance) * 100
      : 0;
    const netReturnPct = lastPoint && Number.isFinite(lastPoint.retPct) ? lastPoint.retPct : computed;
    out.push({
      id: row.id,
      name: row.name,
      code: row.code,
      tf: row.tf as ChartTf,
      startTime: row.start_time,
      cutTime: row.cut_time,
      barsPlayed: row.bars_played,
      updatedAt: row.updated_at,
      tradeCount: trades.length,
      netReturnPct,
      currency,
    });
  }
  return out;
}

/** Loads one replay session; null when missing or its state JSON is unreadable. */
export function loadReplaySession(db: Db, id: string): ReplaySessionRecord | null {
  const row = db.prepare(`SELECT ${SELECT_COLUMNS} FROM paper_replay_sessions WHERE id = ?`).get(id) as SessionRow | undefined;
  if (!row) return null;
  const state = parseState(row.state_json);
  if (state === null) return null;
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    tf: row.tf as ChartTf,
    adjusted: row.adjusted !== 0,
    startTime: row.start_time,
    cutTime: row.cut_time,
    barsPlayed: row.bars_played,
    hidePatterns: row.hide_patterns !== 0,
    hideSymbol: row.hide_symbol !== 0,
    idxLongOnly: row.idx_long_only !== 0,
    respectLimits: row.respect_limits !== 0,
    state,
    equityCurve: parseEquity(row.equity_curve_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Inserts or overwrites a replay session by id. */
export function saveReplaySession(db: Db, session: ReplaySessionRecord): void {
  const stmt = db.prepare(
    `INSERT INTO paper_replay_sessions (
       id, name, code, tf, adjusted, start_time, cut_time, bars_played, hide_patterns, hide_symbol,
       idx_long_only, respect_limits, state_json, equity_curve_json, created_at, updated_at
     ) VALUES (
       @id, @name, @code, @tf, @adjusted, @startTime, @cutTime, @barsPlayed, @hidePatterns, @hideSymbol,
       @idxLongOnly, @respectLimits, @stateJson, @equityCurveJson, @createdAt, @updatedAt
     )
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       code = excluded.code,
       tf = excluded.tf,
       adjusted = excluded.adjusted,
       start_time = excluded.start_time,
       cut_time = excluded.cut_time,
       bars_played = excluded.bars_played,
       hide_patterns = excluded.hide_patterns,
       hide_symbol = excluded.hide_symbol,
       idx_long_only = excluded.idx_long_only,
       respect_limits = excluded.respect_limits,
       state_json = excluded.state_json,
       equity_curve_json = excluded.equity_curve_json,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at`,
  );
  const run = db.transaction(() => {
    stmt.run({
      id: session.id,
      name: session.name,
      code: session.code,
      tf: session.tf,
      adjusted: session.adjusted ? 1 : 0,
      startTime: session.startTime,
      cutTime: session.cutTime,
      barsPlayed: session.barsPlayed,
      hidePatterns: session.hidePatterns ? 1 : 0,
      hideSymbol: session.hideSymbol ? 1 : 0,
      idxLongOnly: session.idxLongOnly ? 1 : 0,
      respectLimits: session.respectLimits ? 1 : 0,
      stateJson: JSON.stringify(session.state),
      equityCurveJson: JSON.stringify(session.equityCurve),
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    });
  });
  run.immediate();
}

/** Deletes a replay session by id (no-op when absent). */
export function deleteReplaySession(db: Db, id: string): void {
  db.prepare('DELETE FROM paper_replay_sessions WHERE id = ?').run(id);
}
