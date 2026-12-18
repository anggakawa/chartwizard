import { describe, expect, it, vi } from 'vitest';
import { fromStore } from '../../../src/main/intraday/bars';
import { createIntraday, IDX_ONLY, INTRADAY_BACKOFF_MAX_MS, NEEDS_NOTICE, NEEDS_YAHOO } from '../../../src/main/intraday/load';
import type { IntradayDeps } from '../../../src/main/intraday/load';
import type { DataProvider } from '../../../src/main/providers/types';
import type { IntradayTf, StoreSource } from '../../../src/shared/intraday';
import type { Bar } from '../../../src/shared/types';

const BARS: Bar[] = [{ t: 202611101000, o: 1, h: 2, l: 1, c: 2, v: 3 }];

function make(over: Partial<IntradayDeps> = {}) {
  let clock = Date.UTC(2026, 10, 10, 3, 0, 0);
  const warnings: string[] = [];
  const fetch = vi.fn(async () => ({ bars: BARS, asOf: 100 }));
  const provider = { intraday: fetch } as unknown as DataProvider;
  const intraday = createIntraday({
    now: () => new Date(clock),
    log: { info: () => {}, warn: (m: string) => warnings.push(m), error: () => {} },
    provider: () => provider,
    ...over,
  });
  return { intraday, fetch, warnings, provider, advance: (ms: number) => { clock += ms; } };
}

