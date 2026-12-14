import { describe, expect, it } from 'vitest';
import { isCode } from '../../src/shared/codes';
import { BENCHMARK, CRYPTO_UNIVERSE, INDEX_BENCHMARKS, MARKET_LABEL, US_UNIVERSE_MIN, US_UNIVERSE_SIZE, bareCode, marketOf } from '../../src/shared/markets';

describe('markets', () => {
  it('maps suffixes to markets', () => {
    expect(marketOf('AAPL.US')).toBe('US');
    expect(marketOf('BTC-USD.CC')).toBe('CC');
    expect(marketOf('BBCA')).toBe('IDX');
    expect(marketOf('JKSE.INDX')).toBe('IDX');
    expect(marketOf('GSPC.INDX')).toBe('US');
  });

  it('strips only foreign suffixes', () => {
    expect(bareCode('BRK-B.US')).toBe('BRK-B');
    expect(bareCode('BTC-USD.CC')).toBe('BTC-USD');
    expect(bareCode('JKSE.INDX')).toBe('JKSE.INDX');
    expect(bareCode('GSPC.INDX')).toBe('GSPC.INDX');
  });

  it('labels every market', () => {
    expect(MARKET_LABEL).toEqual({ IDX: 'IDX', US: 'US', CC: 'Crypto' });
  });

  it('names a benchmark per market and the index ones', () => {
    expect(BENCHMARK).toEqual({ IDX: 'JKSE.INDX', US: 'GSPC.INDX', CC: 'BTC-USD.CC' });
    expect(INDEX_BENCHMARKS).toEqual(['JKSE.INDX', 'GSPC.INDX']);
    for (const market of ['IDX', 'US', 'CC'] as const) expect(marketOf(BENCHMARK[market])).toBe(market);
  });

  it('sizes the US universe', () => {
    expect(US_UNIVERSE_SIZE).toBe(500);
    expect(US_UNIVERSE_MIN).toBe(400);
  });

  it('lists twenty distinct valid crypto codes including the benchmark', () => {
    expect(CRYPTO_UNIVERSE).toHaveLength(20);
    expect(new Set(CRYPTO_UNIVERSE).size).toBe(20);
    expect(CRYPTO_UNIVERSE[0]).toBe('BTC-USD.CC');
    expect(CRYPTO_UNIVERSE).toContain(BENCHMARK.CC);
    for (const code of CRYPTO_UNIVERSE) {
      expect(isCode(code)).toBe(true);
      expect(marketOf(code)).toBe('CC');
    }
  });

  it('names Toncoin and Uniswap by the codes EODHD lists them under, keeping the coins and their order', () => {
    expect(CRYPTO_UNIVERSE[11]).toBe('TON11419-USD.CC');
    expect(CRYPTO_UNIVERSE[16]).toBe('UNI7083-USD.CC');
    expect(CRYPTO_UNIVERSE).not.toContain('TON-USD.CC');
    expect(CRYPTO_UNIVERSE).not.toContain('UNI-USD.CC');
    expect(CRYPTO_UNIVERSE.map((c) => c.split(/\d*-USD\.CC$/)[0])).toEqual([
      'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'TRX', 'AVAX', 'LINK', 'DOT', 'TON', 'SHIB', 'LTC', 'BCH', 'NEAR', 'UNI', 'XLM', 'ATOM', 'ETC',
    ]);
  });

  it('accepts foreign codes and still rejects bad text', () => {
    for (const ok of ['BBCA', 'JKSE.INDX', 'AAPL.US', 'BRK-B.US', 'BTC-USD.CC', 'SHIB-USD.CC']) expect(isCode(ok)).toBe(true);
    for (const bad of ['aapl.us', '-BTC.CC', '../etc', 'A/B', '', 'X'.repeat(21)]) expect(isCode(bad)).toBe(false);
  });
});
