import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveBridgeSnapshot, LiveBridgeUpdate, LiveBridgeView, LiveTick, LiveTickerQuote } from '../../src/shared/live-feed';
import { createLiveStore } from '../../src/main/live-bridge/store';

// The renderer store is module state read through hooks; run the hooks as plain reads.
vi.mock('react', () => ({
  useSyncExternalStore: (_sub: unknown, get: () => unknown) => get(),
  useRef: (init: unknown) => ({ current: init }),
  useEffect: () => {},
}));

const TS = Date.UTC(2026, 11, 3, 3, 15, 0);
const VIEW: LiveBridgeView = {
  enabled: true, port: 1, token: 't', listening: true, error: null, lastSeenAt: null,
  activeOrderbooks: [], ticksReceived: 0, booksReceived: 0, alertsReceived: 0,
};
const tick = (code: string, price: number, i = 0): LiveTick => ({ code, price, lot: 1, value: price * 100, side: 'BUY', ts: TS + i * 1000 });
const emptySnap = (): LiveBridgeSnapshot => ({ view: VIEW, orderbooks: [], quotes: [], alerts: [], recentTicks: {} });

async function loadRenderer(snapshot: LiveBridgeSnapshot) {
  vi.resetModules();
  let handler: (u: LiveBridgeUpdate) => void = () => {};
  vi.stubGlobal('window', {
    idx: {
      onLiveBridge: (cb: (u: LiveBridgeUpdate) => void) => { handler = cb; },
      getLiveBridge: () => Promise.resolve(snapshot),
    },
  });
  const mod = await import('../../src/renderer/live-feed');
  mod.useLiveBridgeView(); // starts the subscription and requests the snapshot
  await Promise.resolve();
  await Promise.resolve();
  const codes = ['BBCA', 'BBRI', 'GOTO'];
  return {
    push: (u: LiveBridgeUpdate) => handler(u),
    state: () => ({
      ticks: Object.fromEntries(codes.map(c => [c, mod.useLiveTicks(c)])),
      quotes: mod.useLiveQuotesForCodes(codes),
    }),
  };
}

describe('renderer live feed update handling', () => {
  beforeEach(() => { vi.unstubAllGlobals(); });

  it('honours removedQuotes and resetTicks', async () => {
    const q = (code: string): LiveTickerQuote => ({
      code, date: 20261203, asOf: 1, lastPrice: 1, open: 1, high: 1, low: 1, volumeShares: 0, hasSessionVolume: false,
      prevClose: null, changePct: null, lastSide: null, minutes: [],
    });
    const r = await loadRenderer({ ...emptySnap(), quotes: [q('BBCA'), q('GOTO')], recentTicks: { BBCA: [tick('BBCA', 1)], GOTO: [tick('GOTO', 2)] } });
    r.push({ view: VIEW, removedQuotes: ['GOTO'], resetTicks: ['BBCA'], ticks: [tick('BBCA', 7)] });
    const s = r.state();
    expect(Object.keys(s.quotes)).toEqual(['BBCA']);
    expect(s.ticks.BBCA.map(t => t.price)).toEqual([7]);
    expect(s.ticks.GOTO.map(t => t.price)).toEqual([2]);
  });

  it("after clear('arthara') the renderer equals a fresh snapshot of the store", async () => {
    const updates: LiveBridgeUpdate[] = [];
    const store = createLiveStore({ emit: u => updates.push(u), now: () => TS });
    store.ingest('bridge', { ticks: [tick('BBCA', 10000), tick('BBCA', 10010, 1), tick('BBRI', 4500, 2)] });
    store.ingest('arthara', { ticks: [tick('BBCA', 10100, 3), tick('GOTO', 60, 4)] });
    store.flush();
    const before = store.snapshot();

    const live = await loadRenderer(before);
    updates.length = 0;
    store.clear('arthara');
    for (const u of updates) live.push(u);
    // Later bridge prints keep appending after the reset tape.
    store.ingest('bridge', { ticks: [tick('BBCA', 10020, 5)] });
    store.flush();
    for (const u of updates.slice(1)) live.push(u);

    const fresh = await loadRenderer(store.snapshot());
    expect(live.state()).toEqual(fresh.state());
    expect(live.state().ticks.BBCA.map(t => t.price)).toEqual([10000, 10010, 10020]);
    expect(Object.keys(live.state().quotes).sort()).toEqual(['BBCA', 'BBRI']);
  });
});
