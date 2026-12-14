// The legend credits Arthara ("Data: Arthara") whenever what the chart draws came from the add-on (spec §6.5).
import { expect, it } from 'vitest';
import { headerCredits, historyCredit, rowText } from '../../../src/renderer/chart/legend';
import type { ChartPayload } from '../../../src/shared/ipc';

const payload = (over: Partial<ChartPayload> = {}): Pick<ChartPayload, 'historyVendor' | 'live'> => ({ live: null, ...over });

it('credits intraday history from the add-on, with or without a delayed live bar', () => {
  expect(historyCredit(payload({ historyVendor: 'arthara' }))).toBe('Data: Arthara');
  expect(historyCredit(payload({ historyVendor: 'arthara', live: { date: 20261204, asOf: 1_764_813_600 } }))).toBe('Data: Arthara');
});

it('leaves it to the live bar when the add-on’s own live bar already credits it', () => {
  expect(historyCredit(payload({ historyVendor: 'arthara', live: { date: 20261204, asOf: 1_764_813_600, source: 'realtime', vendor: 'arthara' } }))).toBeNull();
});

it('says nothing of Arthara for Yahoo history', () => {
  expect(historyCredit(payload())).toBeNull();
});

it('knows when the legend’s first row credits Arthara: its live bar, or intraday history from it', () => {
  expect(headerCredits(payload({ live: { date: 20261204, asOf: 1_764_813_600, source: 'realtime', vendor: 'arthara' } }))).toBe(true);
  expect(headerCredits(payload({ historyVendor: 'arthara' }))).toBe(true);
  expect(headerCredits(payload({ live: { date: 20261204, asOf: 1_764_813_600, source: 'realtime' } }))).toBe(false);
  expect(headerCredits(payload())).toBe(false);
});

it('drops an indicator’s own credit only while the first row carries it, so the legend still says it once', () => {
  expect(rowText('Last bar: 96% of volume had an aggressor. Data: Arthara', true)).toBe('Last bar: 96% of volume had an aggressor.');
  expect(rowText('Data: Arthara', true)).toBe('');
  expect(rowText('Last bar: 96% of volume had an aggressor. Data: Arthara', false)).toBe('Last bar: 96% of volume had an aggressor. Data: Arthara');
  expect(rowText('Uptrend +4.0% · R² 0.91', true)).toBe('Uptrend +4.0% · R² 0.91');
});
