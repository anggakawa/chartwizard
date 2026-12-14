import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi, type Mock } from 'vitest';
import { installHeadlessQuit, lockRefusedMessage } from '../../../src/main/headless/lifecycle';
import { captureLog } from '../../helpers/log';

let app: EventEmitter & { quit: Mock<() => void> };
let proc: EventEmitter;

beforeEach(() => {
  app = Object.assign(new EventEmitter(), { quit: vi.fn<() => void>() });
  proc = new EventEmitter();
});

it('closing the last window does not quit the service', () => {
  installHeadlessQuit(app, proc, captureLog().log);
  expect(app.listenerCount('window-all-closed')).toBe(1);
  app.emit('window-all-closed');
  expect(app.quit).not.toHaveBeenCalled();
});

it('SIGTERM quits once, however many signals follow', () => {
  const { log, lines } = captureLog();
  installHeadlessQuit(app, proc, log);
  proc.emit('SIGINT');
  proc.emit('SIGTERM');
  proc.emit('SIGTERM');
  expect(app.quit).toHaveBeenCalledTimes(1);
  expect(lines).toEqual(['info SIGINT: stopping']);
});

it('a second run says why it stopped', () => {
  expect(lockRefusedMessage({ kind: 'service' })).toBe('Chartwizard is already running.');
  expect(lockRefusedMessage({ kind: 'command', command: { cmd: 'status' } })).toBe('stop the service first: systemctl stop chartwizard');
  expect(lockRefusedMessage({ kind: 'desktop' })).toBeNull();
});
