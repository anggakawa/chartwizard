import { describe, expect, it } from 'vitest';
import {
  parseEvaluateBarsRequest, parsePlaceOrderRequest, parseResetAccountRequest, parseTradeJournalPatch,
} from '../../src/shared/paper';

describe('paper request parsers', () => {
  it('accepts optional tags and note on orders while keeping legacy payloads unchanged', () => {
    const legacy = parsePlaceOrderRequest({
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101,
    });
    expect(legacy).toEqual({
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101, sl: null, tp: null,
    });
    const tagged = parsePlaceOrderRequest({
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101,
      tags: ['Breakout', ' Pullback '], note: 'entry note',
    });
    expect(tagged.tags).toEqual(['Breakout', 'Pullback']);
    expect(tagged.note).toBe('entry note');
    expect(() => parsePlaceOrderRequest({
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101,
      tags: Array.from({ length: 11 }, (_, i) => `t${i}`),
    })).toThrow(/tag/i);
    expect(() => parsePlaceOrderRequest({
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101,
      tags: ['x'.repeat(41)],
    })).toThrow(/tag/i);
    expect(() => parsePlaceOrderRequest({
      code: 'BBCA', side: 'buy', orderType: 'market', qty: 100, price: 9000, currentPrice: 9000, barTime: 20261101,
      note: 'x'.repeat(501),
    })).toThrow(/note/i);
  });

  it('accepts realism fields on account resets and bars', () => {
    const reset = parseResetAccountRequest({
      currency: 'IDR', startingBalance: 50_000_000, feeBps: 15, sellFeeBps: 25, idxLongOnly: true, respectLimits: false,
    });
    expect(reset).toEqual({
      currency: 'IDR', startingBalance: 50_000_000, feeBps: 15, sellFeeBps: 25, idxLongOnly: true, respectLimits: false,
    });
    expect(() => parseResetAccountRequest({ currency: 'IDR', sellFeeBps: -1 })).toThrow(/fee/i);
    expect(() => parseResetAccountRequest({ currency: 'IDR', idxLongOnly: 'yes' })).toThrow(/long-only/i);
    expect(() => parseResetAccountRequest({ currency: 'IDR', respectLimits: 1 })).toThrow(/limit/i);

    const legacyBars = parseEvaluateBarsRequest({
      code: 'BBCA', bars: [{ t: 20261101, o: 9000, h: 9100, l: 8900, c: 9000 }],
    });
    expect(legacyBars.bars[0]).toEqual({ t: 20261101, o: 9000, h: 9100, l: 8900, c: 9000 });
    const realBars = parseEvaluateBarsRequest({
      code: 'BBCA',
      bars: [{ t: 20261101, o: 9000, h: 9100, l: 8900, c: 9000, v: 12345, prevClose: 8950 }],
    });
    expect(realBars.bars[0]).toMatchObject({ v: 12345, prevClose: 8950 });
    expect(() => parseEvaluateBarsRequest({
      code: 'BBCA', bars: [{ t: 20261101, o: 9000, h: 9100, l: 8900, c: 9000, prevClose: 0 }],
    })).toThrow(/prev/i);
  });

  it('parses trade journal patches with tag/note bounds', () => {
    expect(parseTradeJournalPatch({ tags: ['FOMO'], note: 'chased' })).toEqual({ tags: ['FOMO'], note: 'chased' });
    expect(parseTradeJournalPatch({ tags: [] })).toEqual({ tags: [] });
    expect(() => parseTradeJournalPatch({ tags: ['ok', ''] })).toThrow(/tag/i);
    expect(() => parseTradeJournalPatch({ tags: ['x'.repeat(41)] })).toThrow(/tag/i);
    expect(() => parseTradeJournalPatch({ note: 'x'.repeat(501) })).toThrow(/note/i);
    expect(() => parseTradeJournalPatch({ note: 7 })).toThrow(/note/i);
  });
});
