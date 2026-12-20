import { describe, expect, it, vi } from 'vitest';
import { createTakerDays } from '../../../src/main/crypto-live/taker-days';
import type { DataProvider, TakerBar } from '../../../src/main/providers/types';

const DAYS: TakerBar[] = [{ t: 20261219, buy: 70, sell: 30 }];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const providerOf = (takerDays: (code: string) => Promise<TakerBar[] | null>): DataProvider =>
  ({ takerDays } as unknown as DataProvider);

describe('createTakerDays', () => {
  it('makes one request for two charts asking at once', async () => {
    const answer = deferred<TakerBar[]>();
    const takerDays = vi.fn(() => answer.promise);
    const load = createTakerDays({ provider: () => providerOf(takerDays), now: () => 0, warn: () => {} });
    const first = load('BTC-USD.CC');
    const second = load('BTC-USD.CC');
    expect(takerDays).toHaveBeenCalledTimes(1);
    answer.resolve(DAYS);
    expect(await first).toEqual({ state: 'ok', days: DAYS });
    expect(await second).toEqual({ state: 'ok', days: DAYS });
    expect(takerDays).toHaveBeenCalledTimes(1);
  });

  it('keeps an answer for an hour, then asks again', async () => {
    let now = 0;
    const takerDays = vi.fn(async () => DAYS);
    const load = createTakerDays({ provider: () => providerOf(takerDays), now: () => now, warn: () => {} });
    expect(await load('BTC-USD.CC')).toEqual({ state: 'ok', days: DAYS });
    now = 3_599_999;
    expect(await load('BTC-USD.CC')).toEqual({ state: 'ok', days: DAYS });
    expect(takerDays).toHaveBeenCalledTimes(1);
    now = 3_600_000;
    expect(await load('BTC-USD.CC')).toEqual({ state: 'ok', days: DAYS });
    expect(takerDays).toHaveBeenCalledTimes(2);
  });

  it('asks a failed coin again after a minute', async () => {
    let now = 0;
    let failing = true;
    const takerDays = vi.fn(async () => {
      if (failing) throw new Error('down');
      return DAYS;
    });
    const warns: string[] = [];
    const load = createTakerDays({ provider: () => providerOf(takerDays), now: () => now, warn: m => { warns.push(m); } });
    expect(await load('BTC-USD.CC')).toEqual({ state: 'failed' });
    expect(warns).toHaveLength(1);
    now = 59_999;
    expect(await load('BTC-USD.CC')).toEqual({ state: 'failed' });
    expect(takerDays).toHaveBeenCalledTimes(1);
    failing = false;
    now = 60_000;
    expect(await load('BTC-USD.CC')).toEqual({ state: 'ok', days: DAYS });
    expect(takerDays).toHaveBeenCalledTimes(2);
  });

  it('gives failed now for a slow answer and keeps that answer for the next load', async () => {
    const answer = deferred<TakerBar[]>();
    const takerDays = vi.fn(() => answer.promise);
    let now = 0;
    const load = createTakerDays({ provider: () => providerOf(takerDays), now: () => now, warn: () => {}, waitMs: 5 });
    expect(await load('BTC-USD.CC')).toEqual({ state: 'failed' });
    answer.resolve(DAYS);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(await load('BTC-USD.CC')).toEqual({ state: 'ok', days: DAYS });
    expect(takerDays).toHaveBeenCalledTimes(1);
  });
});
