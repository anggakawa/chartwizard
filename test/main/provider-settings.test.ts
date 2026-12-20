import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/main/db/open';
import { openDb } from '../../src/main/db/open';
import { acceptNotice, cryptoSource, setActiveProvider, setCryptoProvider } from '../../src/main/provider-settings';

let db: Db;
beforeEach(() => { db = openDb(':memory:'); });
afterEach(() => { db.close(); });

describe('cryptoSource', () => {
  it('lets the crypto pick win whatever the active provider or notice', () => {
    setActiveProvider(db, 'yahoo');
    setCryptoProvider(db, 'eodhd');
    expect(cryptoSource(db)).toBe('eodhd');
    acceptNotice(db, 'crypto');
    expect(cryptoSource(db)).toBe('eodhd');
    setCryptoProvider(db, 'crypto');
    expect(cryptoSource(db)).toBe('crypto');
  });

  it('with no pick, uses the exchanges once their notice is accepted, else the active provider', () => {
    expect(cryptoSource(db)).toBe('eodhd');
    setActiveProvider(db, 'yahoo');
    expect(cryptoSource(db)).toBe('yahoo');
    acceptNotice(db, 'crypto');
    expect(cryptoSource(db)).toBe('crypto');
  });
});
