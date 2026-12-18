// Where the app keeps its files, and whether two paths are one file. src/main/index.ts feeds it Electron's `app` paths.
import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Overrides the user-data folder (tests, dev). An empty value counts as unset. */
export const USER_DATA_ENV = 'IDX_CHART_USER_DATA';

/** `%APPDATA%\idx-chart`, unless `IDX_CHART_USER_DATA` names another folder (made absolute: `app.setPath` needs that). */
export function resolveUserData(env: Record<string, string | undefined>, appData: string): string {
  const override = env[USER_DATA_ENV];
  return override ? resolve(override) : join(appData, 'idx-chart');
}

export function appPaths(userData: string): { dbFile: string; backtestFile: string; artharaFile: string; orderflowFile: string; intradayFile: string; journalFile: string; logDir: string; backupDir: string } {
  return {
    dbFile: join(userData, 'market.sqlite'),
    backtestFile: join(userData, 'backtest.sqlite'),
    artharaFile: join(userData, 'arthara.sqlite'),
    orderflowFile: join(userData, 'orderflow.sqlite'),
    intradayFile: join(userData, 'intraday.sqlite'),
    journalFile: join(userData, 'journal.sqlite'),
    logDir: join(userData, 'logs'),
    backupDir: join(userData, 'backups'),
  };
}

/**
 * Whether `a` and `b` are the same file. When both exist, their volume and file id decide, so a hard link or another spelling
 * of the path counts. When either cannot be stat'ed (not created yet, say), their resolved paths are compared ignoring case,
 * as Windows does.
 */
export function sameFile(a: string, b: string): boolean {
  try {
    const sa = statSync(a, { bigint: true }), sb = statSync(b, { bigint: true });
    return sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return resolve(a).toLowerCase() === resolve(b).toLowerCase();
  }
}

/** The installer ships the notices under `resources`; in dev they are read from the project root. */
export function noticesPath(o: { isPackaged: boolean; resourcesPath: string; appPath: string }): string {
  return join(o.isPackaged ? o.resourcesPath : o.appPath, 'THIRD_PARTY_NOTICES.md');
}
