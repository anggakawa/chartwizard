import { expect, it } from 'vitest';
import { childWorkerPort, NO_EXIT_CODE, workerEnv, type ChildLike } from '../../../src/main/electron/worker-port';
import { createWorkerClient } from '../../../src/main/worker-client';
import type { FromWorker, ToWorker } from '../../../src/worker/protocol';
import { captureLog } from '../../helpers/log';

/** A scripted utilityProcess: `emit` plays an event, `posted` and `kills` record what the port did to it. */
function fakeChild() {
  const listeners = new Map<string, ((...a: any[]) => void)[]>();
  const child = {
    posted: [] as unknown[],
    kills: 0,
    on(event: string, cb: (...a: any[]) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), cb]);
      return child;
    },
    postMessage(m: unknown) { child.posted.push(m); },
    kill() { child.kills++; return true; },
    emit(event: string, ...a: unknown[]) { for (const cb of listeners.get(event) ?? []) cb(...a); },
  };
  return child satisfies ChildLike;
}

const flush = () => new Promise<void>(resolve => setImmediate(resolve));
const msg = (id: number): ToWorker => ({ type: 'rescan', id, cacheVersion: 'v', cfg: {} });

function watchExits(port: ReturnType<typeof childWorkerPort>): number[] {
  const codes: number[] = [];
  port.onExit(code => codes.push(code));
  return codes;
}

it('messages posted before the child spawns are held and sent in order once it has; later ones go straight through', () => {
  const child = fakeChild();
  const port = childWorkerPort(() => child);
  port.post(msg(1));
  port.post(msg(2));
  expect(child.posted).toEqual([]);
  child.emit('spawn');
  expect(child.posted).toEqual([msg(1), msg(2)]);
  port.post(msg(3));
  expect(child.posted).toEqual([msg(1), msg(2), msg(3)]);
});

it('the child\'s messages reach onMessage', () => {
  const child = fakeChild();
  const port = childWorkerPort(() => child);
  const got: FromWorker[] = [];
  port.onMessage(m => got.push(m));
  child.emit('spawn');
  child.emit('message', { type: 'log', level: 'info', msg: 'hi' });
  expect(got).toEqual([{ type: 'log', level: 'info', msg: 'hi' }]);
});

it('onExit hears the child\'s exit code exactly once', async () => {
  const child = fakeChild();
  const port = childWorkerPort(() => child);
  const codes = watchExits(port);
  child.emit('spawn');
  child.emit('exit', 3);
  child.emit('exit', 4);
  await flush();
  expect(codes).toEqual([3]);
});

it('a fatal error is the exit (logged with its type and location); the exit that follows it is not heard again', async () => {
  const child = fakeChild();
  const { log, lines } = captureLog();
  const port = childWorkerPort(() => child, log);
  const codes = watchExits(port);
  child.emit('spawn');
  child.emit('error', 'FatalError', 'v8::FatalProcessOutOfMemory', '{ "huge": "report" }');
  await flush();
  expect(codes).toEqual([NO_EXIT_CODE]);
  child.emit('exit', 134);
  await flush();
  expect(codes).toEqual([NO_EXIT_CODE]);
  expect(lines).toEqual(['error pattern worker FatalError at v8::FatalProcessOutOfMemory']);
});

it('a fork that throws is one exit, heard even by a listener added after the port was returned, and posts are dropped', async () => {
  const { log, lines } = captureLog();
  const port = childWorkerPort(() => { throw new Error('fork failed'); }, log);
  const codes = watchExits(port);
  expect(() => port.post(msg(1))).not.toThrow();
  await flush();
  expect(codes).toEqual([NO_EXIT_CODE]);
  const late: number[] = [];
  port.onExit(code => late.push(code));
  await flush();
  expect(late).toEqual([NO_EXIT_CODE]);
  expect(codes).toEqual([NO_EXIT_CODE]);
  expect(lines).toEqual(['error pattern worker could not start']);
});

