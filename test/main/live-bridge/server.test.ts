import { afterEach, describe, expect, it } from 'vitest';
import type { LiveBridgeUpdate } from '../../../src/shared/live-feed';
import { INDEX_CODE } from '../../../src/shared/data-types';
import { openDb } from '../../../src/main/db/open';
import { setJson } from '../../../src/main/db/settings';
import { storeFlowDay } from '../../../src/main/db/foreign-flow';
import { createConfluenceLookup } from '../../../src/main/live-bridge/confluence';
import { createLiveBridgeServer, type LiveBridgeServer } from '../../../src/main/live-bridge/server';
import { readLiveBridgeConfig, writeLiveBridgeConfig } from '../../../src/main/live-bridge/settings';
import { KEYS } from '../../../src/main/settings-keys';

const noopLog = { info: () => {}, warn: () => {}, error: () => {} };

describe('live-bridge HTTP server & settings', () => {
  let bridge: LiveBridgeServer | null = null;

  afterEach(async () => {
    if (bridge) {
      await bridge.close();
      bridge = null;
    }
  });

  it('persists config and rotates pairing token in SQLite', () => {
    const db = openDb(':memory:');
    try {
      const initial = readLiveBridgeConfig(db);
      expect(initial.enabled).toBe(false);
      expect(initial.port).toBe(17845);
      expect(initial.token.length).toBeGreaterThanOrEqual(32);

      // Second read keeps the exact same token
      expect(readLiveBridgeConfig(db).token).toBe(initial.token);

      const updated = writeLiveBridgeConfig(db, { enabled: true, port: 19001 });
      expect(updated.enabled).toBe(true);
      expect(updated.port).toBe(19001);
      expect(updated.token).toBe(initial.token);

      const rotated = writeLiveBridgeConfig(db, { regenerateToken: true });
      expect(rotated.token).not.toBe(initial.token);
      expect(readLiveBridgeConfig(db).token).toBe(rotated.token);
    } finally {
      db.close();
    }
  });

  it('enforces token auth and ingests orderbooks, ticks, and confluence-enriched radar alerts', async () => {
    const db = openDb(':memory:');
    setJson(db, KEYS.watchlist, ['BBCA']);
    db.prepare('INSERT INTO bars_daily (code, date, open, high, low, close, adj_close, volume) VALUES (?, ?, 7000, 7100, 6950, 7050, 7050, 1000)')
      .run(INDEX_CODE, 20261202);
    storeFlowDay(db, 20261202, [{ code: 'BBCA', buy: 1_500_000, sell: 500_000, avgPrice: 10000 }], '2026-12-02T10:00:00Z');
    db.prepare(
      `INSERT INTO patterns (code, tf, name, kind, bias, status, start_date, end_date, score, payload, engine_version, computed_through)
       VALUES ('BBCA', 'D', 'Cup & Handle', 'classic', 'bullish', 'breakout', 20261101, 20261202, 0.88, '{}', 'v1', 20261202)`,
    ).run();

    const updates: LiveBridgeUpdate[] = [];
    bridge = createLiveBridgeServer({
      appVersion: '0.7.3',
      log: noopLog,
      lookupConfluence: createConfluenceLookup(db),
      onUpdate: u => updates.push(u),
    });

    try {
      const token = 'test-secret-bridge-token-123456';
      const view = await bridge.applyConfig({ enabled: true, port: 0, token });
      expect(view.listening).toBe(true);
      expect(bridge.boundPort()).toBeGreaterThan(0);

      // Unauthorized request rejected
      const unauth = await bridge.dispatch({ method: 'GET', url: '/health' });
      expect(unauth.status).toBe(401);

      // Authorized health check succeeds
      const health = await bridge.dispatch({ method: 'GET', url: '/health', headers: { 'X-Bridge-Token': token } });
      expect(health.status).toBe(200);
      expect(health.json).toMatchObject({ ok: true, app: 'chartwizard', version: '0.7.3' });

      // Ingest an orderbook snapshot + live ticks + radar alert
      const ts = Date.UTC(2026, 11, 3, 3, 15, 0); // 10:15 WIB
      const ingestRes = await bridge.dispatch({
        method: 'POST',
        url: '/ingest',
        headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': token },
        body: JSON.stringify({
          orderbooks: [{
            code: 'BBCA',
            ts,
            lastPrice: 10100,
            change: 100,
            changePct: 1.0,
            prevClose: 10000,
            ara: 12000,
            arb: 8000,
            vwap: 10075,
            stats: { open: 10025, high: 10125, low: 10000, prev: 10000, ara: 12000, arb: 8000, lot: 120000, val: 121e9, avg: 10075, fBuy: 40e9, fSell: 25e9, freq: 4500 },
            bids: [{ price: 10100, lot: 5000, freq: 120, pct: 60 }, { price: 10075, lot: 8000, freq: 200, pct: 100 }],
            offers: [{ price: 10125, lot: 4500, freq: 95, pct: 55 }],
            totals: { bidFreq: 1200, bidLot: 50000, offerLot: 40000, offerFreq: 900, bidSharePct: 55, offerSharePct: 45 },
            events: [],
          }],
          ticks: [
            { code: 'BBCA', price: 10125, lot: 200, value: 202_500_000, side: 'BUY', ts: ts + 5000 },
            { code: 'BBRI', price: 4520, lot: 150, value: 67_800_000, side: 'SELL', ts: ts + 6000 },
          ],
          alerts: [
            {
              id: 'alert-bbca-1',
              code: 'BBCA',
              rule: 'WHALE_HAKA',
              label: 'WHALE HAKA',
              sentiment: 'bullish',
              severity: 'high',
              price: 10125,
              value: 520_000_000,
              lot: 513,
              changePct: 1.25,
              timeStr: '10:15:05',
              summary: 'Single HAKA • 513 lot',
              ts: ts + 5000,
              confluenceCount: 2,
              araBadge: null,
              quiet: false,
            },
          ],
        }),
      });
      expect(ingestRes.status).toBe(200);
      expect(ingestRes.json).toEqual({ ok: true, acceptedBooks: 1, acceptedTicks: 2, acceptedAlerts: 1 });

      // Duplicate alert ID is ignored
      const dupRes = await bridge.dispatch({
        method: 'POST',
        url: '/ingest',
        headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': token },
        body: JSON.stringify({
          alerts: [{ id: 'alert-bbca-1', code: 'BBCA', rule: 'WHALE_HAKA', label: 'WHALE HAKA', sentiment: 'bullish', severity: 'high', price: 10125, value: 520_000_000, lot: 513, changePct: 1.25, timeStr: '10:15:05', summary: 'dup', ts: ts + 5000, confluenceCount: 1, araBadge: null, quiet: false }],
        }),
      });
      expect(dupRes.json).toEqual({ ok: true, acceptedBooks: 0, acceptedTicks: 0, acceptedAlerts: 0 });

      // Wait for throttled flush
      await new Promise(r => setTimeout(r, 240));
      const snap = bridge.snapshot();
      expect(snap.view.booksReceived).toBe(1);
      expect(snap.view.ticksReceived).toBe(2);
      expect(snap.view.alertsReceived).toBe(1);
      expect(snap.orderbooks).toHaveLength(1);
      expect(snap.recentTicks.BBCA).toHaveLength(1);
      expect(snap.alerts).toHaveLength(1);
      expect(snap.alerts[0].cw).toEqual({
        inWatchlist: true,
        pattern: { name: 'Cup & Handle', bias: 'bullish', status: 'breakout', score: 0.88 },
        foreign5d: 10_000_000_000,
      });

      const bbcaQuote = snap.quotes.find(q => q.code === 'BBCA');
      expect(bbcaQuote?.lastPrice).toBe(10125);
      expect(bbcaQuote?.high).toBe(10125);
      expect(bbcaQuote?.hasSessionVolume).toBe(true);
      expect(bbcaQuote?.volumeShares).toBe(12_000_000);
      expect(bbcaQuote?.minutes).toHaveLength(1);
      expect(bbcaQuote?.minutes[0].v).toBe(20_000);

      const bbriQuote = snap.quotes.find(q => q.code === 'BBRI');
      expect(bbriQuote?.lastPrice).toBe(4520);
      expect(bbriQuote?.hasSessionVolume).toBe(false);
      expect(bbriQuote?.volumeShares).toBe(15_000);

      // Ensure renderer update callback received coalesced orderbooks, quotes, ticks, and enriched alerts
      expect(updates.some(u => (u.orderbooks?.length ?? 0) === 1 && (u.quotes?.length ?? 0) === 2 && (u.ticks?.length ?? 0) === 2 && (u.alerts?.length ?? 0) === 1)).toBe(true);

      // Remove orderbook via Bearer auth
      const rmRes = await bridge.dispatch({
        method: 'POST',
        url: '/ingest',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ removedBooks: ['BBCA'] }),
      });
      expect(rmRes.status).toBe(200);
      expect(bridge.snapshot().orderbooks).toHaveLength(0);

      // Disabling closes the listener cleanly
      const offView = await bridge.applyConfig({ enabled: false, port: 0, token });
      expect(offView.listening).toBe(false);
      expect(bridge.boundPort()).toBeNull();
    } finally {
      db.close();
    }
  });
});
