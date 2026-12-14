import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, scrubSecrets } from '../../src/main/log';

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-log-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = () => new Date('2026-10-13T10:00:00.000Z');

describe('scrubSecrets', () => {
  it('scrubSecrets masks api_token values and every given secret', () => {
    expect(scrubSecrets('GET https://eodhd.com/api/eod/BBCA.JK?api_token=SECRET123&fmt=json failed; token SECRET123', ['SECRET123']))
      .toBe('GET https://eodhd.com/api/eod/BBCA.JK?api_token=***&fmt=json failed; token ***');
    expect(scrubSecrets('abc', ['a'])).toBe('abc');
  });

  it('masks a token that ends at whitespace or a quote, and a secret that appears many times', () => {
    expect(scrubSecrets('url "https://x/y?api_token=abc123" and api_token=zzz end', [])).toBe('url "https://x/y?api_token=***" and api_token=*** end');
    expect(scrubSecrets('tok1234 tok1234 tok1234', ['tok1234'])).toBe('*** *** ***');
  });

  it('masks a secret of exactly 4 characters but ignores 3, and treats secrets literally (no regex)', () => {
    expect(scrubSecrets('abcd abc a.c+', ['abcd', 'abc'])).toBe('*** abc a.c+');
    expect(scrubSecrets('x a.c+ y abcd', ['a.c+'])).toBe('x *** y abcd');
  });

  it('masks the longer secret first when one secret contains another', () => {
    expect(scrubSecrets('key=ABCD1234', ['ABCD', 'ABCD1234'])).toBe('key=***');
  });
});

describe('createLogger', () => {
  it('createLogger writes timestamped, scrubbed lines and honours setSecrets', () => {
    const dir = tmp();
    const log = createLogger({ dir, secrets: ['SECRET123'], now: () => new Date('2026-10-13T10:00:00.000Z') });
    log.info('sync started');
    log.error('history failed', new Error('bad SECRET123'));
    log.setSecrets(['NEWTOKEN9']);
    log.warn('token NEWTOKEN9');
    expect(readFileSync(log.file, 'utf8').trim().split('\n')).toEqual([
      '2026-10-13T10:00:00.000Z INFO sync started',
      '2026-10-13T10:00:00.000Z ERROR history failed: bad ***',
      '2026-10-13T10:00:00.000Z WARN token ***',
    ]);
  });

  it('creates a missing directory, names the file idx-chart.log and terminates lines with LF only', () => {
    const dir = join(tmp(), 'nested', 'logs');
    const log = createLogger({ dir, now: NOW });
    log.info('one');
    log.info('two');
    expect(log.file).toBe(join(dir, 'idx-chart.log'));
    expect(readFileSync(log.file, 'utf8')).toBe('2026-10-13T10:00:00.000Z INFO one\n2026-10-13T10:00:00.000Z INFO two\n');
  });

  it('formats a non-Error err value and scrubs the api_token out of an error message', () => {
    const dir = tmp();
    const log = createLogger({ dir, now: NOW });
    log.warn('odd failure', 'plain text');
    log.error('fetch failed', new Error('GET /eod/BBCA.JK?api_token=SECRET123 returned 500'));
    expect(readFileSync(log.file, 'utf8').trim().split('\n')).toEqual([
      '2026-10-13T10:00:00.000Z WARN odd failure: plain text',
      '2026-10-13T10:00:00.000Z ERROR fetch failed: GET /eod/BBCA.JK?api_token=*** returned 500',
    ]);
  });

  it('echoes the scrubbed line to the console only when echo is true', () => {
    const dir = tmp();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    createLogger({ dir, secrets: ['SECRET123'], now: NOW }).info('quiet SECRET123');
    expect(spy).not.toHaveBeenCalled();
    createLogger({ dir, secrets: ['SECRET123'], now: NOW, echo: true }).info('loud SECRET123');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('2026-10-13T10:00:00.000Z INFO loud ***');
  });

  // Explicit 20 s timeout: 50 synchronous writes with many renames pass alone in under 1 s but have hit 5 s under full-suite load.
  it('rotates at maxBytes and keeps maxFiles files in total', () => {
    const dir = tmp();
    const log = createLogger({ dir, maxBytes: 200, maxFiles: 3 });
    for (let i = 0; i < 50; i++) log.info(`line ${i} ${'x'.repeat(30)}`);
    expect(readdirSync(dir).sort()).toEqual(['idx-chart.1.log', 'idx-chart.2.log', 'idx-chart.log']);
    expect(statSync(join(dir, 'idx-chart.log')).size).toBeLessThanOrEqual(200);
  }, 20000);

  // Explicit 20 s timeout: same reason as the test above.
  it('shifts files so the newest lines stay and the oldest are dropped, in order', () => {
    const dir = tmp();
    const log = createLogger({ dir, maxBytes: 200, maxFiles: 3 });
    for (let i = 0; i < 50; i++) log.info(`line ${i} ${'x'.repeat(30)}`);
    const read = (name: string) => readFileSync(join(dir, name), 'utf8').trim().split('\n');
    const kept = [...read('idx-chart.2.log'), ...read('idx-chart.1.log'), ...read('idx-chart.log')].map((l) => Number(/ line (\d+) /.exec(l)?.[1]));
    expect(kept.length).toBeGreaterThanOrEqual(4);
    expect(kept.at(-1)).toBe(49);
    expect(kept).toEqual(kept.map((_, i) => 49 - (kept.length - 1) + i));
    for (const name of readdirSync(dir)) expect(statSync(join(dir, name)).size).toBeLessThanOrEqual(200);
  }, 20000);

  it('with maxFiles 1 keeps only the current file, and writes an oversize line without rotating an empty file', () => {
    const dir = tmp();
    const log = createLogger({ dir, maxBytes: 100, maxFiles: 1, now: NOW });
    log.info('a'.repeat(300));
    expect(readdirSync(dir)).toEqual(['idx-chart.log']);
    expect(readFileSync(log.file, 'utf8')).toBe(`2026-10-13T10:00:00.000Z INFO ${'a'.repeat(300)}\n`);
    log.info('next');
    expect(readdirSync(dir)).toEqual(['idx-chart.log']);
    expect(readFileSync(log.file, 'utf8')).toBe('2026-10-13T10:00:00.000Z INFO next\n');
  });

  it('appends to an existing log file and counts its size toward rotation', () => {
    const dir = tmp();
    createLogger({ dir, maxBytes: 120, maxFiles: 2, now: NOW }).info('first');
    const again = createLogger({ dir, maxBytes: 120, maxFiles: 2, now: NOW });
    again.info('second');
    again.info(`third ${'y'.repeat(40)}`);
    expect(readFileSync(join(dir, 'idx-chart.1.log'), 'utf8')).toBe('2026-10-13T10:00:00.000Z INFO first\n2026-10-13T10:00:00.000Z INFO second\n');
    expect(readFileSync(join(dir, 'idx-chart.log'), 'utf8')).toBe(`2026-10-13T10:00:00.000Z INFO third ${'y'.repeat(40)}\n`);
  });
});
