import { expect, it, vi } from 'vitest';
import { BOOK_EVENT, INVOKE_CHANNELS, LIVE_BRIDGE_EVENT, PAPER_EVENT, STATUS_EVENT, type AppStatus, type IdxApi, type PaperEvalResponse } from '../../../src/shared/ipc';
import type { LiveBridgeUpdate } from '../../../src/shared/live-feed';

const electron = vi.hoisted(() => ({
  exposeInMainWorld: vi.fn(),
  invoke: vi.fn(async (..._a: unknown[]) => 'answer'),
  on: vi.fn(),
  removeListener: vi.fn(),
}));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: electron.exposeInMainWorld },
  ipcRenderer: { invoke: electron.invoke, on: electron.on, removeListener: electron.removeListener },
}));

await import('../../../src/preload/index');
const [[name, api]] = electron.exposeInMainWorld.mock.calls as [[string, IdxApi]];

it('the bridge is exposed as window.idx with every IdxApi method and nothing else', () => {
  expect(name).toBe('idx');
  expect(Object.keys(api).sort()).toEqual([...Object.keys(INVOKE_CHANNELS), 'onAddonsChanged', 'onBook', 'onLiveBridge', 'onOutsideChange', 'onPaper', 'onStatus'].sort());
});
it('each method invokes its own channel with the caller\'s arguments and returns the answer', async () => {
  for (const [method, channel] of Object.entries(INVOKE_CHANNELS)) {
    electron.invoke.mockClear();
    const call = (api as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method];
    expect(await call({ x: 1 }, 'two'), method).toBe('answer');
    expect(electron.invoke.mock.calls, method).toEqual([[channel, { x: 1 }, 'two']]);
  }
});
it('onStatus hands the callback the status without the event, and unsubscribes the listener it added', () => {
  const cb = vi.fn();
  const off = api.onStatus(cb);
  const [channel, listener] = electron.on.mock.calls.at(-1) as [string, (e: unknown, s: AppStatus) => void];
  expect(channel).toBe(STATUS_EVENT);
  const status = { latestDate: 20261009 } as AppStatus;
  listener({ sender: 'ignored' }, status);
  expect(cb.mock.calls).toEqual([[status]]);
  expect(electron.removeListener).not.toHaveBeenCalled();
  off();
  expect(electron.removeListener.mock.calls).toEqual([[STATUS_EVENT, listener]]);
});
it('onPaper hands the callback the fills without the event, and unsubscribes the listener it added', () => {
  electron.removeListener.mockClear();
  const cb = vi.fn();
  const off = api.onPaper(cb);
  const [channel, listener] = electron.on.mock.calls.at(-1) as [string, (e: unknown, r: PaperEvalResponse) => void];
  expect(channel).toBe(PAPER_EVENT);
  const fills = { events: [] } as unknown as PaperEvalResponse;
  listener({ sender: 'ignored' }, fills);
  expect(cb.mock.calls).toEqual([[fills]]);
  off();
  expect(electron.removeListener.mock.calls).toEqual([[PAPER_EVENT, listener]]);
});
it('onBook hands the callback the readings without the event, and unsubscribes the listener it added', () => {
  electron.removeListener.mockClear();
  const cb = vi.fn();
  const off = api.onBook(cb);
  const [channel, listener] = electron.on.mock.calls.at(-1) as [string, (e: unknown, r: unknown) => void];
  expect(channel).toBe(BOOK_EVENT);
  const readings = [{ code: 'BUAT', pressure: -42, minutes: [] }];
  listener({ sender: 'ignored' }, readings);
  expect(cb.mock.calls).toEqual([[readings]]);
  off();
  expect(electron.removeListener.mock.calls).toEqual([[BOOK_EVENT, listener]]);
});
it('onLiveBridge hands the callback the update without the event, and unsubscribes the listener it added', () => {
  electron.removeListener.mockClear();
  const cb = vi.fn();
  const off = api.onLiveBridge(cb);
  const [channel, listener] = electron.on.mock.calls.at(-1) as [string, (e: unknown, u: LiveBridgeUpdate) => void];
  expect(channel).toBe(LIVE_BRIDGE_EVENT);
  const update = { view: { enabled: true, port: 17845, token: 'tok', listening: true, error: null, lastSeenAt: null, activeOrderbooks: [], ticksReceived: 0, booksReceived: 0, alertsReceived: 0 } } as LiveBridgeUpdate;
  listener({ sender: 'ignored' }, update);
  expect(cb.mock.calls).toEqual([[update]]);
  expect(electron.removeListener).not.toHaveBeenCalled();
  off();
  expect(electron.removeListener.mock.calls).toEqual([[LIVE_BRIDGE_EVENT, listener]]);
});
