import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from '../../../src/main/db/open';
import { deleteReplaySession, listReplaySessions, loadReplaySession, saveReplaySession } from '../../../src/main/paper/replay-sessions';
import { closePosition, createEmptyPaperState, placeOrder } from '../../../src/shared/paper-engine';
import type { ReplaySessionRecord } from '../../../src/shared/ipc';

const dirs: string[] = [];
function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-replay-'));
  dirs.push(dir);
  return openDb(join(dir, 'market.sqlite'));
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function session(id: string, code: string, over: Partial<ReplaySessionRecord> = {}): ReplaySessionRecord {
  let state = createEmptyPaperState(1000);
  state = placeOrder(state, {
    code, side: 'buy', orderType: 'market', qty: 1000, price: 9000, currentPrice: 9000, barTime: 20261101,
  });
  state = closePosition(state, { code, price: 9300, barTime: 20261102 });
  return {
    id,
    name: `${code} D · 2026-11-02`,
    code,
    tf: 'D',
    adjusted: true,
    startTime: 20261101,
    cutTime: 20261102,
    barsPlayed: 1,
    hidePatterns: false,
    hideSymbol: false,
    idxLongOnly: true,
    respectLimits: true,
    state,
    equityCurve: [
      { t: 20261101, equity: 100_000_000, retPct: 0, ddPct: 0, bhPct: 0 },
      { t: 20261102, equity: 100_300_000, retPct: 0.3, ddPct: 0, bhPct: 1.5 },
    ],
    createdAt: 1000,
    updatedAt: 2000,
    ...over,
  };
}

describe('replay session store', () => {
  it('saves, overwrites by id, loads full state and equity curve, lists by updated_at and deletes', () => {
    const db = tmpDb();
    saveReplaySession(db, session('a', 'BBCA', { updatedAt: 2000 }));
    saveReplaySession(db, session('b', 'TLKM', { updatedAt: 3000 }));
    saveReplaySession(db, session('a', 'BBCA', { name: 'Renamed', cutTime: 20261105, barsPlayed: 3, updatedAt: 4000 }));

    const loaded = loadReplaySession(db, 'a');
    expect(loaded).not.toBeNull();
    expect(loaded).toMatchObject({
      id: 'a', name: 'Renamed', code: 'BBCA', tf: 'D', adjusted: true, startTime: 20261101, cutTime: 20261105,
      barsPlayed: 3, hidePatterns: false, hideSymbol: false, idxLongOnly: true, respectLimits: true, createdAt: 1000, updatedAt: 4000,
    });
    expect(loaded?.state.trades).toHaveLength(1);
    expect(loaded?.state.trades[0]).toMatchObject({ code: 'BBCA', exitPrice: 9300 });
    expect(loaded?.equityCurve).toHaveLength(2);
    expect(loaded?.equityCurve[1]).toMatchObject({ t: 20261102, bhPct: 1.5 });

    const all = listReplaySessions(db);
    expect(all.map(r => r.id)).toEqual(['a', 'b']);
    expect(all[0]).toMatchObject({ id: 'a', name: 'Renamed', code: 'BBCA', tf: 'D', barsPlayed: 3, updatedAt: 4000 });
    expect(all[0].tradeCount).toBe(1);
    expect(all[0].currency).toBe('IDR');
    expect(all[0].netReturnPct).toBeGreaterThan(0);
    expect(listReplaySessions(db, 'TLKM').map(r => r.id)).toEqual(['b']);
    expect(listReplaySessions(db, 'NOPE')).toEqual([]);

    deleteReplaySession(db, 'a');
    expect(loadReplaySession(db, 'a')).toBeNull();
    expect(listReplaySessions(db).map(r => r.id)).toEqual(['b']);
    expect(() => deleteReplaySession(db, 'missing')).not.toThrow();
    db.close();
  });

  it('tolerates corrupt JSON stored in session rows', () => {
    const db = tmpDb();
    saveReplaySession(db, session('good', 'BBCA'));
    db.prepare(
      `INSERT INTO paper_replay_sessions (
         id, name, code, tf, adjusted, start_time, cut_time, bars_played, hide_patterns, hide_symbol,
         idx_long_only, respect_limits, state_json, equity_curve_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('bad-state', 'Broken', 'TLKM', 'D', 1, 20261101, 20261102, 1, 0, 0, 1, 1, '{not json', '[not json', 1000, 5000);
    saveReplaySession(db, session('bad-equity', 'BBCA', { equityCurve: [] }));
    db.prepare("UPDATE paper_replay_sessions SET equity_curve_json = '{not json' WHERE id = 'bad-equity'").run();

    expect(() => listReplaySessions(db)).not.toThrow();
    const rows = listReplaySessions(db);
    expect(rows.map(r => r.id)).toContain('good');
    expect(rows.map(r => r.id)).not.toContain('bad-state');
    expect(loadReplaySession(db, 'bad-state')).toBeNull();
    expect(loadReplaySession(db, 'bad-equity')?.equityCurve).toEqual([]);
    expect(loadReplaySession(db, 'missing')).toBeNull();
    db.close();
  });
});
