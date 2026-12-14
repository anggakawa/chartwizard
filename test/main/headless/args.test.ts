import { expect, it } from 'vitest';
import { HEADLESS_USAGE, isHeadless, parseRunMode } from '../../../src/main/headless/args';

it('no --headless is the desktop app', () => {
  expect(parseRunMode(['.'])).toEqual({ kind: 'desktop' });
  expect(parseRunMode(['.', '--restore-from=C:\\b.sqlite'])).toEqual({ kind: 'desktop' });
  expect(parseRunMode([])).toEqual({ kind: 'desktop' });
});

it('--headless alone is the service, whatever switches come with it', () => {
  expect(parseRunMode(['--headless'])).toEqual({ kind: 'service' });
  expect(parseRunMode(['.', '--headless', '--no-sandbox', '--restore-from=/b.sqlite'])).toEqual({ kind: 'service' });
});

it('parses each command', () => {
  expect(parseRunMode(['--headless', 'status'])).toEqual({ kind: 'command', command: { cmd: 'status' } });
  expect(parseRunMode(['--headless', 'release', 'dev-123'])).toEqual({ kind: 'command', command: { cmd: 'release', deviceId: 'dev-123' } });
  expect(parseRunMode(['--headless', 'provider', 'eodhd', '--accept-notice']))
    .toEqual({ kind: 'command', command: { cmd: 'provider', id: 'eodhd', acceptNotice: true } });
  expect(parseRunMode(['--headless', 'provider', 'eodhd'])).toEqual({ kind: 'command', command: { cmd: 'provider', id: 'eodhd', acceptNotice: false } });
  expect(parseRunMode(['--headless', 'mcp', 'on'])).toEqual({ kind: 'command', command: { cmd: 'mcp', on: true } });
  expect(parseRunMode(['--headless', 'mcp', 'off'])).toEqual({ kind: 'command', command: { cmd: 'mcp', on: false } });
  for (const cmd of ['activate', 'set-token', 'sign-out'] as const) expect(parseRunMode(['--headless', cmd])).toEqual({ kind: 'command', command: { cmd } });
});

it('switches around a command are ignored, as with the service', () => {
  expect(parseRunMode(['.', '--headless', '--no-sandbox', 'status'])).toEqual({ kind: 'command', command: { cmd: 'status' } });
});

it('a secret is never accepted as an argument', () => {
  const activate = parseRunMode(['--headless', 'activate', 'IDXC-AAAA-BBBB']);
  expect(activate.kind).toBe('usage');
  // The rejected text is not echoed back: it may be the key.
  expect(JSON.stringify(activate)).not.toContain('IDXC-AAAA-BBBB');
  expect(parseRunMode(['--headless', 'set-token', 'abc']).kind).toBe('usage');
});

it('unknown commands and missing or extra arguments are usage errors', () => {
  for (const rest of [['frob'], ['release'], ['provider'], ['mcp'], ['mcp', 'maybe'], ['status', 'x'], ['status', '--accept-notice'], ['arthara-key', 'ak_live_x'], ['arthara-key', 'ak_live_x', '--accept-notice'], ['release', 'a', 'b']]) {
    const m = parseRunMode(['--headless', ...rest]);
    expect(m.kind, rest.join(' ')).toBe('usage');
    if (m.kind === 'usage') expect(m.message).not.toBe('');
  }
});

it('isHeadless is true for the service and the commands only', () => {
  expect(isHeadless({ kind: 'desktop' })).toBe(false);
  expect(isHeadless({ kind: 'service' })).toBe(true);
  expect(isHeadless({ kind: 'command', command: { cmd: 'status' } })).toBe(true);
  expect(isHeadless({ kind: 'usage', message: 'x' })).toBe(false);
});

it('the usage names every command', () => {
  for (const c of ['status', 'activate', 'release', 'provider', 'set-token', 'arthara-key', 'mcp', 'sign-out']) expect(HEADLESS_USAGE).toContain(c);
});

it('parses arthara-key with and without --accept-notice', () => {
  expect(parseRunMode(['--headless', 'arthara-key', '--accept-notice'])).toEqual({ kind: 'command', command: { cmd: 'arthara-key', acceptNotice: true } });
  expect(parseRunMode(['--headless', '--accept-notice', 'arthara-key'])).toEqual({ kind: 'command', command: { cmd: 'arthara-key', acceptNotice: true } });
  expect(parseRunMode(['--headless', 'arthara-key'])).toEqual({ kind: 'command', command: { cmd: 'arthara-key', acceptNotice: false } });
});

it('the usage describes arthara-key', () => {
  expect(HEADLESS_USAGE).toContain('  arthara-key [--accept-notice]   save the Arthara API key read from stdin, accepting its data notice');
});

it('extra-source names the add-on in its usage and in its refusal', () => {
  expect(parseRunMode(['--headless', 'extra-source', 'artharaAddon'])).toEqual({ kind: 'command', command: { cmd: 'extra-source', source: 'artharaAddon' } });
  expect(HEADLESS_USAGE).toContain('extra-source arthara|invezgo|artharaAddon');
  const m = parseRunMode(['--headless', 'extra-source', 'x']);
  expect(m).toEqual({ kind: 'usage', message: 'extra-source needs arthara, invezgo or artharaAddon' });
});

it('arthara-link takes no arguments', () => {
  expect(parseRunMode(['--headless', 'arthara-link'])).toEqual({ kind: 'command', command: { cmd: 'arthara-link' } });
  expect(parseRunMode(['--headless', 'arthara-link', 'x']).kind).toBe('usage');
});
