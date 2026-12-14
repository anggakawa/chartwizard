import { describe, expect, it } from 'vitest';
import { parseCliArgs, USAGE } from '../../src/cli/args';

/** The parse error must be exactly the usage line (toThrow(string) would accept any message that merely contains it). */
const rejects = (argv: string[]) => expect(() => parseCliArgs(argv)).toThrow(new Error(USAGE));

describe('parseCliArgs', () => {
  it('defaults to data/market.sqlite and data/logs', () => {
    expect(parseCliArgs([])).toEqual({ db: 'data/market.sqlite', logDir: 'data/logs' });
  });

  it('parses --db, --log-dir and --codes', () => {
    expect(parseCliArgs(['--db', 'x.sqlite', '--log-dir', 'L', '--codes', 'bbca, tlkm,'])).toEqual({ db: 'x.sqlite', logDir: 'L', codes: ['BBCA', 'TLKM'] });
  });

  it('takes each flag on its own and in any order', () => {
    expect(parseCliArgs(['--db', 'x.sqlite'])).toEqual({ db: 'x.sqlite', logDir: 'data/logs' });
    expect(parseCliArgs(['--log-dir', 'L'])).toEqual({ db: 'data/market.sqlite', logDir: 'L' });
    expect(parseCliArgs(['--codes', 'BBCA', '--db', 'x.sqlite'])).toEqual({ db: 'x.sqlite', logDir: 'data/logs', codes: ['BBCA'] });
  });

  it('upper-cases, trims and drops empty codes', () => {
    expect(parseCliArgs(['--codes', 'bbca']).codes).toEqual(['BBCA']);
    expect(parseCliArgs(['--codes', ' BBCA ,  tlkm ']).codes).toEqual(['BBCA', 'TLKM']);
    expect(parseCliArgs(['--codes', ',BBCA,,TLKM,']).codes).toEqual(['BBCA', 'TLKM']);
  });

  it('rejects unknown flags and missing values with the usage line', () => {
    rejects(['--tickers', 'BBCA']);
    rejects(['--codes']);
    // The first flag is valid; the unknown one after it still fails the whole line.
    rejects(['--db', 'x.sqlite', '--tickers', 'BBCA']);
    // Only the space-separated form exists.
    rejects(['--db=x.sqlite']);
    // A bare word is not a flag.
    rejects(['BBCA']);
  });

  it('rejects every flag that has no value, including one followed by another flag', () => {
    rejects(['--db']);
    rejects(['--log-dir']);
    // Two tokens pair up evenly here, so only the flag-like value itself gives it away.
    rejects(['--db', '--log-dir']);
    rejects(['--db', '--log-dir', 'L']);
    rejects(['--codes', '--db', 'x.sqlite']);
  });

  it('rejects a --codes list with no code in it, which would otherwise sync only the index', () => {
    rejects(['--codes', ',']);
    rejects(['--codes', ' ']);
    rejects(['--codes', '']);
  });

  it('takes --provider as a known provider id in any case, and leaves it out when not given', () => {
    expect(parseCliArgs(['--provider', 'eodhd'])).toEqual({ db: 'data/market.sqlite', logDir: 'data/logs', provider: 'eodhd' });
    expect(parseCliArgs(['--provider', ' EODHD ']).provider).toBe('eodhd');
    expect(parseCliArgs([])).not.toHaveProperty('provider');
    expect(parseCliArgs(['--provider', 'yahoo']).provider).toBe('yahoo');
    rejects(['--provider', 'acme']);
    rejects(['--provider']);
  });
});
