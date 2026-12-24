import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { lineReader, MAX_LINE, MESSAGES, pipeAddress, tokenFile } from '../../src/mcp/wire';

describe('pipeAddress', () => {
  it('is stable for one folder on Windows', () => {
    expect(pipeAddress('C:\\Users\\A\\AppData', 'win32')).toBe(pipeAddress('C:\\Users\\A\\AppData', 'win32'));
    expect(pipeAddress('C:\\Users\\A\\AppData', 'win32')).toMatch(/^\\\\\.\\pipe\\chartwizard-mcp-[0-9a-f]{16}$/);
  });

  it('differs for two folders', () => {
    expect(pipeAddress('C:\\A', 'win32')).not.toBe(pipeAddress('C:\\B', 'win32'));
  });

  it('ignores case in the folder', () => {
    expect(pipeAddress('C:\\X', 'win32')).toBe(pipeAddress('c:\\x', 'win32'));
  });

  it('is a socket file in the folder elsewhere', () => {
    expect(pipeAddress('/Users/a/Library', 'darwin')).toBe(join('/Users/a/Library', 'mcp.sock'));
  });
});

describe('tokenFile', () => {
  it('lives in the user-data folder', () => {
    expect(tokenFile('/data')).toBe(join('/data', 'mcp-token'));
  });
});

describe('lineReader', () => {
  const collect = () => {
    const lines: unknown[] = [];
    const onTooLong = vi.fn();
    const feed = lineReader(v => lines.push(v), onTooLong);
    return { lines, onTooLong, feed };
  };

  it('joins a line split over two chunks', () => {
    const { lines, feed } = collect();
    feed(Buffer.from('{"id":'));
    expect(lines).toEqual([]);
    feed(Buffer.from('1}\n'));
    expect(lines).toEqual([{ id: 1 }]);
  });

  it('yields two lines from one chunk', () => {
    const { lines, feed } = collect();
    feed(Buffer.from('{"a":1}\n{"b":2}\n'));
    expect(lines).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('passes a line that is not JSON as undefined', () => {
    const { lines, feed } = collect();
    feed(Buffer.from('nope\n{"ok":true}\n'));
    expect(lines).toEqual([undefined, { ok: true }]);
  });

  it('calls onTooLong when a line passes 1 MB without a newline', () => {
    const { lines, onTooLong, feed } = collect();
    feed(Buffer.alloc(MAX_LINE + 1, 'a'));
    expect(onTooLong).toHaveBeenCalledTimes(1);
    expect(lines).toEqual([]);
  });

  it('calls onTooLong once however many chunks follow', () => {
    const { onTooLong, feed } = collect();
    feed(Buffer.alloc(MAX_LINE, 'a'));
    expect(onTooLong).not.toHaveBeenCalled();
    feed(Buffer.from('a'));
    feed(Buffer.from('aaaa'));
    expect(onTooLong).toHaveBeenCalledTimes(1);
  });
});

describe('lineReader with a custom max', () => {
  it('enforces the given limit instead of 1 MB', () => {
    const lines: unknown[] = [];
    const onTooLong = vi.fn();
    const feed = lineReader(v => lines.push(v), onTooLong, 16);
    feed(Buffer.from('{"a":"1234"}\n'));
    expect(lines).toEqual([{ a: '1234' }]);
    feed(Buffer.alloc(17, 'a'));
    expect(onTooLong).toHaveBeenCalledTimes(1);
  });

  it('hands over the raw text of each line', () => {
    const texts: string[] = [];
    const feed = lineReader((_v, text) => texts.push(text), vi.fn());
    feed(Buffer.from('  \nnope\n{"a":1}\n'));
    expect(texts).toEqual(['  ', 'nope', '{"a":1}']);
  });
});

describe('MESSAGES', () => {
  it('holds the spec texts', () => {
    expect(MESSAGES.not_running).toBe('Chartwizard isn\'t open, or AI agent access is off (Settings → AI agents).');
    expect(MESSAGES.no_data).toContain('{code}');
    expect(Object.keys(MESSAGES).sort()).toEqual(['closed', 'no_data', 'no_sync', 'not_running', 'pro_required', 'protocol', 'render_failed', 'write_off']);
  });
});
