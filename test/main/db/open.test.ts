import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS, migrate } from '../../../src/main/db/migrations';
import { checkDbFile, openDb } from '../../../src/main/db/open';

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('openDb', () => {
  it('migrate creates the spec 4.1 tables with their exact columns', () => {
    const db = openDb(':memory:');
    const cols = (t: string) =>
      (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('tickers')).toEqual(['code', 'name', 'type', 'isin', 'active', 'updated_at', 'market', 'universe']);
    expect(cols('bars_daily')).toEqual(['code', 'date', 'open', 'high', 'low', 'close', 'adj_close', 'volume', 'suspect']);
    expect(cols('corp_actions')).toEqual(['code', 'date', 'type', 'value']);
    expect(cols('sync_state')).toEqual(['code', 'first_date', 'last_date', 'last_full_fetch', 'error', 'dormant_since']);
    expect(cols('sync_runs')).toEqual(['id', 'kind', 'started', 'finished', 'api_calls', 'status', 'message']);
    expect(cols('patterns')).toEqual(['code', 'tf', 'name', 'kind', 'bias', 'status', 'start_date', 'end_date', 'score', 'payload', 'engine_version', 'computed_through']);
    expect(cols('settings')).toEqual(['key', 'value']);
    expect((db.prepare("SELECT sql FROM sqlite_master WHERE name = 'bars_daily'").get() as { sql: string }).sql).toMatch(/WITHOUT ROWID/);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    db.close();
  });

  it('openDb on a file creates the folder, enables WAL and reopens without re-migrating', () => {
    const file = join(tmp(), 'nested', 'market.sqlite');
    const a = openDb(file);
    expect(a.pragma('journal_mode', { simple: true })).toBe('wal');
    a.prepare("INSERT INTO settings(key, value) VALUES ('k', 'v')").run();
    a.close();
    const b = openDb(file);
    expect(b.prepare("SELECT value FROM settings WHERE key = 'k'").get()).toEqual({ value: 'v' });
    b.close();
  });
});

describe('migrate', () => {
  it('reads user_version again under the write lock, so a step another connection applied meanwhile is not re-applied', () => {
    const db = openDb(':memory:');
    const pragma = db.pragma.bind(db);
    // The first read is stale, as when another connection migrated while this one waited for the write lock.
    let stale = true;
    vi.spyOn(db, 'pragma').mockImplementation((source, options) => {
      if (stale && source === 'user_version') {
        stale = false;
        return 0;
      }
      return pragma(source, options);
    });
    expect(() => migrate(db)).not.toThrow();
    expect(pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    db.close();
  });
});

describe('migration 4', () => {
  it('adds tickers.market, reading IDX for rows that predate it', () => {
    const db = new Database(':memory:');
    for (const sql of MIGRATIONS.slice(0, 3)) db.exec(sql);
    db.pragma('user_version = 3');
    db.prepare("INSERT INTO tickers (code, name, type, isin, active, updated_at) VALUES ('BBCA', 'Bank BCA', 'Common Stock', NULL, 1, 'x')").run();
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(db.prepare("SELECT market FROM tickers WHERE code = 'BBCA'").get()).toEqual({ market: 'IDX' });
    db.close();
  });
});

describe('migration 5', () => {
  it('adds tickers.universe, reading 0 for rows that predate it', () => {
    const db = new Database(':memory:');
    for (const sql of MIGRATIONS.slice(0, 4)) db.exec(sql);
    db.pragma('user_version = 4');
    db.prepare("INSERT INTO tickers (code, name, type, isin, active, updated_at) VALUES ('BBCA', 'Bank BCA', 'Common Stock', NULL, 1, 'x')").run();
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(db.prepare("SELECT universe FROM tickers WHERE code = 'BBCA'").get()).toEqual({ universe: 0 });
    db.close();
  });
});

describe('migration 6', () => {
  it('adds the foreign-flow tables', () => {
    expect(MIGRATIONS[5]).toContain('CREATE TABLE foreign_flow ');
    const db = openDb(':memory:');
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
    expect(names).toEqual(expect.arrayContaining(['foreign_flow', 'foreign_flow_days']));
    db.close();
  });

  it('adds them to a database at an earlier version', () => {
    const db = new Database(':memory:');
    for (const sql of MIGRATIONS.slice(0, 4)) db.exec(sql);
    db.pragma('user_version = 4');
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
    expect(names).toEqual(expect.arrayContaining(['foreign_flow', 'foreign_flow_days']));
    db.close();
  });

  it('adds them to a database at the previous version (a 0.5.x install), keeping tickers.universe', () => {
    // What a 0.5.1 user has: the five migrations through tickers.universe, and no foreign-flow tables.
    const db = new Database(':memory:');
    for (const sql of MIGRATIONS.slice(0, 5)) db.exec(sql);
    db.pragma('user_version = 5');
    db.prepare("INSERT INTO tickers (code, name, type, isin, active, updated_at, market, universe) VALUES ('AAPL.US', 'Apple', 'Common Stock', NULL, 1, 'x', 'US', 1)").run();
    const before = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
    expect(before).not.toContain('foreign_flow');
    expect(before).not.toContain('foreign_flow_days');
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
    expect(names).toEqual(expect.arrayContaining(['foreign_flow', 'foreign_flow_days']));
    const cols = (db.prepare('PRAGMA table_info(tickers)').all() as { name: string }[]).map(c => c.name);
    expect(cols).toEqual(['code', 'name', 'type', 'isin', 'active', 'updated_at', 'market', 'universe']);
    expect(db.prepare("SELECT market, universe FROM tickers WHERE code = 'AAPL.US'").get()).toEqual({ market: 'US', universe: 1 });
    db.close();
  });
});

describe('migration 7', () => {
  it('adds sync_state.dormant_since to a database at the previous version, keeping its rows', () => {
    const db = new Database(':memory:');
    for (const sql of MIGRATIONS.slice(0, 6)) db.exec(sql);
    db.pragma('user_version = 6');
    db.prepare("INSERT INTO sync_state (code, last_date, error) VALUES ('ETWA', 20240131, 'gone')").run();
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(db.prepare("SELECT last_date, error, dormant_since FROM sync_state WHERE code = 'ETWA'").get())
      .toEqual({ last_date: 20240131, error: 'gone', dormant_since: null });
    db.close();
  });
});

describe('migration 8', () => {
  it('adds paper trading tables to a v7 database without losing existing rows', () => {
    const db = new Database(':memory:');
    for (const sql of MIGRATIONS.slice(0, 7)) db.exec(sql);
    db.pragma('user_version = 7');
    db.prepare("INSERT INTO settings (key, value) VALUES ('provider', 'yahoo')").run();
    migrate(db);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all();
    expect(names).toEqual(expect.arrayContaining(['paper_accounts', 'paper_positions', 'paper_orders', 'paper_trades']));
    expect(db.prepare("SELECT value FROM settings WHERE key = 'provider'").get()).toEqual({ value: 'yahoo' });
    db.close();
  });
});

describe('checkDbFile', () => {
  it('reports missing, ok and corrupt files', () => {
    const dir = tmp();
    expect(checkDbFile(join(dir, 'none.sqlite'))).toBe('missing');
    openDb(join(dir, 'good.sqlite')).close();
    expect(checkDbFile(join(dir, 'good.sqlite'))).toBe('ok');
    writeFileSync(join(dir, 'bad.sqlite'), 'this is not a database '.repeat(200));
    expect(checkDbFile(join(dir, 'bad.sqlite'))).toBe('corrupt');
  });
});
