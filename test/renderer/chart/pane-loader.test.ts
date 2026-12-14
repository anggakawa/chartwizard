import { expect, it } from 'vitest';
import { createPaneLoader, type PaneLoad } from '../../../src/renderer/chart/pane-loader';
import type { ChartPayload, ChartRequest } from '../../../src/shared/ipc';

function fakeFetch() {
  const calls: { req: ChartRequest; resolve(p: ChartPayload): void; reject(e: unknown): void }[] = [];
  const fetch = (req: ChartRequest) => new Promise<ChartPayload>((resolve, reject) => calls.push({ req, resolve, reject }));
  return { calls, fetch };
}
const payloadFor = (req: ChartRequest) => ({ ...req, name: '', rsiPeriod: 14, bars: [], hits: [], detectorErrors: [], live: null, notice: null, flow: { state: 'off' }, orderflow: { state: 'off', fetching: false } }) as ChartPayload;
const tok = (code: string, version = 'v1') => ({ req: { code, tf: 'D' as const, adjusted: true }, version });
const flush = () => new Promise(r => setTimeout(r, 0));

/** A loader over a fake fetch, and the last value `onChange` reported (an empty list before any change). */
function setup() {
  const f = fakeFetch();
  let last: readonly PaneLoad[] = [];
  let changes = 0;
  const loader = createPaneLoader(f.fetch, loads => { last = loads; changes++; });
  return { ...f, loader, last: () => last, changes: () => changes };
}

it('loads each shown pane once, and only changed panes again', () => {
  const { calls, loader } = setup();
  loader.update([tok('A'), tok('B'), null, null]);
  expect(calls.map(c => c.req.code)).toEqual(['A', 'B']);
  loader.update([tok('A'), tok('B'), null, null]);
  expect(calls).toHaveLength(2);
  loader.update([tok('A'), tok('C'), null, null]);
  expect(calls.map(c => c.req.code)).toEqual(['A', 'B', 'C']);
  loader.update([tok('A', 'v2'), tok('C'), null, null]);
  expect(calls.map(c => c.req.code)).toEqual(['A', 'B', 'C', 'A']);
});

it('a late response for an older request is dropped', async () => {
  const { calls, loader, last } = setup();
  loader.update([tok('A'), null, null, null]);
  loader.update([tok('B'), null, null, null]);
  calls[1].resolve(payloadFor(calls[1].req));
  await flush();
  calls[0].resolve(payloadFor(calls[0].req));
  await flush();
  expect(last()[0].loaded?.payload.code).toBe('B');
});

it('an error stays in its pane', async () => {
  const { calls, loader, last } = setup();
  loader.update([tok('A'), tok('B'), null, null]);
  calls[1].reject(new Error('boom'));
  calls[0].resolve(payloadFor(calls[0].req));
  await flush();
  expect(last()[0].loaded?.payload.code).toBe('A');
  expect(last()[0].error).toBeNull();
  expect(last()[1].loaded).toBeNull();
  expect(last()[1].error).toBe('boom');
  loader.update([tok('A'), tok('C'), null, null]);
  calls[2].resolve(payloadFor(calls[2].req));
  await flush();
  expect(last()[1].loaded?.payload.code).toBe('C');
  expect(last()[1].error).toBeNull();
});

it('each pane counts its own loads', async () => {
  const { calls, loader, last } = setup();
  loader.update([tok('A'), tok('X'), null, null]);
  loader.update([tok('B'), tok('X'), null, null]);
  loader.update([tok('C'), tok('X'), null, null]);
  expect(loader.lastLoad(0)).toBe(3);
  expect(loader.lastLoad(1)).toBe(1);
  expect(loader.lastLoad(2)).toBe(0);
  calls[1].resolve(payloadFor(calls[1].req));      // pane 1's only load
  await flush();
  expect(last()[1].loaded?.load).toBe(1);
});

it('a pane shown again loads again', () => {
  const { calls, loader } = setup();
  loader.update([tok('A'), tok('B'), null, null]);
  loader.update([tok('A'), null, null, null]);
  loader.update([tok('A'), tok('B'), null, null]);
  expect(calls.filter(c => c.req.code === 'B')).toHaveLength(2);
});

it('nothing reports after dispose', async () => {
  const { calls, loader, changes } = setup();
  loader.update([tok('A'), null, null, null]);
  loader.dispose();
  calls[0].resolve(payloadFor(calls[0].req));
  await flush();
  expect(changes()).toBe(0);
});

it('a pane hidden while loading drops that response', async () => {
  const { calls, loader, last, changes } = setup();
  loader.update([tok('A'), tok('B'), null, null]);
  loader.update([tok('A'), null, null, null]);
  calls[1].resolve(payloadFor(calls[1].req));
  await flush();
  expect(changes()).toBe(0);
  expect(last()).toEqual([]);
  loader.update([tok('A'), tok('B'), null, null]);
  expect(calls.filter(c => c.req.code === 'B')).toHaveLength(2);
  expect(loader.lastLoad(1)).toBe(2);
});

it('an error names the chart that failed, and a later chart clears it', async () => {
  const { calls, loader, last } = setup();
  loader.update([tok('A'), null, null, null]);
  calls[0].reject(new Error('boom'));
  await flush();
  expect(last()[0]).toEqual({ loaded: null, error: 'boom', errorKey: 'A:D:adj' });
  loader.update([tok('B'), null, null, null]);
  calls[1].resolve(payloadFor(calls[1].req));
  await flush();
  expect(last()[0].error).toBeNull();
  expect(last()[0].errorKey).toBeNull();
});
