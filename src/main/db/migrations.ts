import type { Db } from './open';

/** Schema migrations, applied in order. `PRAGMA user_version` holds how many have run. Never edit an applied entry; append a new one. */
export const MIGRATIONS: readonly string[] = [
  `
CREATE TABLE tickers (
  code TEXT PRIMARY KEY,
  name TEXT,
  type TEXT,
  isin TEXT,
  active INTEGER,
  updated_at TEXT
);
CREATE TABLE bars_daily (
  code TEXT,
  date INTEGER,
  open REAL,
  high REAL,
  low REAL,
  close REAL,
  adj_close REAL,
  volume INTEGER,
  suspect INTEGER DEFAULT 0,
  PRIMARY KEY (code, date)
) WITHOUT ROWID;
CREATE TABLE corp_actions (
  code TEXT,
  date INTEGER,
  type TEXT,
  value TEXT,
  PRIMARY KEY (code, date, type)
);
CREATE TABLE sync_state (
  code TEXT PRIMARY KEY,
  first_date INTEGER,
  last_date INTEGER,
  last_full_fetch TEXT,
  error TEXT
);
CREATE TABLE sync_runs (
  id INTEGER PRIMARY KEY,
  kind TEXT,
  started TEXT,
  finished TEXT,
  api_calls INTEGER,
  status TEXT,
  message TEXT
);
CREATE TABLE patterns (
  code TEXT,
  tf TEXT,
  name TEXT,
  kind TEXT,
  bias TEXT,
  status TEXT,
  start_date INTEGER,
  end_date INTEGER,
  score REAL,
  payload TEXT,
  engine_version TEXT,
  computed_through INTEGER
);
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE INDEX patterns_code_tf ON patterns(code, tf);
`,
  `
CREATE TABLE company_snapshot (
  code TEXT PRIMARY KEY,
  name TEXT,
  sector TEXT,
  industry TEXT,
  market_cap REAL,
  eps REAL,
  dividend_yield REAL
);
`,
  `
CREATE TABLE bars_live (
  code TEXT PRIMARY KEY,
  date INTEGER,
  open REAL,
  high REAL,
  low REAL,
  close REAL,
  adj_close REAL,
  volume INTEGER,
  as_of INTEGER
);
CREATE VIEW bars_all AS
  SELECT code, date, open, high, low, close, adj_close, volume, suspect, 0 AS live FROM bars_daily
  UNION ALL
  SELECT l.code, l.date, l.open, l.high, l.low, l.close, l.adj_close, l.volume, 0, 1 FROM bars_live l
  WHERE NOT EXISTS (SELECT 1 FROM bars_daily d WHERE d.code = l.code AND d.date = l.date);
`,
  `
ALTER TABLE tickers ADD COLUMN market TEXT NOT NULL DEFAULT 'IDX';
CREATE INDEX tickers_market ON tickers(market);
`,
  `
ALTER TABLE tickers ADD COLUMN universe INTEGER NOT NULL DEFAULT 0;
`,
  `
CREATE TABLE foreign_flow (
  code TEXT,
  date INTEGER,
  buy INTEGER,
  sell INTEGER,
  avg_price REAL,
  PRIMARY KEY (code, date)
) WITHOUT ROWID;
CREATE TABLE foreign_flow_days (
  date INTEGER PRIMARY KEY,
  status TEXT,
  rows INTEGER,
  fetched_at TEXT
);
`,
  `
ALTER TABLE sync_state ADD COLUMN dormant_since TEXT;
`,
  `
CREATE TABLE paper_accounts (
  currency TEXT PRIMARY KEY,
  starting_balance REAL NOT NULL,
  balance REAL NOT NULL,
  fee_bps REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE paper_positions (
  id TEXT PRIMARY KEY,
  currency TEXT NOT NULL,
  code TEXT NOT NULL,
  side TEXT NOT NULL,
  qty REAL NOT NULL,
  avg_entry REAL NOT NULL,
  sl REAL,
  tp REAL,
  opened_at INTEGER NOT NULL,
  last_eval_bar_time INTEGER NOT NULL,
  UNIQUE (currency, code)
);
CREATE TABLE paper_orders (
  id TEXT PRIMARY KEY,
  currency TEXT NOT NULL,
  code TEXT NOT NULL,
  side TEXT NOT NULL,
  order_type TEXT NOT NULL,
  qty REAL NOT NULL,
  price REAL NOT NULL,
  sl REAL,
  tp REAL,
  created_at INTEGER NOT NULL,
  last_eval_bar_time INTEGER NOT NULL
);
CREATE TABLE paper_trades (
  id TEXT PRIMARY KEY,
  currency TEXT NOT NULL,
  code TEXT NOT NULL,
  side TEXT NOT NULL,
  qty REAL NOT NULL,
  entry_price REAL NOT NULL,
  exit_price REAL NOT NULL,
  entry_time INTEGER NOT NULL,
  exit_time INTEGER NOT NULL,
  gross_pnl REAL NOT NULL,
  fees REAL NOT NULL,
  net_pnl REAL NOT NULL,
  return_pct REAL NOT NULL,
  exit_reason TEXT NOT NULL
);
CREATE INDEX paper_trades_currency_time ON paper_trades(currency, exit_time DESC);
`,
  `
CREATE INDEX IF NOT EXISTS patterns_tf_ver_score ON patterns(tf, engine_version, score DESC, code);
CREATE INDEX IF NOT EXISTS foreign_flow_date ON foreign_flow(date);
CREATE INDEX IF NOT EXISTS sync_runs_started ON sync_runs(started);
`,
  `
-- Asymmetric sell fee & IDX realism flags on live paper wallets
ALTER TABLE paper_accounts ADD COLUMN sell_fee_bps INTEGER;
ALTER TABLE paper_accounts ADD COLUMN idx_long_only INTEGER NOT NULL DEFAULT 1;
ALTER TABLE paper_accounts ADD COLUMN respect_limits INTEGER NOT NULL DEFAULT 1;

-- Optional setup/mistake tags and note on open positions, pending orders, and closed trades
ALTER TABLE paper_positions ADD COLUMN entry_tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE paper_positions ADD COLUMN entry_note TEXT NOT NULL DEFAULT '';
ALTER TABLE paper_orders ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE paper_orders ADD COLUMN note TEXT NOT NULL DEFAULT '';
ALTER TABLE paper_trades ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE paper_trades ADD COLUMN note TEXT NOT NULL DEFAULT '';

-- Persisted Bar Replay sessions (eliminates "session amnesia")
CREATE TABLE paper_replay_sessions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  tf TEXT NOT NULL,
  adjusted INTEGER NOT NULL DEFAULT 1,
  start_time INTEGER NOT NULL,
  cut_time INTEGER NOT NULL,
  bars_played INTEGER NOT NULL DEFAULT 0,
  hide_patterns INTEGER NOT NULL DEFAULT 0,
  hide_symbol INTEGER NOT NULL DEFAULT 0,
  idx_long_only INTEGER NOT NULL DEFAULT 1,
  respect_limits INTEGER NOT NULL DEFAULT 1,
  state_json TEXT NOT NULL,
  equity_curve_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX paper_replay_sessions_code_updated ON paper_replay_sessions(code, updated_at DESC);
`,
];

/**
 * Applies every migration past `user_version`, each in its own `BEGIN IMMEDIATE` transaction that also bumps `user_version`.
 * The version is read again once the write lock is held: another connection may have applied the step while this one waited.
 */
export function migrate(db: Db): void {
  const version = (): number => db.pragma('user_version', { simple: true }) as number;
  while (version() < MIGRATIONS.length) {
    db.transaction(() => {
      const applied = version();
      if (applied >= MIGRATIONS.length) return;
      db.exec(MIGRATIONS[applied]);
      db.pragma(`user_version = ${applied + 1}`);
    }).immediate();
  }
}