describe('createIntraday', () => {
  it('refuses a non-IDX code and whatever the provider gate says, without a request', async () => {
    await expect(make().intraday.load('AAPL.US', '5m')).rejects.toThrow(IDX_ONLY);
    await expect(make({ provider: () => NEEDS_NOTICE }).intraday.load('BBCA', '5m')).rejects.toThrow(NEEDS_NOTICE);
    await expect(make({ provider: () => ({ id: 'eodhd' }) as DataProvider }).intraday.load('BBCA', '5m')).rejects.toThrow(NEEDS_YAHOO);
  });

  it('serves a result for 55 seconds, then asks again', async () => {
    const { intraday, fetch, advance } = make();
    await intraday.load('BBCA', '15m'); advance(54_999); await intraday.load('BBCA', '15m');
    expect(fetch).toHaveBeenCalledTimes(1);
    advance(1); await intraday.load('BBCA', '15m');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('shares one request between loads made together, and keys by code and timeframe', async () => {
    const { intraday, fetch } = make();
    const [a, b] = await Promise.all([intraday.load('BBCA', '15m'), intraday.load('BBCA', '15m')]);
    expect(a).toEqual({ bars: BARS, asOf: 100, notice: null }); expect(b).toEqual(a);
    await intraday.load('BBCA', '1h'); await intraday.load('TLKM', '15m');
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('keeps the last result when a refresh fails, says so, and asks again after 55 seconds', async () => {
    const { intraday, fetch, advance } = make();
    await intraday.load('BBCA', '15m'); advance(60_000);
    fetch.mockRejectedValueOnce(new Error('Yahoo Finance 429 on chart/BBCA.JK'));
    const failed = { bars: BARS, asOf: 100, notice: 'Could not refresh BBCA: Yahoo Finance 429 on chart/BBCA.JK' };
    expect(await intraday.load('BBCA', '15m')).toEqual(failed);
    advance(54_999);
    expect(await intraday.load('BBCA', '15m')).toEqual(failed);
    expect(fetch).toHaveBeenCalledTimes(2);
    advance(1);
    expect(await intraday.load('BBCA', '15m')).toEqual({ bars: BARS, asOf: 100, notice: null });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('doubles the wait after each failure in a row, up to 15 minutes', async () => {
    const { intraday, fetch, advance } = make();
    await intraday.load('BBCA', '15m'); advance(60_000);
    fetch.mockRejectedValue(new Error('429'));
    await intraday.load('BBCA', '15m'); advance(55_000);
    await intraday.load('BBCA', '15m'); expect(fetch).toHaveBeenCalledTimes(3); // the second failure
    advance(109_999); await intraday.load('BBCA', '15m'); expect(fetch).toHaveBeenCalledTimes(3);
    advance(1); await intraday.load('BBCA', '15m'); expect(fetch).toHaveBeenCalledTimes(4);
    // Many failures later the wait stops growing.
    for (let i = 0; i < 12; i++) { advance(INTRADAY_BACKOFF_MAX_MS); await intraday.load('BBCA', '15m'); }
    expect(fetch).toHaveBeenCalledTimes(16);
    advance(INTRADAY_BACKOFF_MAX_MS - 1); await intraday.load('BBCA', '15m'); expect(fetch).toHaveBeenCalledTimes(16);
    advance(1); await intraday.load('BBCA', '15m'); expect(fetch).toHaveBeenCalledTimes(17);
  });

  it('throws and logs when the first fetch fails, and throws the same error without asking or logging inside the wait', async () => {
    const { intraday, fetch, warnings, advance } = make();
    const offline = new Error('offline');
    fetch.mockRejectedValueOnce(offline);
    await expect(intraday.load('BBCA', '15m')).rejects.toThrow('offline');
    expect(warnings).toEqual([expect.stringContaining('BBCA 15m')]);
    advance(30_000);
    await expect(intraday.load('BBCA', '15m')).rejects.toBe(offline);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(warnings).toHaveLength(1);
  });

  it('starts the count again after a success', async () => {
    const { intraday, fetch, advance } = make();
    fetch.mockRejectedValueOnce(new Error('a')).mockRejectedValueOnce(new Error('b'));
    await expect(intraday.load('BBCA', '15m')).rejects.toThrow('a'); advance(55_000);
    await expect(intraday.load('BBCA', '15m')).rejects.toThrow('b'); advance(110_000);
    await intraday.load('BBCA', '15m'); expect(fetch).toHaveBeenCalledTimes(3); // success
    advance(55_000);
    fetch.mockRejectedValueOnce(new Error('c'));
    expect((await intraday.load('BBCA', '15m')).notice).toBe('Could not refresh BBCA: c');
    advance(55_000); await intraday.load('BBCA', '15m'); expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('checks the gate before the wait', async () => {
    const m = make();
    let gate: DataProvider | string = m.provider;
    const { intraday } = make({ provider: () => gate });
    m.fetch.mockRejectedValueOnce(new Error('offline'));
    await expect(intraday.load('BBCA', '15m')).rejects.toThrow('offline');
    gate = NEEDS_NOTICE;
    await expect(intraday.load('BBCA', '15m')).rejects.toThrow(NEEDS_NOTICE);
  });

  it('forgets a failure when its kept result is dropped, and keeps at most 16 failures with nothing kept', async () => {
    const { intraday, fetch, advance } = make();
    await intraday.load('BBCA', '5m'); advance(60_000);
    fetch.mockRejectedValueOnce(new Error('429'));
    expect((await intraday.load('BBCA', '5m')).notice).toBe('Could not refresh BBCA: 429');
    for (let i = 0; i < 16; i++) await intraday.load(`K${i}`, '5m'); // the 17th kept key drops BBCA's result
    expect(fetch).toHaveBeenCalledTimes(18);
    expect(await intraday.load('BBCA', '5m')).toEqual({ bars: BARS, asOf: 100, notice: null }); // asks, inside what was the wait
    expect(fetch).toHaveBeenCalledTimes(19);

    fetch.mockRejectedValue(new Error('offline'));
    for (let i = 0; i < 17; i++) await expect(intraday.load(`F${i}`, '5m')).rejects.toThrow('offline');
    expect(fetch).toHaveBeenCalledTimes(36);
    await expect(intraday.load('F16', '5m')).rejects.toThrow('offline'); expect(fetch).toHaveBeenCalledTimes(36); // still waiting
    await expect(intraday.load('F0', '5m')).rejects.toThrow('offline'); expect(fetch).toHaveBeenCalledTimes(37); // forgotten
  });

  it('keeps the 16 most recently fetched keys', async () => {
    const { intraday, fetch } = make();
    for (let i = 0; i < 17; i++) await intraday.load(`T${i}`, '5m');
    await intraday.load('T16', '5m'); expect(fetch).toHaveBeenCalledTimes(17); // still kept
    await intraday.load('T0', '5m'); expect(fetch).toHaveBeenCalledTimes(18); // dropped
  });

  it('refuses once the provider gate closes, even with a result kept', async () => {
    const m = make();
    let gate: DataProvider | string = m.provider;
    const { intraday } = make({ provider: () => gate });
    await intraday.load('BBCA', '15m');
    gate = NEEDS_YAHOO;
    await expect(intraday.load('BBCA', '15m')).rejects.toThrow(NEEDS_YAHOO);
  });

  describe('with the add-on', () => {
    const ADDON_BARS: Bar[] = [{ t: 202611110900, o: 9, h: 9, l: 9, c: 9, v: 9 }];

    it('fetches from the add-on instead of the provider, with no Yahoo gate', async () => {
      const addonFetch = vi.fn(async () => ({ bars: ADDON_BARS, asOf: null }));
      const { intraday, fetch } = make({ provider: () => NEEDS_NOTICE, addon: () => addonFetch });
      expect(await intraday.load('BBCA', '15m')).toEqual({ bars: ADDON_BARS, asOf: null, notice: null, vendor: 'arthara' });
      // A kept result is the add-on's too, and credited as such.
      expect(await intraday.load('BBCA', '15m')).toMatchObject({ vendor: 'arthara' });
      expect(addonFetch).toHaveBeenCalledTimes(1);
      expect(addonFetch).toHaveBeenCalledWith('BBCA', '15m');
      expect(fetch).not.toHaveBeenCalled();
      await expect(make({ addon: () => addonFetch }).intraday.load('AAPL.US', '5m')).rejects.toThrow(IDX_ONLY);
    });

    it('uses the provider while the add-on is not wanted, and keeps their results apart', async () => {
      let on = false;
      const addonFetch = vi.fn(async () => ({ bars: ADDON_BARS, asOf: null }));
      const { intraday, fetch } = make({ addon: () => (on ? addonFetch : null) });
      expect((await intraday.load('BBCA', '15m')).bars).toEqual(BARS);
      on = true;
      expect(await intraday.load('BBCA', '15m')).toMatchObject({ bars: ADDON_BARS, vendor: 'arthara' });   // not the provider's kept result
      on = false;
      const provider = await intraday.load('BBCA', '15m');
      expect(provider.bars).toEqual(BARS);
      expect(provider.vendor).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(addonFetch).toHaveBeenCalledTimes(1);
    });

    it('fails the way a provider failure does, without falling back to the provider', async () => {
      const addonFetch = vi.fn(async (): Promise<{ bars: Bar[]; asOf: number | null }> => { throw new Error('relay down'); });
      const { intraday, fetch, warnings } = make({ addon: () => addonFetch });
      await expect(intraday.load('BBCA', '15m')).rejects.toThrow('relay down');
      expect(fetch).not.toHaveBeenCalled();
      expect(warnings).toEqual(['BBCA 15m: relay down']);
    });

    it('passes the timeframe to addon(tf) so 1m can load history from the provider while 5m+ uses the add-on', async () => {
      const addonFetch = vi.fn(async () => ({ bars: ADDON_BARS, asOf: null }));
      const { intraday, fetch } = make({ addon: (tf) => (tf === '1m' ? null : addonFetch) });
      const m1 = await intraday.load('BBCA', '1m');
      expect(m1.bars).toEqual(BARS);
      expect(m1.vendor).toBeUndefined();
      expect(fetch).toHaveBeenCalledWith('BBCA', '1m');
      expect(addonFetch).not.toHaveBeenCalled();
      const m5 = await intraday.load('BBCA', '5m');
      expect(m5).toMatchObject({ bars: ADDON_BARS, vendor: 'arthara' });
      expect(addonFetch).toHaveBeenCalledWith('BBCA', '5m');
    });
  });

  describe('stored history', () => {
    const OLDER: Bar[] = [
      { t: 202611090900, o: 10, h: 11, l: 9, c: 10, v: 100 },
      { t: 202611090905, o: 11, h: 12, l: 10, c: 11, v: 200 },
    ];

    it('a load prepends stored bars older than the fetched window', async () => {
      const stored = vi.fn((_code: string, _tf: IntradayTf, _source: StoreSource) => [
        ...OLDER,
        BARS[0],                                                          // same minute as the fetch: dropped
        { t: BARS[0].t + 5, o: 9, h: 9, l: 9, c: 9, v: 9 },               // newer than the fetch: dropped
      ]);
      const { intraday, fetch } = make({ stored });
      expect((await intraday.load('BBCA', '5m')).bars).toEqual([...OLDER, ...BARS]);
      expect(stored).toHaveBeenCalledWith('BBCA', '5m', 'yahoo');
      // The merged bars are kept, so a refresh inside the TTL does not read the store again.
      expect((await intraday.load('BBCA', '5m')).bars).toEqual([...OLDER, ...BARS]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(stored).toHaveBeenCalledTimes(1);
    });

    it('a load ignores stored bars from the other source', async () => {
      const stored = vi.fn((_code: string, _tf: IntradayTf, source: StoreSource) => (source === 'arthara' ? OLDER : []));
      const viaProvider = make({ stored });
      expect((await viaProvider.intraday.load('BBCA', '5m')).bars).toEqual(BARS);
      expect(stored).toHaveBeenCalledWith('BBCA', '5m', 'yahoo');
      const viaAddon = make({ stored, addon: () => async () => ({ bars: BARS, asOf: 100 }) });
      expect((await viaAddon.intraday.load('BBCA', '5m')).bars).toEqual([...OLDER, ...BARS]);
      expect(stored).toHaveBeenLastCalledWith('BBCA', '5m', 'arthara');
    });

    it('a 15m load builds stored history from stored 5m', async () => {
      const fiveMin: Bar[] = [
        { t: 202612180900, o: 100, h: 102, l: 99, c: 101, v: 10 },
        { t: 202612180905, o: 101, h: 105, l: 100, c: 104, v: 20 },
        { t: 202612180910, o: 104, h: 104, l: 98, c: 99, v: 30 },
        { t: 202612180915, o: 99, h: 101, l: 97, c: 100, v: 40 },
      ];
      const fetched15m: Bar[] = [{ t: 202612180930, o: 100, h: 103, l: 99, c: 102, v: 50 }];
      const stored = vi.fn((_code: string, tf: IntradayTf, source: StoreSource) => (source === 'yahoo' ? fromStore(fiveMin, tf) : []));
      const { intraday, fetch } = make({ stored });
      fetch.mockResolvedValueOnce({ bars: fetched15m, asOf: 100 });
      const r = await intraday.load('BBCA', '15m');
      expect(r.bars).toEqual([...fromStore(fiveMin, '15m'), ...fetched15m]);
      expect(r.bars.map(b => b.t)).toEqual([202612180900, 202612180915, 202612180930]);
      expect(fetch).toHaveBeenCalledWith('BBCA', '15m');
      expect(stored).toHaveBeenCalledWith('BBCA', '15m', 'yahoo');
    });

    it('a 1m load never reads the store', async () => {
      const stored = vi.fn((_code: string, _tf: IntradayTf, _source: StoreSource) => OLDER);
      const { intraday } = make({ stored });
      expect((await intraday.load('BBCA', '1m')).bars).toEqual(BARS);
      expect(stored).not.toHaveBeenCalled();
    });
  });
});
