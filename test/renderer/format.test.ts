import { expect, it } from 'vitest';
import { abbrev, errorText, fmtAxisPrice, fmtChange, fmtPrice, fmtMoney, fmtRatio, fmtRp, fmtVolume, humanName, moneyScale, moneyUnit, priceMinMove, ymdToIso } from '../../src/renderer/format';

it('small prices keep 4 significant digits', () => {
  expect(fmtPrice(0.00001234)).toBe('0.00001234');
  expect(fmtAxisPrice(0.00001234)).toBe('0.00001234');
  expect(fmtPrice(0.5)).toBe('0.5');
  expect(fmtAxisPrice(0.5)).toBe('0.5000');
  expect(fmtPrice(12.3)).toBe('12.3');
  expect(fmtPrice(12345)).toBe('12,345');
});

it('small-price digits are capped at 10 decimals and never break on zero or negatives', () => {
  expect(fmtPrice(1e-12)).toBe('0');
  expect(fmtAxisPrice(1e-12)).toBe('0.0000000000');
  expect(fmtPrice(-0.5)).toBe('-0.5');
  expect(fmtAxisPrice(-0.00001234)).toBe('-0.00001234');
  expect([fmtPrice(0), fmtAxisPrice(0)]).toEqual(['0', '0.00']);
  expect([fmtAxisPrice(NaN), fmtAxisPrice(Infinity)]).toEqual(['NaN', '∞']);
  expect(fmtChange(0.00001, 1.5)).toBe('+0.00001 (+1.50%)');
});

it('minMove follows the price', () => {
  expect(priceMinMove(12345)).toBe(0.01);
  expect(priceMinMove(12.3)).toBe(0.01);
  expect(priceMinMove(1)).toBe(0.01);
  expect(priceMinMove(0.5)).toBeCloseTo(0.0001);
  expect(priceMinMove(0.00001234)).toBeCloseTo(1e-8);
  expect([priceMinMove(0), priceMinMove(-3), priceMinMove(NaN), priceMinMove(Infinity)]).toEqual([0.01, 0.01, 0.01, 0.01]);
});

it('formats dates, prices and rupiah', () => {
  expect(ymdToIso(20261009)).toBe('2026-10-09');
  expect([fmtPrice(121.5), fmtPrice(7575), fmtPrice(93.4166)]).toEqual(['121.5', '7,575', '93.42']);
  expect([fmtRp(106100), fmtRp(2_500_000), fmtRp(1_234_000_000), fmtRp(3.4e12)]).toEqual(['Rp106,100', 'Rp2.5 m', 'Rp1.23 bn', 'Rp3.4 T']);
  // From 1,000 up a price is whole rupiah, so an adjusted price or a target does not trail decimals.
  expect([fmtPrice(8163.07), fmtPrice(12345.5), fmtPrice(999.5)]).toEqual(['8,163', '12,346', '999.5']);
});

it('formats axis prices, volumes and changes with thousands separators', () => {
  expect([fmtAxisPrice(9600), fmtAxisPrice(12500.4), fmtAxisPrice(95), fmtAxisPrice(47.271)]).toEqual(['9,600', '12,500', '95.00', '47.27']);
  expect([fmtVolume(1_234_567_890), fmtVolume(456_700_000), fmtVolume(12_345), fmtVolume(999), fmtVolume(0)])
    .toEqual(['1.23B', '456.7M', '12.35K', '999', '0']);
  expect([fmtChange(25, 0.4098), fmtChange(-1250, -2.1), fmtChange(0, 0)]).toEqual(['+25 (+0.41%)', '−1,250 (−2.10%)', '0 (0.00%)']);
  expect([fmtRatio(2.5349), fmtRatio(0.4), fmtRatio(1234.5), fmtRatio(null), fmtRatio(NaN)]).toEqual(['2.53×', '0.40×', '1,234.50×', '—', '—']);
});

it('rupiah switches unit exactly at a million, a billion and a trillion', () => {
  expect([fmtRp(999_999), fmtRp(1e6), fmtRp(500_000_000), fmtRp(1e9), fmtRp(999_000_000_000), fmtRp(1e12)])
    .toEqual(['Rp999,999', 'Rp1 m', 'Rp500 m', 'Rp1 bn', 'Rp999 bn', 'Rp1 T']);
  expect([fmtRp(0), fmtRp(1234.6)]).toEqual(['Rp0', 'Rp1,235']);
});

it('dollars switch unit at a thousand, a million and a billion; IDX money is exactly fmtRp', () => {
  expect([fmtMoney(1_234_000_000, 'US'), fmtMoney(456_700_000, 'CC'), fmtMoney(12_345, 'US'), fmtMoney(950, 'CC')])
    .toEqual(['$1.23 B', '$456.7 M', '$12.35 K', '$950']);
  expect([fmtMoney(999, 'US'), fmtMoney(1e6, 'US'), fmtMoney(1e9, 'US'), fmtMoney(1e3, 'US'), fmtMoney(0, 'US')])
    .toEqual(['$999', '$1 M', '$1 B', '$1 K', '$0']);
  for (const v of [0, 1234.6, 106100, 2_500_000, 1_234_000_000, 3.4e12]) expect(fmtMoney(v, 'IDX')).toBe(fmtRp(v));
});

it('each market has its own money unit and scale', () => {
  expect([moneyUnit('IDX'), moneyUnit('US'), moneyUnit('CC')]).toEqual(['Rp bn', '$ M', '$ M']);
  expect([moneyScale('IDX'), moneyScale('US'), moneyScale('CC')]).toEqual([1e9, 1e6, 1e6]);
});

it('names and abbreviations of patterns', () => {
  expect(humanName('double_bottom')).toBe('Double bottom');
  expect(humanName('regular_bullish_rsi')).toBe('Regular bullish RSI');
  expect(humanName('inverse_head_and_shoulders')).toBe('Inverse head and shoulders');
  expect([abbrev('three_white_soldiers'), abbrev('bullish_engulfing'), abbrev('doji')]).toEqual(['3WS', 'BE', 'D']);
});

it('errorText strips the Electron IPC prefix', () => {
  expect(errorText(new Error("Error invoking remote method 'settings:save-token': Error: EODHD token is empty"))).toBe('EODHD token is empty');
  expect(errorText(new Error('plain'))).toBe('plain');
  expect(errorText('text')).toBe('text');
});

it('errorText reads the message of an error-like object from another realm', () => {
  expect(errorText({ message: "Error invoking remote method 'sync:run': Error: offline" })).toBe('offline');
});

it.each([[-4.5e9, '−Rp4.5 bn'], [-2.5e12, '−Rp2.5 T'], [-3.2e6, '−Rp3.2 m'], [-950, '−Rp950'], [0, 'Rp0'], [4.5e9, 'Rp4.5 bn']])(
  'fmtRp(%d) is %s', (v, text) => expect(fmtRp(v)).toBe(text));
