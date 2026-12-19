import { DEFAULTS, ENGINE_VERSION, type EngineConfig } from '../engine';
import type { Db } from './db/open';
import { deleteSetting, getSetting, setJson } from './db/settings';
import { KEYS } from './settings-keys';

/**
 * The settings that count bars, periods or items, by dotted path, with the lowest value each accepts.
 * A candle setting's name is written `*`. Every other number may be fractional.
 */
export const WHOLE_NUMBERS: Readonly<Record<string, 0 | 1>> = {
  atrPeriod: 1, rsiPeriod: 1, smaFast: 1, smaSlow: 1, volAvgPeriod: 1, liveBars: 1,
  'candle.trendBars': 1,
  'double.minBarsApart': 1, 'double.priorBars': 1, 'double.minReboundBars': 0,
  'hs.priorBars': 1,
  'activity.minDistinctCloses': 1,
  'lines.minTouches': 1, 'lines.windowSizes': 1,
  'flag.poleMaxBars': 1, 'flag.minBars': 1, 'flag.maxBars': 1,
  'cup.minBars': 1, 'cup.handleMinBars': 1, 'cup.handleMaxBars': 1,
  'sr.keepEach': 1,
  'trendline.keepEach': 1, 'trendline.maxPivots': 1,
  'divergence.minBars': 1, 'divergence.maxBars': 1,
  'elliott.minLegBars': 1, 'elliott.maxSkip': 0, 'elliott.ewoFast': 1, 'elliott.ewoSlow': 1,
  'candleSettings.*.period': 0, 'divergence.extremeWindow': 0, 'confluence.windowBars': 0,
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => Object.prototype.toString.call(v) === '[object Object]';

function wholeMinimum(path: readonly string[]): 0 | 1 | undefined {
  const generic = path[0] === 'candleSettings' ? ['candleSettings', '*', ...path.slice(2)] : path;
  return WHOLE_NUMBERS[generic.join('.')];
}

function isValidNumber(n: unknown, positive: boolean, whole: 0 | 1 | undefined): boolean {
  if (typeof n !== 'number' || !Number.isFinite(n) || (positive ? n <= 0 : n < 0)) return false;
  return whole === undefined || (Number.isInteger(n) && n >= whole);
}

/** Walks `value` alongside the defaults at the same level, throwing on the first unknown key or bad value. */
function check(value: unknown, defaults: unknown, path: readonly string[]): void {
  if (isPlainObject(defaults)) {
    if (!isPlainObject(value)) throw new Error(`Invalid value for ${path.join('.')}`);
    for (const [key, v] of Object.entries(value)) {
      if (!Object.hasOwn(defaults, key)) throw new Error(`Unknown engine setting: ${[...path, key].join('.')}`);
      check(v, defaults[key], [...path, key]);
    }
    return;
  }
  const whole = wholeMinimum(path);
  const ok = typeof defaults === 'number' ? isValidNumber(value, false, whole)
    : Array.isArray(defaults) ? Array.isArray(value) && value.length > 0 && [...value].every(n => isValidNumber(n, true, whole))
    : value === defaults;
  if (!ok) throw new Error(`Invalid value for ${path.join('.')}`);
}

/**
 * Checks threshold overrides against the engine defaults and returns a copy of them.
 * Groups and candle settings may be partial, because the engine spreads each over its default.
 */
export function validateOverrides(o: unknown): Partial<EngineConfig> {
  if (!isPlainObject(o)) throw new Error('Engine settings must be an object');
  check(o, DEFAULTS, []);
  return structuredClone(o) as Partial<EngineConfig>;
}

const sortedKeys = (_key: string, v: unknown): unknown =>
  isPlainObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v;

/** 32-bit FNV-1a over the UTF-16 code units of `s`, as 8 hex digits. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/**
 * The pattern cache's version: the engine version, plus a hash of the overrides when there are any,
 * so changing a threshold rescans every ticker just like an engine bump. Key order does not matter.
 */
export function cacheVersion(overrides: Partial<EngineConfig>): string {
  if (Object.keys(overrides).length === 0) return ENGINE_VERSION;
  return `${ENGINE_VERSION}+${fnv1a(JSON.stringify(overrides, sortedKeys))}`;
}

/**
 * The backtest store's version: the engine version the add-on's rules are, a colon, `cacheVersion(overrides)`. The add-on hands
 * the engine version in (`ProResearchRuntime.backtestVersion`), so a store built by the rules keeps reading as the same version.
 */
export function backtestVersion(engineVersion: string, overrides: Partial<EngineConfig>): string {
  return `${engineVersion}:${cacheVersion(overrides)}`;
}

/**
 * The stored overrides. A row that is not valid overrides (hand-edited, or from a build with other settings) reads as none,
 * and `onInvalid` hears why: the validation message, which names a setting path, or 'not valid JSON' (never the row's text).
 */
export function getEngineOverrides(db: Db, onInvalid?: (reason: string) => void): Partial<EngineConfig> {
  const stored = getSetting(db, KEYS.engineOverrides);
  if (stored === null) return {};
  try {
    return validateOverrides(JSON.parse(stored));
  } catch (e) {
    onInvalid?.(e instanceof SyntaxError ? 'not valid JSON' : e instanceof Error ? e.message : String(e));
    return {};
  }
}

/** Validates and stores the overrides, returning the validated copy; `{}` removes them. */
export function setEngineOverrides(db: Db, o: unknown): Partial<EngineConfig> {
  const valid = validateOverrides(o);
  if (Object.keys(valid).length === 0) deleteSetting(db, KEYS.engineOverrides);
  else setJson(db, KEYS.engineOverrides, valid);
  return valid;
}
