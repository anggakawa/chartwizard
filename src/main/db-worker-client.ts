// Main-process RPC client for the dedicated DB & Sync I/O utilityProcess worker.
import type { BackupKind } from './db/backup';
import type { LiveBar } from './db/live';
import type { Log } from './log';
import type { StoredBar } from '../shared/data-types';
import type { StoredTf, StoreSource } from '../shared/intraday';
import type { Bar } from '../shared/types';
import type { BulkDayCommit, FromDbWorker, IntradayStoreSummaryResult, RescanBatchItem, ToDbWorker } from '../worker/db-protocol';

export type DbWorkerPort = {
  post(m: ToDbWorker): void;
  onMessage(cb: (m: FromDbWorker) => void): void;
  onExit(cb: (code: number) => void): void;
  kill(): void;
};

export type DbWorkerClient = {
  dailyBackup(dbFile: string, dir: string, now: Date, kind?: BackupKind): Promise<string | null>;
  backupTo(dbFile: string, destFile: string): Promise<void>;
  checkDbFile(file: string): Promise<'ok' | 'missing' | 'corrupt'>;
  commitRescanBatch(items: RescanBatchItem[]): Promise<number>;
  syncBulkDay(commit: BulkDayCommit): Promise<void>;
  syncUpsertBars(rows: readonly StoredBar[]): Promise<void>;
  syncReplaceHistory(code: string, rows: readonly StoredBar[], meta: { firstDate: number | null; lastDate: number | null; atIso: string }): Promise<void>;
  syncReplaceLiveBars(rows: readonly LiveBar[]): Promise<void>;
  intradayUpsertBars(code: string, tf: StoredTf, source: StoreSource, bars: readonly Bar[]): Promise<void>;
  intradayReplaceSeries(code: string, tf: StoredTf, source: StoreSource): Promise<void>;
  intradayMarkSeries(code: string, tf: StoredTf, patch: { complete?: boolean; toppedUpAt?: number }): Promise<void>;
  intradayReadStoredBars(code: string, tf: StoredTf, range?: { from?: number; to?: number }): Promise<Bar[]>;
  intradayStoreSummary(): Promise<IntradayStoreSummaryResult>;
  dispose(): void;
};

type Pending = { resolve(v: unknown): void; reject(e: Error): void };

export function createDbWorkerClient(spawn: () => DbWorkerPort, log: Log): DbWorkerClient {
  const pending = new Map<number, Pending>();
  let port: DbWorkerPort | null = null;
  let nextId = 1;
  let stopped = false;

  const rejectAll = (e: Error): void => {
    const all = [...pending.values()];
    pending.clear();
    for (const p of all) p.reject(e);
  };

  const onMessage = (m: FromDbWorker): void => {
    if (m.type === 'log') {
      log[m.level](m.msg);
      return;
    }
    const req = pending.get(m.id);
    if (!req) return;
    pending.delete(m.id);
    if (m.type === 'failed') req.reject(new Error(m.message));
    else if (m.type === 'backup:daily:done') req.resolve(m.file);
    else if (m.type === 'backup:to:done' || m.type === 'ok') req.resolve(undefined);
    else if (m.type === 'db:check:done') req.resolve(m.state);
    else if (m.type === 'rescan:commit:done') req.resolve(m.stored);
    else if (m.type === 'intraday:read-bars:done') req.resolve(m.bars);
    else if (m.type === 'intraday:summary:done') req.resolve(m.summary);
  };

  const ensurePort = (): DbWorkerPort => {
    if (port) return port;
    const p = spawn();
    p.onMessage(onMessage);
    p.onExit(code => {
      port = null;
      rejectAll(new Error(`db worker exited with code ${code}`));
    });
    port = p;
    return p;
  };

  const request = <T>(build: (id: number) => ToDbWorker): Promise<T> => {
    if (stopped) return Promise.reject(new Error('db worker stopped'));
    return new Promise<T>((resolve, reject) => {
      const id = nextId++;
      const p = ensurePort();
      pending.set(id, { resolve: v => resolve(v as T), reject });
      p.post(build(id));
    });
  };

  return {
    dailyBackup: (dbFile, dir, now, kind = 'market') =>
      request(id => ({ type: 'backup:daily', id, dbFile, dir, nowMs: now.getTime(), kind })),
    backupTo: (dbFile, destFile) => request(id => ({ type: 'backup:to', id, dbFile, destFile })),
    checkDbFile: file => request(id => ({ type: 'db:check', id, file })),
    commitRescanBatch: items => request(id => ({ type: 'rescan:commit', id, items })),
    syncBulkDay: commit => request(id => ({ type: 'sync:bulk-day', id, commit })),
    syncUpsertBars: rows => request(id => ({ type: 'sync:upsert-bars', id, rows: [...rows] })),
    syncReplaceHistory: (code, rows, meta) =>
      request(id => ({ type: 'sync:replace-history', id, code, rows: [...rows], ...meta })),
    syncReplaceLiveBars: rows => request(id => ({ type: 'sync:replace-live', id, rows: [...rows] })),
    intradayUpsertBars: (code, tf, source, bars) =>
      request(id => ({ type: 'intraday:upsert', id, code, tf, source, bars: [...bars] })),
    intradayReplaceSeries: (code, tf, source) =>
      request(id => ({ type: 'intraday:replace-series', id, code, tf, source })),
    intradayMarkSeries: (code, tf, patch) =>
      request(id => ({ type: 'intraday:mark-series', id, code, tf, patch })),
    intradayReadStoredBars: (code, tf, range) =>
      request(id => ({ type: 'intraday:read-bars', id, code, tf, from: range?.from, to: range?.to })),
    intradayStoreSummary: () => request(id => ({ type: 'intraday:summary', id })),
    dispose() {
      stopped = true;
      const p = port;
      port = null;
      rejectAll(new Error('db worker stopped'));
      p?.kill();
    },
  };
}
