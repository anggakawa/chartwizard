// Messages between the main process and the dedicated DB & Sync I/O worker (a utilityProcess).
// Centralizes heavy SQLite writes, backups, integrity checks, and batched rescan commits off Electron's main thread.
import type { PatternHit, Timeframe } from '../shared/types';
import type { Bar } from '../shared/types';
import type { CorpAction, StoredBar } from '../shared/data-types';
import type { StoredTf, StoreSource } from '../shared/intraday';
import type { BackupKind } from '../main/db/backup';
import type { LiveBar } from '../main/db/live';

export type BulkDayCommit = {
  day: number;
  actions: CorpAction[];
  wakeCodes: string[];
  bars: StoredBar[];
  writtenCodes: string[];
  refetchCodes: string[];
};

/** One computed pattern-rescan entry ready to be committed atomically by the single DB writer. */
export type RescanBatchItem = {
  code: string;
  tf: Timeframe;
  engineVersion: string;
  computedThrough: number;
  barDates: number[];
  hits: PatternHit[];
  expectedLastDate: number | null;
  expectedLastFullFetch: string | null;
  expectedLiveAsOf: number | null;
};

export type IntradayStoreSummaryResult = {
  stocks: number;
  firstDay: number | null;
  firstDays: Record<StoredTf, number | null>;
  sources: Record<StoreSource, number>;
};

export type ToDbWorker =
  | { type: 'backup:daily'; id: number; dbFile: string; dir: string; nowMs: number; kind: BackupKind }
  | { type: 'backup:to'; id: number; dbFile: string; destFile: string }
  | { type: 'db:check'; id: number; file: string }
  | { type: 'rescan:commit'; id: number; items: RescanBatchItem[] }
  | { type: 'sync:bulk-day'; id: number; commit: BulkDayCommit }
  | { type: 'sync:upsert-bars'; id: number; rows: StoredBar[] }
  | { type: 'sync:replace-history'; id: number; code: string; rows: StoredBar[]; firstDate: number | null; lastDate: number | null; atIso: string }
  | { type: 'sync:replace-live'; id: number; rows: LiveBar[] }
  | { type: 'intraday:upsert'; id: number; code: string; tf: StoredTf; source: StoreSource; bars: Bar[] }
  | { type: 'intraday:replace-series'; id: number; code: string; tf: StoredTf; source: StoreSource }
  | { type: 'intraday:mark-series'; id: number; code: string; tf: StoredTf; patch: { complete?: boolean; toppedUpAt?: number } }
  | { type: 'intraday:read-bars'; id: number; code: string; tf: StoredTf; from?: number; to?: number }
  | { type: 'intraday:summary'; id: number };

export type FromDbWorker =
  | { type: 'backup:daily:done'; id: number; file: string | null }
  | { type: 'backup:to:done'; id: number }
  | { type: 'db:check:done'; id: number; state: 'ok' | 'missing' | 'corrupt' }
  | { type: 'rescan:commit:done'; id: number; stored: number }
  | { type: 'ok'; id: number }
  | { type: 'intraday:read-bars:done'; id: number; bars: Bar[] }
  | { type: 'intraday:summary:done'; id: number; summary: IntradayStoreSummaryResult }
  | { type: 'failed'; id: number; message: string }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; msg: string };
