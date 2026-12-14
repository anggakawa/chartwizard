import { expect, it } from 'vitest';
import { registerIpc } from '../../../src/main/ipc/register';
import type { Log } from '../../../src/main/log';
import { INVOKE_CHANNELS, type IdxInvoke } from '../../../src/shared/ipc';
import { captureLog } from '../../helpers/log';

type Bound = Map<string, (event: unknown, ...args: any[]) => unknown>;

/** Registers an `IdxInvoke` whose every method `m` is `fn(m)` on a fake `ipcMain` and returns the channels it bound. */
function bind(fn: (method: string) => (...a: any[]) => unknown, log: Log): Bound {
  const bound: Bound = new Map();
  const h = Object.fromEntries(Object.keys(INVOKE_CHANNELS).map(m => [m, fn(m)])) as unknown as IdxInvoke;
  registerIpc({ handle: (channel, f) => { bound.set(channel, f); } }, h, log);
  return bound;
}

it('registerIpc binds one handler per channel and passes arguments through', async () => {
  const calls: unknown[][] = [];
  const bound = bind(m => async (...a: unknown[]) => { calls.push([m, ...a]); return m; }, captureLog().log);
  expect([...bound.keys()].sort()).toEqual(Object.values(INVOKE_CHANNELS).sort());
  expect(await bound.get('chart:load')!({}, { code: 'BBCA', tf: 'D', adjusted: true })).toBe('loadChart');
  expect(calls).toEqual([['loadChart', { code: 'BBCA', tf: 'D', adjusted: true }]]);
});
it('a failing handler is logged and rethrown to the renderer', async () => {
  const cap = captureLog(); const bound = bind(() => async () => { throw new Error('boom'); }, cap.log);
  await expect(bound.get('sync:now')!({})).rejects.toThrow('boom');
  expect(cap.lines).toEqual(['error ipc sync:now failed']);
});
it('the logged failure carries the original error, also when the handler throws before returning a promise', async () => {
  const boom = new Error('boom');
  const logged: unknown[][] = [];
  const log: Log = { info: () => {}, warn: () => {}, error: (...a) => { logged.push(a); } };
  const bound = bind(() => () => { throw boom; }, log);
  await expect(bound.get('status:get')!({})).rejects.toBe(boom);
  expect(logged).toEqual([['ipc status:get failed', boom]]);
});
