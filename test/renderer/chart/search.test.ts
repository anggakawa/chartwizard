import { expect, it } from 'vitest';
import type { TickerItem } from '../../../src/shared/ipc';
import { POPULAR, searchTickers, suggestTickers } from '../../../src/renderer/chart/search';
import { isCode } from '../../../src/shared/codes';
import { marketOf } from '../../../src/shared/markets';

const L: TickerItem[] = [{ code: 'JKSE.INDX', name: 'IHSG (Jakarta Composite Index)', lastDate: 1, market: 'IDX' }, { code: 'ABBA', name: 'Mahaka Media', lastDate: 1, market: 'IDX' },
  { code: 'BBCA', name: 'Bank Central Asia Tbk', lastDate: 1, market: 'IDX' }, { code: 'BBRI', name: 'Bank Rakyat Indonesia', lastDate: 1, market: 'IDX' }];

it('exact code first, then code prefixes, then code or name containing the query', () => {
  expect(searchTickers(L, 'bb').map(t => t.code)).toEqual(['BBCA', 'BBRI', 'ABBA']);
  expect(searchTickers(L, 'BBRI').map(t => t.code)).toEqual(['BBRI']);
  expect(searchTickers(L, ' bank ').map(t => t.code)).toEqual(['BBCA', 'BBRI']);
  expect(searchTickers(L, 'ihsg').map(t => t.code)).toEqual(['JKSE.INDX']);
  expect(searchTickers(L, '')).toEqual([]);
  expect(searchTickers(L, 'b', 2)).toHaveLength(2);
});

it('an exact code comes before codes it prefixes, wherever it sits in the list', () => {
  const list: TickerItem[] = [{ code: 'BBCA', name: 'Bank Central Asia Tbk', lastDate: 1, market: 'IDX' }, { code: 'BBC', name: 'Some BBC Tbk', lastDate: 1, market: 'IDX' }];
  expect(searchTickers(list, 'bbc').map(t => t.code)).toEqual(['BBC', 'BBCA']);
});

const t = (code: string, market: TickerItem['market'] = 'IDX'): TickerItem => ({ code, name: code, lastDate: 1, market });

it('a bare query is an exact match for a suffixed code', () => {
  expect(searchTickers([t('AAPLX'), t('AAPL.US', 'US')], 'aapl')[0].code).toBe('AAPL.US');
});

it('IDX before US before crypto within a group', () => {
  const list = [t('BTC-USD.CC', 'CC'), t('BBCA.US', 'US'), t('BBCA')];
  expect(searchTickers(list, 'BBCA').map(x => x.code)).toEqual(['BBCA', 'BBCA.US']);
  expect(searchTickers(list, 'B').map(x => x.code)).toEqual(['BBCA', 'BBCA.US', 'BTC-USD.CC']);
});

it('a market filter keeps only that market, in the usual order', () => {
  const list = [t('BTC-USD.CC', 'CC'), t('BBCA.US', 'US'), t('BBCA')];
  expect(searchTickers(list, 'B', 20, 'US').map(x => x.code)).toEqual(['BBCA.US']);
  expect(searchTickers(list, 'B', 20, 'CC').map(x => x.code)).toEqual(['BTC-USD.CC']);
  expect(searchTickers(list, 'B', 20, 'ALL').map(x => x.code)).toEqual(['BBCA', 'BBCA.US', 'BTC-USD.CC']);
});

it('suggestions are the popular tickers the list has, IDX then US then crypto, in popular order', () => {
  const list = [t('ETH-USD.CC', 'CC'), t('MSFT.US', 'US'), t('BTC-USD.CC', 'CC'), t('AAPL.US', 'US'), t('ZZZZ'), t('BBRI'), t('BBCA'), t('JKSE.INDX')];
  expect(suggestTickers(list).map(x => x.code)).toEqual(['JKSE.INDX', 'BBCA', 'BBRI', 'AAPL.US', 'MSFT.US', 'BTC-USD.CC', 'ETH-USD.CC']);
  expect(suggestTickers(list, 'US').map(x => x.code)).toEqual(['AAPL.US', 'MSFT.US']);
  expect(suggestTickers(list, 'CC').map(x => x.code)).toEqual(['BTC-USD.CC', 'ETH-USD.CC']);
});

it('suggestions skip what the list lacks, and keep the stored names', () => {
  const list: TickerItem[] = [{ code: 'NVDA.US', name: 'NVIDIA Corporation', lastDate: null, market: 'US' }];
  expect(suggestTickers(list)).toEqual(list);
  expect(suggestTickers([], 'CC')).toEqual([]);
});

it('every popular code is a valid stored code of its market', () => {
  for (const [market, codes] of Object.entries(POPULAR)) {
    for (const code of codes) {
      expect(isCode(code)).toBe(true);
      expect(marketOf(code)).toBe(market);
    }
  }
});
