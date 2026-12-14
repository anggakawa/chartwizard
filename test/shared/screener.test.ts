// Saved screens remember their market; a screen saved before markets existed is an IDX screen.
import { describe, expect, it } from 'vitest';
import { parseScreens, screenMarket, withMarket, type Screen } from '../../src/shared/screener';

const base: Screen = { id: 'x', name: 'Mine', description: '', filters: [{ metric: 'pe', op: 'lte', value: 10 }], sort: { key: 'pe', dir: 'asc' }, columns: ['pe'] };

describe('saved screens per market', () => {
  it('parseScreens keeps the market', () => {
    expect(parseScreens([{ ...base, market: 'US' }, { ...base, id: 'y', market: 'CC' }])).toEqual([{ ...base, market: 'US' }, { ...base, id: 'y', market: 'CC' }]);
  });

  it('an old screen without a market reads as IDX, unchanged', () => {
    const [old] = parseScreens([base])!;
    expect(old).toEqual(base);
    expect('market' in old).toBe(false);
    expect(screenMarket(old)).toBe('IDX');
    expect(screenMarket({ ...base, market: 'US' })).toBe('US');
  });

  it('refuses an unknown market', () => {
    expect(parseScreens([{ ...base, market: 'JP' }])).toBeNull();
    expect(parseScreens([{ ...base, market: null }])).toBeNull();
  });

  it('withMarket tags a US or crypto screen and leaves an IDX one as screens were before', () => {
    expect(withMarket(base, 'US')).toEqual({ ...base, market: 'US' });
    expect(withMarket({ ...base, market: 'US' }, 'IDX')).toEqual(base);
    expect('market' in withMarket(base, 'IDX')).toBe(false);
  });
});
