import { beforeEach, expect, it } from 'vitest';
import { chartBook } from '../../../src/main/book/chart';
import { bookMinutes, openOrderflowDb, storeBookMinutes } from '../../../src/main/db/orderflow';
import type { Db } from '../../../src/main/db/open';

let of: Db;
const row = (t: number, p: number, s = 60, over: { code?: string; addon?: boolean } = {}) => ({ code: 'BUAT', t, p, s, addon: true, ...over });
beforeEach(() => { of = openOrderflowDb(':memory:'); });

it('a minute stored in two parts is their average, by how long each saw', () => {
  storeBookMinutes(of, [row(202612150910, 50, 10, { addon: false })]);
  storeBookMinutes(of, [row(202612150910, -10, 30), row(202612150911, 5)]);
  expect(bookMinutes(of, 'BUAT', 0, 999999999999)).toEqual([{ t: 202612150910, p: 5, s: 40, addon: true }, { t: 202612150911, p: 5, s: 60, addon: true }]);
});

it("keeps a minute's microprice premium and OFI: the premium's parts average by their seconds, the flow's add up, and a part without a sample keeps the other", () => {
  storeBookMinutes(of, [
    { code: 'BUAT', t: 202612150910, p: 50, s: 10, addon: false, micro: 10, ofi: 100 },
    { code: 'BUAT', t: 202612150911, p: 5, s: 60, addon: true },
  ]);
  storeBookMinutes(of, [
    { code: 'BUAT', t: 202612150910, p: 30, s: 30, addon: true, micro: 20 },
    { code: 'BUAT', t: 202612150912, p: 5, s: 20, addon: true, ofi: 50 },
    { code: 'BUAT', t: 202612150912, p: 5, s: 40, addon: true, ofi: -80 },
    { code: 'BUAT', t: 202612150911, p: 5, s: 20, addon: true, micro: 8, ofi: -4 },
  ]);
  expect(bookMinutes(of, 'BUAT', 0, 999999999999)).toEqual([
    { t: 202612150910, p: 35, s: 40, addon: true, micro: 17.5, ofi: 100 },
    { t: 202612150911, p: 5, s: 80, addon: true, micro: 8, ofi: -4 },
    { t: 202612150912, p: 5, s: 60, addon: true, ofi: -30 },
  ]);
});

it('gives an intraday chart the minutes of its bars\' days, and says whether any came from the add-on', () => {
  storeBookMinutes(of, [row(202612141000, 1), row(202612150910, 20, 60, { addon: false }), row(202612150958, 30, 60, { addon: false }), row(202612150910, 9, 60, { code: 'TLKM' })]);
  expect(chartBook(of, 'BUAT', '5m', [{ t: 202612150900 }, { t: 202612150930 }])).toEqual({
    state: 'ok', barSec: 300, arthara: false, minutes: [{ t: 202612150910, p: 20, s: 60 }, { t: 202612150958, p: 30, s: 60 }],
  });
  expect(chartBook(of, 'BUAT', '1h', [{ t: 202612140900 }, { t: 202612150900 }])).toMatchObject({ arthara: true });
});

it('gives a crypto chart crypto: true and its stored minutes; US codes stay notIdx', () => {
  const t = 202612202200;
  storeBookMinutes(of, [{ code: 'BTC-USD.CC', t, p: 50, s: 60, addon: false, micro: 3 }]);
  expect(chartBook(of, 'BTC-USD.CC', '5m', [{ t: 202612202200 }, { t: 202612202205 }])).toEqual({
    state: 'ok', barSec: 300, minutes: [{ t, p: 50, s: 60, micro: 3 }], arthara: false, crypto: true,
  });
  expect(chartBook(of, 'BTC-USD.CC', 'D', [{ t: 20261220 }])).toEqual({
    state: 'ok', barSec: null, minutes: [], arthara: false, crypto: true,
  });
  expect(chartBook(of, 'AAPL.US', '5m', [{ t: 202612202200 }])).toEqual({ state: 'notIdx' });
});

it('a daily chart, an empty one and one without the database have no minutes; only IDX stocks have a book', () => {
  const none = { state: 'ok', minutes: [], arthara: false };
  expect(chartBook(of, 'BUAT', 'D', [{ t: 20261215 }])).toEqual({ ...none, barSec: null });
  expect(chartBook(of, 'BUAT', '1m', [])).toEqual({ ...none, barSec: 60 });
  expect(chartBook(null, 'BUAT', '1m', [{ t: 202612150900 }])).toEqual({ ...none, barSec: 60 });
  for (const code of ['AAPL.US', 'JKSE.INDX']) expect(chartBook(of, code, 'D', [])).toEqual({ state: 'notIdx' });
});
