import { expect, it } from 'vitest';
import { DEFAULTS } from '../../../src/engine/index';
import { buildOverrides, configFields, fieldText, initialEdits } from '../../../src/renderer/settings/thresholds';

it('lists every numeric setting with its group and skips text settings', () => {
  const f = configFields(DEFAULTS);
  expect(f).toContainEqual({ path: 'atrPeriod', group: 'general', defaultValue: 14 });
  expect(f).toContainEqual({ path: 'pivotScales', group: 'general', defaultValue: [2, 3.5, 6] });
  expect(f).toContainEqual({ path: 'double.peakTolAtr', group: 'double', defaultValue: 0.5 });
  expect(f).toContainEqual({ path: 'candleSettings.BodyDoji.factor', group: 'candleSettings', defaultValue: 0.1 });
  expect(f.some(x => x.path.endsWith('.range'))).toBe(false);
});

it('lists the settings in key order, with an array inside a group as a field of that group', () => {
  const f = configFields(DEFAULTS);
  expect(f.slice(0, 8).map(x => x.path)).toEqual(['atrPeriod', 'rsiPeriod', 'smaFast', 'smaSlow', 'volAvgPeriod', 'pivotScales', 'liveBars', 'volumeSpike']);
  expect(f).toContainEqual({ path: 'lines.windowSizes', group: 'lines', defaultValue: [6, 5] });
  expect(f.filter(x => x.path.startsWith('candleSettings.BodyLong.')).map(x => x.path))
    .toEqual(['candleSettings.BodyLong.period', 'candleSettings.BodyLong.factor']);
});

it('fieldText shows the override or the default', () => {
  const pivots = configFields(DEFAULTS).find(f => f.path === 'pivotScales')!;
  expect(fieldText(pivots, {})).toBe('2, 3.5, 6');
  expect(fieldText(pivots, { pivotScales: [3] })).toBe('3');
});

it('fieldText reads a setting inside a partly overridden group or candle setting', () => {
  const field = (path: string) => configFields(DEFAULTS).find(f => f.path === path)!;
  const overrides = { double: { peakTolAtr: 1 }, candleSettings: { BodyDoji: { factor: 0.2 } } } as never;
  expect(fieldText(field('double.peakTolAtr'), overrides)).toBe('1');
  expect(fieldText(field('double.minBarsApart'), overrides)).toBe('10');
  expect(fieldText(field('candleSettings.BodyDoji.factor'), overrides)).toBe('0.2');
  expect(fieldText(field('candleSettings.BodyDoji.period'), overrides)).toBe('10');
  expect(fieldText(field('candleSettings.BodyLong.factor'), overrides)).toBe('1');
});

it('buildOverrides keeps only changed values, as whole groups', () => {
  expect(buildOverrides(DEFAULTS, { 'double.peakTolAtr': '1', atrPeriod: '14', pivotScales: '2, 3.5, 6' }))
    .toEqual({ overrides: { double: { ...DEFAULTS.double, peakTolAtr: 1 } }, errors: {} });
  expect(buildOverrides(DEFAULTS, { 'candleSettings.BodyDoji.factor': '0.2', liveBars: '30' }).overrides).toEqual({ liveBars: 30,
    candleSettings: { ...DEFAULTS.candleSettings, BodyDoji: { ...DEFAULTS.candleSettings.BodyDoji, factor: 0.2 } } });
});

it('buildOverrides puts several changes of one group into one group, and changes an array as a whole', () => {
  expect(buildOverrides(DEFAULTS, { 'hs.headMinAtr': '2', 'hs.maxSpanRatio': '3', 'lines.windowSizes': '8', pivotScales: '3' })).toEqual({
    overrides: { hs: { ...DEFAULTS.hs, headMinAtr: 2, maxSpanRatio: 3 }, lines: { ...DEFAULTS.lines, windowSizes: [8] }, pivotScales: [3] },
    errors: {},
  });
});

it('buildOverrides accepts zero for a number but not for a list entry', () => {
  expect(buildOverrides(DEFAULTS, { 'confluence.bonus': '0' })).toEqual({ overrides: { confluence: { ...DEFAULTS.confluence, bonus: 0 } }, errors: {} });
  expect(buildOverrides(DEFAULTS, { pivotScales: '2, 0' }).errors).toEqual({ pivotScales: 'Enter positive numbers separated by commas' });
});

it('reports unparsable entries per field', () => {
  expect(buildOverrides(DEFAULTS, { 'hs.headMinAtr': 'abc', pivotScales: '2, x', liveBars: '-1' }).errors).toEqual({
    'hs.headMinAtr': 'Enter a number ≥ 0', pivotScales: 'Enter positive numbers separated by commas', liveBars: 'Enter a number ≥ 0' });
});

it('an empty or non-finite entry is an error, not a zero', () => {
  expect(buildOverrides(DEFAULTS, { liveBars: '', 'sr.keepEach': '  ', 'hs.headMinAtr': 'Infinity', pivotScales: '' }).errors).toEqual({
    liveBars: 'Enter a number ≥ 0', 'sr.keepEach': 'Enter a number ≥ 0', 'hs.headMinAtr': 'Enter a number ≥ 0',
    pivotScales: 'Enter positive numbers separated by commas' });
});

it('with an error nothing about that field is emitted, and the other fields still are', () => {
  expect(buildOverrides(DEFAULTS, { liveBars: 'x', smaFast: '8' })).toEqual({ overrides: { smaFast: 8 }, errors: { liveBars: 'Enter a number ≥ 0' } });
});

// The settings form starts from the text of every field, so saving it again must not lose the overrides saved before,
// and an untouched form must leave the pattern cache on the plain engine version (no overrides at all).
it('the form text of every field builds the same overrides again, and none for the defaults', () => {
  expect(buildOverrides(DEFAULTS, initialEdits(DEFAULTS, {}))).toEqual({ overrides: {}, errors: {} });
  const saved = buildOverrides(DEFAULTS, { 'double.peakTolAtr': '1', liveBars: '30', 'lines.windowSizes': '8, 4', 'candleSettings.BodyDoji.factor': '0.2' }).overrides;
  expect(buildOverrides(DEFAULTS, initialEdits(DEFAULTS, saved))).toEqual({ overrides: saved, errors: {} });
});

it('editing a field back to its default drops its override, and the group once nothing in it differs', () => {
  const saved = buildOverrides(DEFAULTS, { 'double.peakTolAtr': '1', liveBars: '30' }).overrides;
  expect(buildOverrides(DEFAULTS, { ...initialEdits(DEFAULTS, saved), 'double.peakTolAtr': '0.5' }).overrides).toEqual({ liveBars: 30 });
  expect(buildOverrides(DEFAULTS, { ...initialEdits(DEFAULTS, saved), liveBars: '20', 'double.peakTolAtr': '0.5' }).overrides).toEqual({});
});
