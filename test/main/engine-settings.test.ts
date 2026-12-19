import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULTS, ENGINE_VERSION } from '../../src/engine';
import type { Db } from '../../src/main/db/open';
import { openDb } from '../../src/main/db/open';
import { getSetting, setSetting } from '../../src/main/db/settings';
import { backtestVersion, cacheVersion, getEngineOverrides, setEngineOverrides, validateOverrides, WHOLE_NUMBERS } from '../../src/main/engine-settings';
import { KEYS } from '../../src/main/settings-keys';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});
afterEach(() => {
  db.close();
});

const CANDLE_NAMES = Object.keys(DEFAULTS.candleSettings);
/** `at('double.peakTolAtr', 1)` is `{ double: { peakTolAtr: 1 } }`. */
const at = (path: string, value: unknown): unknown => path.split('.').reduceRight<unknown>((inner, key) => ({ [key]: inner }), value);

describe('cacheVersion', () => {
  it('is the engine version until thresholds are overridden', () => {
    expect(cacheVersion({})).toBe(ENGINE_VERSION);
    const a = cacheVersion({ double: { ...DEFAULTS.double, peakTolAtr: 1 } });
    expect(a).toMatch(new RegExp(`^${ENGINE_VERSION.replaceAll('.', '\\.')}\\+[0-9a-f]{8}$`));
    const reversed = Object.fromEntries(Object.entries({ ...DEFAULTS.double, peakTolAtr: 1 }).reverse());
    expect(cacheVersion(validateOverrides({ double: reversed }))).toBe(a);   // key order is irrelevant
    expect(cacheVersion({ double: { ...DEFAULTS.double, peakTolAtr: 0.75 } })).not.toBe(a);
  });
  it('is the 8-digit FNV-1a hash of the key-sorted JSON, so a stored version survives app updates', () => {
    // Expected values come from a separate BigInt implementation of FNV-1a over the UTF-16 code units of the sorted JSON.
    expect(cacheVersion({ liveBars: 30 })).toBe(`${ENGINE_VERSION}+daddb2ce`);
    expect(cacheVersion(validateOverrides({ double: { minDepthAtr: 2, peakTolAtr: 1, minBarsApart: 10 } }))).toBe(`${ENGINE_VERSION}+1f6add1f`);
    expect(cacheVersion(validateOverrides({ pivotScales: [2, 4], candleSettings: { BodyDoji: { factor: 0.2 } } }))).toBe(`${ENGINE_VERSION}+eb9bba33`);
    expect(cacheVersion(validateOverrides({ candleSettings: { BodyDoji: { factor: 0.2 } }, pivotScales: [2, 4] }))).toBe(`${ENGINE_VERSION}+eb9bba33`);
  });
  it('keeps the leading zeros of the hash', () => {
    expect(cacheVersion({ liveBars: 11 })).toBe(`${ENGINE_VERSION}+006fac0d`);
  });
  it('depends on the order of array entries', () => {
    expect(cacheVersion({ pivotScales: [2, 4] })).not.toBe(cacheVersion({ pivotScales: [4, 2] }));
  });
});

