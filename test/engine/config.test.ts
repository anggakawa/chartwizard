import { expect, it } from 'vitest';
import { DEFAULTS, ENGINE_VERSION, resolveConfig } from '../../src/engine/config';
import { configFields } from '../../src/renderer/settings/thresholds';
import type { CandleSettingName, EngineConfig } from '../../src/engine/config';

it('defaults match the spec', () => {
  expect(ENGINE_VERSION).toBe('1.0.0');
  expect(DEFAULTS.pivotScales).toEqual([2, 3.5, 6]);
  expect(DEFAULTS.candleSettings.BodyDoji).toEqual({ range: 'highLow', period: 10, factor: 0.1 });
  expect(DEFAULTS.candleSettings.ShadowShort).toEqual({ range: 'shadows', period: 10, factor: 1 });
  expect(DEFAULTS.candleSettings.ShadowLong).toEqual({ range: 'realBody', period: 0, factor: 1 });
  expect(DEFAULTS.double).toEqual({
    peakTolAtr: 0.5, minBarsApart: 10, minDepthAtr: 2, priorBars: 30, priorMoveAtr: 3, wickTolAtr: 1, minReboundBars: 2,
  });
  expect(DEFAULTS.cup.handleMaxRetrace).toBeCloseTo(1 / 3, 12);
  expect(DEFAULTS.cup.minBars).toBe(15);
  expect(DEFAULTS.confluence).toEqual({ windowBars: 3, bonus: 0.15 });
});
it('resolveConfig merges one group without touching the others', () => {
  const cfg = resolveConfig({ double: { ...DEFAULTS.double, peakTolAtr: 1 } });
  expect(cfg.double.peakTolAtr).toBe(1);
  expect(cfg.hs).toEqual(DEFAULTS.hs);
  expect(resolveConfig()).toEqual(DEFAULTS);
  expect(DEFAULTS.double.peakTolAtr).toBe(0.5);
});
it('resolveConfig spreads partial groups and partial candle settings over the defaults', () => {
  const partial = (o: unknown) => resolveConfig(o as Partial<EngineConfig>);   // Plan 3 stores overrides like these
  expect(partial({ double: { peakTolAtr: 1 } }).double).toEqual({ ...DEFAULTS.double, peakTolAtr: 1 });
  const cfg = partial({ candleSettings: { BodyDoji: { factor: 0.2 } } });
  expect(cfg.candleSettings.BodyDoji).toEqual({ range: 'highLow', period: 10, factor: 0.2 });
  expect(cfg.candleSettings.BodyLong).toEqual(DEFAULTS.candleSettings.BodyLong);
  expect(DEFAULTS.candleSettings.BodyDoji.factor).toBe(0.1);
});
it('resolveConfig replaces arrays and returns fresh objects, never the defaults’ own', () => {
  const cfg = resolveConfig({ pivotScales: [3], lines: { ...DEFAULTS.lines, windowSizes: [4] } });
  expect(cfg.pivotScales).toEqual([3]);
  expect(cfg.lines.windowSizes).toEqual([4]);
  const fresh = resolveConfig();
  for (const key of Object.keys(DEFAULTS) as (keyof EngineConfig)[]) {
    if (typeof DEFAULTS[key] === 'object') expect(fresh[key], key).not.toBe(DEFAULTS[key]);
  }
  for (const name of Object.keys(DEFAULTS.candleSettings) as CandleSettingName[]) {
    expect(fresh.candleSettings[name], name).not.toBe(DEFAULTS.candleSettings[name]);
  }
  expect(fresh.lines.windowSizes).not.toBe(DEFAULTS.lines.windowSizes);
});
it('DEFAULTS is deep-frozen: a stray write throws and cannot change what resolveConfig returns later', () => {
  const before = structuredClone(resolveConfig());
  expect(() => { DEFAULTS.liveBars = 5; }).toThrow(TypeError);
  expect(() => { DEFAULTS.cup.minBars = 3; }).toThrow(TypeError);
  expect(() => { DEFAULTS.candleSettings.BodyDoji.factor = 1; }).toThrow(TypeError);
  expect(() => { DEFAULTS.pivotScales.push(9); }).toThrow(TypeError);
  expect(() => { DEFAULTS.lines.windowSizes[0] = 4; }).toThrow(TypeError);
  expect(resolveConfig()).toEqual(before);
});
it('what resolveConfig returns is the caller’s own to change', () => {
  const cfg = resolveConfig();
  cfg.liveBars = 5; cfg.cup.minBars = 3; cfg.candleSettings.BodyDoji.factor = 1; cfg.pivotScales.push(9); cfg.lines.windowSizes[0] = 4;
  expect(cfg).toMatchObject({ liveBars: 5, cup: { minBars: 3 }, pivotScales: [2, 3.5, 6, 9], lines: { windowSizes: [4, 5] } });
  expect(resolveConfig()).toEqual(DEFAULTS);
  expect(resolveConfig().cup.minBars).toBe(15);
});
it('a saved 0.3.0 override keeps the new defaults of its group', () => {
  const cfg = resolveConfig({ double: { peakTolAtr: 1 } } as Partial<EngineConfig>);
  expect(cfg.double.peakTolAtr).toBe(1);
  expect(cfg.double.priorBars).toBe(30);
  expect(cfg.double.minReboundBars).toBe(2);
  expect(cfg.activity).toEqual({ maxInactiveShare: 0.15, minDistinctCloses: 8 });
});
it('resolveConfig has every detector-fix default', () => {
  const cfg = resolveConfig({});
  expect(cfg.double).toMatchObject({ priorBars: 30, priorMoveAtr: 3, wickTolAtr: 1, minReboundBars: 2 });
  expect(cfg.hs).toMatchObject({ priorBars: 30, priorMoveAtr: 3, maxNeckTiltAtr: 1.5, wickTolAtr: 1 });
  expect(cfg.lines).toMatchObject({ rectMaxDriftAtr: 1, rectMinHeightAtr: 2 });
  expect(cfg.activity).toEqual({ maxInactiveShare: 0.15, minDistinctCloses: 8 });
});
it('resolveConfig merges the activity group like the others', () => {
  const cfg = resolveConfig({ activity: { maxInactiveShare: 0.3 } } as Partial<EngineConfig>);
  expect(cfg.activity).toEqual({ maxInactiveShare: 0.3, minDistinctCloses: 8 });
  expect(cfg.activity).not.toBe(DEFAULTS.activity);
  expect(DEFAULTS.activity.maxInactiveShare).toBe(0.15);
});
it('Settings lists the new fields', () => {
  const paths = configFields(DEFAULTS).map(f => f.path);
  for (const p of ['activity.maxInactiveShare', 'activity.minDistinctCloses', 'double.priorMoveAtr', 'hs.maxNeckTiltAtr', 'lines.rectMinHeightAtr'])
    expect(paths, p).toContain(p);
});
