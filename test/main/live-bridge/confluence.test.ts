import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { upsertBars } from '../../../src/main/db/bars';
import { openDb, type Db } from '../../../src/main/db/open';
import { setJson } from '../../../src/main/db/settings';
import { createConfluenceLookup } from '../../../src/main/live-bridge/confluence';
import { createLiveBridgeServer } from '../../../src/main/live-bridge/server';
import { KEYS } from '../../../src/main/settings-keys';
import type { StoredBar } from '../../../src/shared/data-types';

const noopLog = { info: () => {}, warn: () => {}, error: () => {} };

function seedDailyUptrend(db: Db, code: string, count = 80): void {
  const rows: StoredBar[] = [];
  for (let i = 0; i < count; i++) {
    const c = 200 + i * 2;
    rows.push({
      code,
      date: 20260101 + i,
      open: c - 2,
      high: c + 4,
      low: c - 4,
      close: c,
      adjClose: c,
      volume: 15_000_000,
      suspect: false,
    });
  }
  upsertBars(db, rows);
}

describe('live-bridge signal confluence enrichment', () => {
  let db: Db;

  beforeEach(() => {
    db = openDb(':memory:');
    seedDailyUptrend(db, 'DEWA', 80);
    setJson(db, KEYS.watchlist, ['DEWA']);
  });

  afterEach(() => {
    db.close();
  });

  it('enriches incoming Radar alerts with daily trend, indicators, orderbook VWAP, and Scalp/Swing grades', async () => {
    const server = createLiveBridgeServer({
      appVersion: '0.8.0',
      log: noopLog,
      lookupConfluence: createConfluenceLookup(db),
      onUpdate: () => {},
    });
    await server.applyConfig({ enabled: false, port: 0, token: 'secret-token' });

    // Ingest live orderbook first so VWAP & pressure are live in server memory
    const bookRes = await server.dispatch({
      method: 'POST',
      url: '/ingest',
      headers: { 'x-bridge-token': 'secret-token' },
      body: JSON.stringify({
        orderbooks: [{
          code: 'DEWA',
          lastPrice: 364,
          prevClose: 356,
          vwap: 358,
          ara: 444,
          arb: 304,
          bids: [{ price: 362, lot: 20_000, freq: 120 }],
          offers: [{ price: 364, lot: 10_000, freq: 80 }],
          totals: { bidLot: 80_000, offerLot: 40_000, bidFreq: 500, offerFreq: 300 },
          summary: {
            top3BidShare: 0.66,
            totalBidShare: 0.67,
            pressureLabel: 'Bid Dominant',
            whaleBidPrices: [362],
            whaleOfferPrices: [],
            clearBestOfferVal: 0,
            clearBestBidVal: 0,
            buyVal60s: 2_000_000_000,
            sellVal60s: 400_000_000,
            netVal60s: 1_600_000_000,
            prints60s: 45,
          },
          events: [],
        }],
        alerts: [{
          id: 'alert-dewa-1',
          code: 'DEWA',
          rule: 'HAKA_IGNITION',
          label: 'HAKA Ignition',
          sentiment: 'bullish',
          severity: 'high',
          price: 364,
          value: 1_200_000_000,
          lot: 33_000,
          changePct: 2.25,
          timeStr: '09:58:20',
          summary: 'Aggressive HAKA sweep across 2 ticks',
        }],
      }),
    });

    expect(bookRes.status).toBe(200);
    const snap = server.snapshot();
    expect(snap.alerts).toHaveLength(1);
    const enriched = snap.alerts[0];
    expect(enriched.cw?.inWatchlist).toBe(true);
    expect(enriched.cw?.tech).toBeDefined();
    expect(enriched.cw?.tech?.dir).toBe('up');
    expect(enriched.cw?.tech?.maStack).toBe('bullish');
    expect(enriched.cw?.tech?.aboveVwap).toBe(true);
    expect(enriched.cw?.tech?.rsi).not.toBeNull();
    expect(['A', 'B']).toContain(enriched.cw?.tech?.scalp.grade);
    expect(['A', 'B']).toContain(enriched.cw?.tech?.swing.grade);
  });
});
