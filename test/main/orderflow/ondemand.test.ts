import { beforeEach, describe, expect, it } from 'vitest';
import { openOrderflowDb, stateOf, storeStockSession } from '../../../src/main/db/orderflow';
import { openDb, type Db } from '../../../src/main/db/open';
import { InvezgoError } from '../../../src/main/invezgo/client';
import type { Log } from '../../../src/main/log';
import { createOrderflowOnDemand } from '../../../src/main/orderflow/ondemand';
import { writeOrderflowSettings } from '../../../src/main/orderflow/settings';
import { OF_RETRY_MINUTES } from '../../../src/shared/orderflow';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';
import { DATES, NOW } from '../../helpers/fake-arthara-client';
import { fakeInvezgo } from '../../helpers/fake-invezgo-client';

const silent: Log = { info() {}, warn() {}, error() {} };
const gone = (): InvezgoError => new InvezgoError('gone', 'Running trade data is not available', { status: 503 });

function market(codes: readonly string[]): Db {
  const db = openDb(':memory:');
  const series = Object.fromEntries(codes.map((code) => [
    code, DATES.map((t): Bar => ({ t, o: 1000, h: 1000, l: 1000, c: 1000, v: 2e6 })),
  ]));
  seedTickers(db, series);
  writeOrderflowSettings(db, { mode: 'daily' });
  return db;
}

let of: Db;
beforeEach(() => {
  of = openOrderflowDb(':memory:');
});

describe('createOrderflowOnDemand', () => {
  it('keeps fetching older sessions when recent dates answer 503 (gone) while older dates are known served', async () => {
    const db = market(['VOKS', 'BBCA']);
    // Another stock already has ok data on DATES[20], so dates above it are known to be within retention.
    storeStockSession(of, {
      code: 'BBCA', date: DATES[20], minimum: 200000,
      time: [{ minute: 540, buyVol: 500, sellVol: 100 }],
      price: [{ price: 1000, buyVol: 500, sellVol: 100, buyFreq: 1, sellFreq: 1 }],
      trades: [], cut: false,
    });
    const client = fakeInvezgo({
      // Newest 4 dates return 503 for VOKS; older dates succeed.
      orderflow: (q) => { if (q.code === 'VOKS' && q.date >= DATES[26]) throw gone(); },
    });
    let storedEvents = 0;
    const od = createOrderflowOnDemand({ db, of, client: () => client, now: () => NOW, log: silent, onStored: () => { storedEvents++; } });
    await od.ensure('VOKS');

    expect(stateOf(of, 'VOKS', DATES[29])).toBeNull();
    expect(stateOf(of, 'VOKS', DATES[25])).toBe('ok');
    expect(stateOf(of, 'VOKS', DATES[10])).toBe('ok');
    expect(storedEvents).toBeGreaterThan(10);
  });

  it('stops after three consecutive gone dates when no ok rows exist on or before them, notifies settled, and retries after cooldown', async () => {
    const db = market(['VOKS']);
    let clock = NOW.getTime();
    let failGone = true;
    const client = fakeInvezgo({
      orderflow: () => { if (failGone) throw gone(); },
    });
    let stored = 0, settled = 0;
    const od = createOrderflowOnDemand({
      db, of, client: () => client, now: () => new Date(clock), log: silent,
      onStored: () => { stored++; },
      onSettled: () => { settled++; },
    });

    await od.ensure('VOKS');
    expect(stored).toBe(0);
    expect(settled).toBe(1);
    expect(client.ofAsks.filter(q => q.read === 'time')).toHaveLength(3);

    // Still within retry cooldown: does not hammer Invezgo immediately.
    await od.ensure('VOKS');
    expect(client.ofAsks.filter(q => q.read === 'time')).toHaveLength(3);

    // After cooldown once Invezgo recovers: retries and stores data.
    failGone = false;
    clock += OF_RETRY_MINUTES * 60_000 + 1000;
    await od.ensure('VOKS');
    expect(stored).toBe(20);
    expect(stateOf(of, 'VOKS', DATES[29])).toBe('ok');
  });
});
