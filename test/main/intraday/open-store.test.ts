import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openIntradayStoreDb, readStoredBars, seriesInfo, upsertBars } from '../../../src/main/db/intraday-store';
import { checkDbFile } from '../../../src/main/db/open';
import { openIntradayStoreSafely } from '../../../src/main/intraday/open-store';
import type { Log } from '../../../src/main/log';

describe('opening intraday.sqlite', () => {
  it('a corrupt store is moved aside and the newest backup restored', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idxc-intraday-open-'));
    try {
      const file = join(dir, 'intraday.sqlite'), backups = join(dir, 'backups');
      const backup = join(backups, 'intraday-20261217.sqlite');
      const good = openIntradayStoreDb(backup);
      upsertBars(good, 'BBCA', '5m', 'arthara', [{ t: 202612170900, o: 100, h: 101, l: 99, c: 100, v: 1000 }]);
      good.close();
      writeFileSync(file, 'this is not a database, but it may hold what is left of one');
      const messages: string[] = [];
      const log: Log = { info() {}, warn() {}, error(msg) { messages.push(msg); } };
      const opened = openIntradayStoreSafely(file, backups, log, new Date('2026-12-18T02:30:15Z'));
      const movedTo = join(dir, 'intraday.damaged-20261218T023015.sqlite');
      expect(opened.recovery).toEqual({ movedTo, restoredFrom: backup });
      expect(existsSync(movedTo)).toBe(true);
      expect(readdirSync(dir)).toContain('intraday.damaged-20261218T023015.sqlite');
      expect(checkDbFile(file)).toBe('ok');
      expect(seriesInfo(opened.store, 'BBCA', '5m')).toMatchObject({ source: 'arthara', firstT: 202612170900 });
      expect(readStoredBars(opened.store, 'BBCA', '5m')).toHaveLength(1);
      expect(messages).toEqual([
        'intraday.sqlite could not be read and was moved to intraday.damaged-20261218T023015.sqlite; the backup intraday-20261217.sqlite took its place',
      ]);
      opened.store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