describe('validateOverrides', () => {
  it('accepts known numeric settings and rejects unknown keys or bad values', () => {
    expect(validateOverrides({ liveBars: 30, pivotScales: [2, 4] })).toEqual({ liveBars: 30, pivotScales: [2, 4] });
    expect(() => validateOverrides({ foo: 1 })).toThrow('Unknown engine setting: foo');
    expect(() => validateOverrides({ double: { peakTolAtr: -1 } })).toThrow('Invalid value for double.peakTolAtr');
    expect(() => validateOverrides({ pivotScales: [] })).toThrow('Invalid value for pivotScales');
    expect(() => validateOverrides({ candleSettings: { BodyDoji: { range: 'realBody' } } })).toThrow('Invalid value for candleSettings.BodyDoji.range');
    expect(() => validateOverrides([1])).toThrow('Engine settings must be an object');
  });

  it('only a plain object can hold settings', () => {
    for (const bad of [null, undefined, 5, 'liveBars', true, [], new Map(), new Date(0)])
      expect(() => validateOverrides(bad), String(bad)).toThrow('Engine settings must be an object');
    expect(validateOverrides({})).toEqual({});
  });

  it('names the dotted path of an unknown key at any depth', () => {
    expect(() => validateOverrides({ double: { foo: 1 } })).toThrow('Unknown engine setting: double.foo');
    expect(() => validateOverrides({ candleSettings: { Nope: {} } })).toThrow('Unknown engine setting: candleSettings.Nope');
    expect(() => validateOverrides({ candleSettings: { BodyLong: { foo: 1 } } })).toThrow('Unknown engine setting: candleSettings.BodyLong.foo');
  });
  it('treats names inherited from Object.prototype as unknown settings', () => {
    expect(() => validateOverrides({ constructor: 1 })).toThrow('Unknown engine setting: constructor');
    expect(() => validateOverrides({ double: { toString: 1 } })).toThrow('Unknown engine setting: double.toString');
    expect(() => validateOverrides(JSON.parse('{"__proto__":{"liveBars":1}}'))).toThrow('Unknown engine setting: __proto__');
  });

  it('a number setting must be a finite number of at least 0', () => {
    expect(validateOverrides({ double: { peakTolAtr: 0 }, score: { fit: 0.25 } })).toEqual({ double: { peakTolAtr: 0 }, score: { fit: 0.25 } });
    for (const bad of [-0.1, NaN, Infinity, -Infinity, '5', null, undefined, [1], {}])
      expect(() => validateOverrides({ double: { peakTolAtr: bad } }), String(bad)).toThrow('Invalid value for double.peakTolAtr');
    expect(() => validateOverrides({ candleSettings: { ShadowLong: { period: -1 } } })).toThrow('Invalid value for candleSettings.ShadowLong.period');
  });

  it('an array setting must be a non-empty array of finite numbers above 0', () => {
    expect(validateOverrides({ pivotScales: [0.5, 2.5] })).toEqual({ pivotScales: [0.5, 2.5] });
    for (const bad of [[], [0], [2, -1], [NaN], [Infinity], ['2'], [[2]], [null], new Array(2), 3, '2', null, {}])
      expect(() => validateOverrides({ pivotScales: bad }), JSON.stringify(bad)).toThrow('Invalid value for pivotScales');
    expect(() => validateOverrides({ lines: { windowSizes: [] } })).toThrow('Invalid value for lines.windowSizes');
  });

  it('a group takes a plain object and allows it to be partial', () => {
    expect(validateOverrides({ double: { peakTolAtr: 1 }, candleSettings: { BodyDoji: { factor: 0.2 } } }))
      .toEqual({ double: { peakTolAtr: 1 }, candleSettings: { BodyDoji: { factor: 0.2 } } });
    for (const bad of [5, 'x', null, [1], new Map()]) {
      expect(() => validateOverrides({ double: bad }), String(bad)).toThrow('Invalid value for double');
      expect(() => validateOverrides({ candleSettings: { BodyDoji: bad } }), String(bad)).toThrow('Invalid value for candleSettings.BodyDoji');
    }
    expect(() => validateOverrides({ candleSettings: 3 })).toThrow('Invalid value for candleSettings');
  });

  it('a text setting (a candle range) must equal its default', () => {
    expect(validateOverrides({ candleSettings: { BodyDoji: { range: 'highLow' } } })).toEqual({ candleSettings: { BodyDoji: { range: 'highLow' } } });
    expect(() => validateOverrides({ candleSettings: { BodyDoji: { range: 5 } } })).toThrow('Invalid value for candleSettings.BodyDoji.range');
    expect(() => validateOverrides({ candleSettings: { BodyDoji: { range: 'highlow' } } })).toThrow('Invalid value for candleSettings.BodyDoji.range');
  });

  it('periods and bar counts must be whole numbers', () => {
    expect(() => validateOverrides({ atrPeriod: 0 })).toThrow('Invalid value for atrPeriod');
    expect(() => validateOverrides({ liveBars: 2.5 })).toThrow('Invalid value for liveBars');
    expect(() => validateOverrides({ lines: { windowSizes: [6, 4.5] } })).toThrow('Invalid value for lines.windowSizes');
    expect(validateOverrides({ candleSettings: { ShadowLong: { period: 0 } }, double: { minDepthAtr: 2.5 } }))
      .toEqual({ candleSettings: { ShadowLong: { period: 0 } }, double: { minDepthAtr: 2.5 } });
  });

  it('accepts the detector-fix settings, and a 0.3.0 override still validates without them', () => {
    const o = { activity: { maxInactiveShare: 0.3 }, double: { priorMoveAtr: 2.5, wickTolAtr: 0.5, minReboundBars: 0 }, hs: { maxNeckTiltAtr: 2 }, lines: { rectMinHeightAtr: 3 } };
    expect(validateOverrides(o)).toEqual(o);
    expect(validateOverrides({ double: { peakTolAtr: 1 } })).toEqual({ double: { peakTolAtr: 1 } });
    expect(() => validateOverrides({ activity: { maxInactiveShare: -1 } })).toThrow('Invalid value for activity.maxInactiveShare');
    expect(() => validateOverrides({ activity: { minDistinctCloses: 7.5 } })).toThrow('Invalid value for activity.minDistinctCloses');
    expect(() => validateOverrides({ double: { priorBars: 0 } })).toThrow('Invalid value for double.priorBars');
    expect(() => validateOverrides({ activity: { nope: 1 } })).toThrow('Unknown engine setting: activity.nope');
  });

  it('lists every bar, period and item count as a whole number, and no other setting', () => {
    const MIN_1 = ['atrPeriod', 'rsiPeriod', 'smaFast', 'smaSlow', 'volAvgPeriod', 'liveBars', 'candle.trendBars', 'double.minBarsApart',
      'double.priorBars', 'hs.priorBars', 'activity.minDistinctCloses',
      'lines.minTouches', 'lines.windowSizes', 'flag.poleMaxBars', 'flag.minBars', 'flag.maxBars', 'cup.minBars', 'cup.handleMinBars',
      'cup.handleMaxBars', 'sr.keepEach', 'trendline.keepEach', 'trendline.maxPivots', 'divergence.minBars', 'divergence.maxBars',
      'elliott.minLegBars', 'elliott.ewoFast', 'elliott.ewoSlow'];
    const MIN_0 = ['candleSettings.*.period', 'divergence.extremeWindow', 'confluence.windowBars', 'double.minReboundBars', 'elliott.maxSkip'];
    expect(Object.keys(WHOLE_NUMBERS).sort()).toEqual([...MIN_1, ...MIN_0].sort());
    for (const p of MIN_1) expect(WHOLE_NUMBERS[p], p).toBe(1);
    for (const p of MIN_0) expect(WHOLE_NUMBERS[p], p).toBe(0);
  });
  it('enforces each whole-number setting at its own minimum', () => {
    for (const [pattern, min] of Object.entries(WHOLE_NUMBERS)) {
      const isArray = pattern === 'lines.windowSizes';
      const wrap = (n: number) => (isArray ? [n] : n);
      for (const name of pattern.includes('*') ? CANDLE_NAMES : ['']) {
        const path = pattern.replace('*', name);
        expect(validateOverrides(at(path, wrap(min))), path).toEqual(at(path, wrap(min)));          // the minimum itself is allowed
        expect(() => validateOverrides(at(path, wrap(min + 0.5))), path).toThrow(`Invalid value for ${path}`);
        if (min === 1) expect(() => validateOverrides(at(path, wrap(0))), path).toThrow(`Invalid value for ${path}`);
      }
    }
  });

  it('returns a copy that shares nothing with the input', () => {
    const input = { double: { peakTolAtr: 1 }, pivotScales: [2, 4], lines: { windowSizes: [6, 5] } };
    const out = validateOverrides(input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
    expect(out.double).not.toBe(input.double);
    expect(out.pivotScales).not.toBe(input.pivotScales);
    out.pivotScales!.push(8);
    expect(input.pivotScales).toEqual([2, 4]);
  });
});

describe('engine overrides storage', () => {
  it('setEngineOverrides stores validated overrides and {} clears them', () => {
    const o = { double: { ...DEFAULTS.double, peakTolAtr: 1 } };
    expect(setEngineOverrides(db, o)).toEqual(o);
    expect(getEngineOverrides(db)).toEqual(o);
    expect(() => setEngineOverrides(db, { foo: 1 })).toThrow('Unknown engine setting: foo');
    expect(getEngineOverrides(db)).toEqual(o);
    setEngineOverrides(db, {});
    expect(getSetting(db, KEYS.engineOverrides)).toBeNull();
    expect(getEngineOverrides(db)).toEqual({});
  });
  it('stores the overrides as JSON under engine.overrides', () => {
    setEngineOverrides(db, { liveBars: 30 });
    expect(getSetting(db, 'engine.overrides')).toBe('{"liveBars":30}');
  });
  it('rejects a non-object without touching what is stored', () => {
    setEngineOverrides(db, { liveBars: 30 });
    expect(() => setEngineOverrides(db, [1])).toThrow('Engine settings must be an object');
    expect(getEngineOverrides(db)).toEqual({ liveBars: 30 });
  });
  it('reads as defaults when nothing is stored', () => {
    expect(getEngineOverrides(db)).toEqual({});
  });
  it('reads as defaults when the stored text is not valid overrides, so a bad row cannot block scans or Settings', () => {
    for (const stored of ['{not json', '[1]', '{"foo":1}', '{"atrPeriod":0}', 'null']) {
      setSetting(db, KEYS.engineOverrides, stored);
      expect(getEngineOverrides(db), stored).toEqual({});
    }
    expect(setEngineOverrides(db, { liveBars: 30 })).toEqual({ liveBars: 30 });
    expect(getEngineOverrides(db)).toEqual({ liveBars: 30 });
  });
  it('tells onInvalid why a stored row was ignored, naming a setting path but never quoting the row', () => {
    const reasons: string[] = [];
    for (const stored of ['{not json', '[1]', '{"foo":1}', '{"atrPeriod":0}']) {
      setSetting(db, KEYS.engineOverrides, stored);
      getEngineOverrides(db, r => reasons.push(r));
    }
    setEngineOverrides(db, { liveBars: 30 });
    getEngineOverrides(db, r => reasons.push(r));
    expect(reasons).toEqual(['not valid JSON', 'Engine settings must be an object', 'Unknown engine setting: foo', 'Invalid value for atrPeriod']);
  });
});

it('backtestVersion joins the add-on engine version and the cache version', () => {
  expect(backtestVersion('bt-7', {})).toBe(`bt-7:${cacheVersion({})}`);
  expect(backtestVersion('bt-7', { liveBars: 5 })).toBe(`bt-7:${cacheVersion({ liveBars: 5 })}`);
  expect(backtestVersion('bt-7', {})).toBe(`bt-7:${ENGINE_VERSION}`);
});
it('keeps the store version byte-identical for the rules the add-on records today', () => {
  // The add-on's BACKTEST_VERSION is '2': a store built before the split is the store this build keeps reading.
  expect(backtestVersion('2', {})).toBe(`2:${ENGINE_VERSION}`);
  expect(backtestVersion('2', { liveBars: 5 })).toBe(`2:${cacheVersion({ liveBars: 5 })}`);
});