it('messages held when the child exits before spawning are dropped, and a late spawn sends nothing and is killed', async () => {
  const child = fakeChild();
  const port = childWorkerPort(() => child);
  const codes = watchExits(port);
  port.post(msg(1));
  child.emit('error', 'FatalError', 'here', 'report');
  expect(() => port.post(msg(2))).not.toThrow();
  child.emit('spawn');
  await flush();
  expect(child.posted).toEqual([]);
  expect(child.kills).toBe(1);
  expect(codes).toEqual([NO_EXIT_CODE]);
});

it('kill before the spawn is one exit at once, sends nothing, and kills the child as soon as it has spawned', async () => {
  const child = fakeChild();
  const port = childWorkerPort(() => child);
  const codes = watchExits(port);
  const got: FromWorker[] = [];
  port.onMessage(m => got.push(m));
  port.post(msg(1));
  port.kill();
  await flush();
  expect(codes).toEqual([NO_EXIT_CODE]);
  expect(child.kills).toBe(0);
  child.emit('spawn');
  expect(child.kills).toBe(1);
  expect(child.posted).toEqual([]);
  child.emit('message', { type: 'log', level: 'info', msg: 'late' });
  child.emit('exit', 0);
  await flush();
  expect(got).toEqual([]);
  expect(codes).toEqual([NO_EXIT_CODE]);
});

it('kill after the spawn kills the child once and is one exit; a second kill does nothing', async () => {
  const child = fakeChild();
  const port = childWorkerPort(() => child);
  const codes = watchExits(port);
  child.emit('spawn');
  port.kill();
  port.kill();
  child.emit('exit', 0);
  await flush();
  expect(child.kills).toBe(1);
  expect(codes).toEqual([NO_EXIT_CODE]);
});

it('under the worker client, a fork that throws fails the request instead of leaving it waiting, and the next request respawns', async () => {
  const { log } = captureLog();
  const children = [fakeChild()];
  let forks = 0;
  const client = createWorkerClient(() => childWorkerPort(() => {
    forks++;
    if (forks === 1) throw new Error('fork failed');
    return children[0];
  }, log), log);
  await expect(client.rescan('v', {})).rejects.toThrow(`pattern worker exited with code ${NO_EXIT_CODE}`);
  const second = client.rescan('v', {});
  children[0].emit('spawn');
  expect(children[0].posted).toEqual([{ type: 'rescan', id: 2, cacheVersion: 'v', cfg: {} }]);
  children[0].emit('message', { type: 'rescan:done', id: 2, scanned: 1, failed: 0 });
  await expect(second).resolves.toEqual({ scanned: 1, failed: 0 });
  expect(forks).toBe(2);
});

it('workerEnv drops the EODHD token under any spelling of its name and names the database and backtest files', () => {
  const env = { Path: 'C:\\Windows', EODHD_API_TOKEN: 'a', eodhd_api_token: 'b', Eodhd_Api_Token: 'c', EODHD_API_TOKEN_X: 'kept' };
  expect(workerEnv(env, 'D:\\u\\market.sqlite', 'D:\\u\\backtest.sqlite', null))
    .toEqual({ Path: 'C:\\Windows', EODHD_API_TOKEN_X: 'kept', IDX_CHART_DB_FILE: 'D:\\u\\market.sqlite', IDX_CHART_BACKTEST_FILE: 'D:\\u\\backtest.sqlite' });
  expect(env).toHaveProperty('EODHD_API_TOKEN', 'a');                  // the input is left alone
});

it('drops the Arthara key from the worker environment, under any spelling', () => {
  const out = workerEnv({ ARTHARA_API_KEY: 'k', arthara_api_key: 'k', Arthara_Api_Key: 'k', PATH: 'p' }, 'db', 'bt', null);
  expect(out).toEqual({ PATH: 'p', IDX_CHART_DB_FILE: 'db', IDX_CHART_BACKTEST_FILE: 'bt' });
});

it('names the Arthara file for the worker, or leaves it unset', () => {
  expect(workerEnv({}, 'db', 'bt', 'ax').IDX_CHART_ARTHARA_FILE).toBe('ax');
  expect(workerEnv({ IDX_CHART_ARTHARA_FILE: 'old' }, 'db', 'bt', null)).not.toHaveProperty('IDX_CHART_ARTHARA_FILE');
});
