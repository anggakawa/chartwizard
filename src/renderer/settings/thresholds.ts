// The engine thresholds as editable text fields, and the text turned back into the overrides the main process stores.
// Pure: no DOM, no window.idx.
import type { EngineConfig } from '../../engine/index';

/** One editable setting: a number or a list of numbers, by dotted path (`double.peakTolAtr`, `candleSettings.BodyDoji.factor`). */
export type ConfigField = { path: string; group: string; defaultValue: number | number[] };

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumbers = (v: unknown): v is number[] => Array.isArray(v) && v.every(n => typeof n === 'number');

/** The numeric settings and number lists of `defaults`, in key order. Text settings (a candle setting's `range`) are not editable. */
export function configFields(defaults: EngineConfig): ConfigField[] {
  const fields: ConfigField[] = [];
  const walk = (node: Obj, prefix: string[]): void => {
    for (const [key, value] of Object.entries(node)) {
      const path = [...prefix, key];
      if (isObj(value)) { walk(value, path); continue; }
      // A scalar or a list at the top level belongs to no group of its own.
      const group = prefix.length === 0 ? 'general' : prefix[0];
      if (typeof value === 'number') fields.push({ path: path.join('.'), group, defaultValue: value });
      else if (isNumbers(value)) fields.push({ path: path.join('.'), group, defaultValue: [...value] });
    }
  };
  walk(defaults, []);
  return fields;
}

/** The value of `path` inside `node`, or undefined when any step is missing (a partial group or candle setting). */
function valueAt(node: unknown, path: string[]): unknown {
  return path.reduce<unknown>((cur, key) => (isObj(cur) ? cur[key] : undefined), node);
}

/** The field's current value as text: the override when there is one, else the default; a list joined with ', '. */
export function fieldText(f: ConfigField, overrides: Partial<EngineConfig>): string {
  const override = valueAt(overrides, f.path.split('.'));
  const value = typeof override === 'number' || isNumbers(override) ? override : f.defaultValue;
  return Array.isArray(value) ? value.join(', ') : String(value);
}

/**
 * The text of every field for the given overrides: the form's starting state. It holds every field, not just the
 * overridden ones, so that saving the form unchanged keeps the overrides saved before.
 */
export function initialEdits(defaults: EngineConfig, overrides: Partial<EngineConfig>): Record<string, string> {
  return Object.fromEntries(configFields(defaults).map(f => [f.path, fieldText(f, overrides)]));
}

const NUMBER_ERROR = 'Enter a number ≥ 0';
const LIST_ERROR = 'Enter positive numbers separated by commas';

function parseNumber(text: string): number | null {
  const n = Number(text);   // Number('') and Number('  ') are 0, which is not what an empty box means
  return text.trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null;
}

function parseList(text: string): number[] | null {
  const list = text.split(',').map(part => (part.trim() === '' ? NaN : Number(part)));
  return list.every(n => Number.isFinite(n) && n > 0) ? list : null;
}

const sameValue = (a: number | number[], b: number | number[]): boolean =>
  Array.isArray(a) || Array.isArray(b) ? Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((n, i) => n === b[i]) : a === b;

/**
 * Overrides from the form text, by field path. A value equal to its default is not an override, so an untouched form
 * gives `{}` and the pattern cache keeps the plain engine version. A changed field is emitted as its whole group with the
 * other settings at their defaults (under `candleSettings`, the whole table with the changed setting complete).
 * A field that does not parse is reported in `errors` and left out.
 */
export function buildOverrides(defaults: EngineConfig, edits: Record<string, string>): { overrides: Partial<EngineConfig>; errors: Record<string, string> } {
  const overrides: Obj = {};
  const errors: Record<string, string> = {};
  for (const f of configFields(defaults)) {
    const text = edits[f.path];
    if (text === undefined) continue;
    const value = Array.isArray(f.defaultValue) ? parseList(text) : parseNumber(text);
    if (value === null) { errors[f.path] = Array.isArray(f.defaultValue) ? LIST_ERROR : NUMBER_ERROR; continue; }
    if (sameValue(value, f.defaultValue)) continue;
    const [first, ...rest] = f.path.split('.');
    if (rest.length === 0) { overrides[first] = value; continue; }
    const group = (overrides[first] ??= structuredClone((defaults as Obj)[first])) as Obj;
    // Under candleSettings the group's members are settings of their own: [name, field].
    const holder = rest.length === 1 ? group : (group[rest[0]] as Obj);
    holder[rest[rest.length - 1]] = value;
  }
  return { overrides: overrides as Partial<EngineConfig>, errors };
}
