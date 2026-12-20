// Pure-compute sandbox for Tier-1 community extensions (`chart.indicator`, `engine.detector`, `screener.metric`).
// Runs untrusted math code inside an isolated `node:vm` context with zero Node/FS/network/auth globals, code-gen
// disabled, and a strict per-call CPU timeout so buggy or infinite-loop scripts can never freeze Chartwizard.
import { createContext, Script } from 'node:vm';
import { atr, ema, rollMax, rollMin, rsi, sma, stdev, zigzag } from '../engine/index';
import type { Bar, Bias, PatternHit, PatternKind, PatternStatus } from '../shared/types';

export const SANDBOX_DEFAULT_TIMEOUT_MS = 250;
export const SANDBOX_MAX_SOURCE_BYTES = 2 * 1024 * 1024;
export const SANDBOX_MAX_HITS = 500;
export const SANDBOX_MAX_LINES = 16;

export interface SandboxIndicatorOutput {
  readonly lines: readonly {
    readonly label: string;
    readonly values: readonly number[];
    readonly color: string;
    readonly kind: 'line' | 'histogram' | 'level';
    readonly width?: 1 | 2 | 3 | 4;
    readonly dash?: 'solid' | 'dashed' | 'dotted';
    readonly colors?: readonly string[];
  }[];
  readonly levels?: readonly number[];
  readonly note?: string;
  readonly info?: string;
}

export interface SandboxComputeModule {
  computeIndicator?(id: string, bars: readonly Bar[], params: Record<string, number | string>): SandboxIndicatorOutput | null;
  detectPatterns?(id: string, bars: readonly Bar[]): readonly PatternHit[];
  computeScreenerMetric?(key: string, input: { code: string; bars: readonly Bar[] }): number | null;
}

const FORBIDDEN_PATTERNS: readonly { pattern: RegExp; reason: string }[] = [
  { pattern: /\bimport\s*\(/, reason: 'dynamic import() is not permitted in compute sandbox' },
  { pattern: /\brequire\s*\(/, reason: 'require() is not permitted in compute sandbox' },
  { pattern: /\bprocess\s*\./, reason: 'process access is not permitted in compute sandbox' },
  { pattern: /\bchild_process\b/, reason: 'child_process is not permitted in compute sandbox' },
  { pattern: /constructor\s*\.\s*constructor/, reason: 'Function constructor escape is not permitted in compute sandbox' },
];

/** Deep-freezes plain objects/arrays so sandbox code cannot mutate shared helpers or inputs. */
function deepFreeze<T>(v: T): T {
  if (v !== null && (typeof v === 'object' || typeof v === 'function') && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const key of Object.keys(v as Record<string, unknown>)) {
      deepFreeze((v as Record<string, unknown>)[key]);
    }
  }
  return v;
}

/** Built-in pure indicator math helpers injected read-only as `helpers` into every compute sandbox. */
const SANDBOX_HELPERS = deepFreeze({
  sma: (values: readonly number[], period: number): number[] => sma([...values], period),
  ema: (values: readonly number[], period: number): number[] => ema([...values], period),
  rsi: (values: readonly number[], period: number): number[] => rsi([...values], period),
  atr: (bars: readonly Bar[], period: number): number[] => atr([...bars], period),
  stdev: (values: readonly number[], period: number): number[] => stdev([...values], period),
  rollMax: (values: readonly number[], period: number): number[] => rollMax([...values], period),
  rollMin: (values: readonly number[], period: number): number[] => rollMin([...values], period),
  zigzag: (bars: readonly Bar[], atrArr: readonly number[], k: number) => zigzag([...bars], [...atrArr], k),
});

/**
 * Normalizes simple ESM `export default ...` or `export const/function ...` into a CJS-style `module.exports`
 * wrapper so community authors can ship standard ESM compute modules without needing Node's full ESM loader.
 */
function normalizeToCjs(source: string): string {
  let code = source;
  // Convert `export default <expr>` to `module.exports = <expr>`
  code = code.replace(/\bexport\s+default\s+/g, 'module.exports = ');
  // Convert `export function name(` to `function name(` and attach to exports
  const named: string[] = [];
  code = code.replace(/\bexport\s+(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)/g, (_m, name: string) => {
    named.push(name);
    return `function ${name}`;
  });
  code = code.replace(/\bexport\s+(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/g, (_m, name: string) => {
    named.push(name);
    return `const ${name} =`;
  });
  if (named.length > 0) {
    code += `\n;Object.assign(exports, { ${named.join(', ')} });\n`;
  }
  return code;
}

const VALID_KINDS = new Set<string>(['classic', 'candle', 'level', 'divergence']);
const VALID_BIASES = new Set<string>(['bullish', 'bearish', 'neutral']);
const VALID_LINE_KINDS = new Set<string>(['line', 'histogram', 'level']);
const VALID_DASH = new Set<string>(['solid', 'dashed', 'dotted']);

function sanitizeIndicatorOutput(raw: unknown, barCount: number): SandboxIndicatorOutput | null {
  if (raw === null || raw === undefined || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.lines)) return null;
  const lines: SandboxIndicatorOutput['lines'][number][] = [];
  for (const item of o.lines.slice(0, SANDBOX_MAX_LINES)) {
    if (item === null || typeof item !== 'object') continue;
    const l = item as Record<string, unknown>;
    if (typeof l.label !== 'string' || !Array.isArray(l.values) || typeof l.color !== 'string') continue;
    const kind = VALID_LINE_KINDS.has(String(l.kind)) ? (l.kind as 'line' | 'histogram' | 'level') : 'line';
    const values = l.values.slice(0, barCount).map(v => (typeof v === 'number' && Number.isFinite(v) ? v : Number.NaN));
    while (values.length < barCount) values.push(Number.NaN);
    const width = l.width === 1 || l.width === 2 || l.width === 3 || l.width === 4 ? l.width : undefined;
    const dash = VALID_DASH.has(String(l.dash)) ? (l.dash as 'solid' | 'dashed' | 'dotted') : undefined;
    const colors = Array.isArray(l.colors) && l.colors.every(c => typeof c === 'string') ? l.colors.slice(0, barCount) : undefined;
    lines.push({
      label: l.label.slice(0, 64),
      values,
      color: l.color.slice(0, 32),
      kind,
      ...(width !== undefined ? { width } : {}),
      ...(dash !== undefined ? { dash } : {}),
      ...(colors !== undefined ? { colors } : {}),
    });
  }
  const levels = Array.isArray(o.levels)
    ? o.levels.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).slice(0, 12)
    : undefined;
  return {
    lines,
    ...(levels && levels.length > 0 ? { levels } : {}),
    ...(typeof o.note === 'string' ? { note: o.note.slice(0, 200) } : {}),
    ...(typeof o.info === 'string' ? { info: o.info.slice(0, 200) } : {}),
  };
}

function sanitizePatternHits(raw: unknown, addonId: string, detectorId: string, barCount: number): PatternHit[] {
  if (!Array.isArray(raw)) return [];
  const out: PatternHit[] = [];
  for (const item of raw.slice(0, SANDBOX_MAX_HITS)) {
    if (item === null || typeof item !== 'object') continue;
    const h = item as Record<string, unknown>;
    const startIdx = typeof h.startIdx === 'number' && Number.isInteger(h.startIdx) ? h.startIdx : -1;
    const endIdx = typeof h.endIdx === 'number' && Number.isInteger(h.endIdx) ? h.endIdx : -1;
    if (startIdx < 0 || endIdx < startIdx || endIdx >= barCount) continue;
    const kind: PatternKind = VALID_KINDS.has(String(h.kind)) ? (h.kind as PatternKind) : 'classic';
    const bias: Bias = VALID_BIASES.has(String(h.bias)) ? (h.bias as Bias) : 'neutral';
    const score = typeof h.score === 'number' && Number.isFinite(h.score) ? Math.max(0, Math.min(1, h.score)) : 0.5;
    const rawName = typeof h.name === 'string' && h.name.trim() !== '' ? h.name.trim().slice(0, 80) : detectorId;
    const name = rawName.startsWith(`${addonId}:`) ? rawName : `${addonId}:${rawName}`;
    const status: PatternStatus = h.status === 'forming' || h.status === 'confirmed' || h.status === 'breakout' || h.status === 'failed'
      ? h.status
      : 'confirmed';
    const points = Array.isArray(h.points)
      ? h.points
        .filter((p): p is { idx: number; price: number; role?: unknown } =>
          typeof p === 'object' && p !== null
          && typeof (p as { idx?: unknown }).idx === 'number'
          && typeof (p as { price?: unknown }).price === 'number')
        .slice(0, 24)
        .map(p => ({ idx: p.idx, price: p.price, role: typeof p.role === 'string' && p.role.trim() !== '' ? p.role.slice(0, 32) : 'point' }))
      : [];
    out.push({
      kind,
      name,
      bias,
      status,
      startIdx,
      endIdx,
      score,
      points,
      ...(typeof h.target === 'number' && Number.isFinite(h.target) ? { target: h.target } : {}),
      ...(typeof h.invalidation === 'number' && Number.isFinite(h.invalidation) ? { invalidation: h.invalidation } : {}),
    });
  }
  return out;
}

export interface ComputeSandboxOptions {
  readonly timeoutMs?: number;
}

/**
 * Compiles and loads an untrusted community compute script inside a locked-down `node:vm` context.
 * Every invocation runs under a hard CPU timeout (`timeoutMs`) with zero Node/FS/network/auth access.
 */
export function createComputeSandbox(addonId: string, source: string, opts: ComputeSandboxOptions = {}): SandboxComputeModule {
  const timeout = opts.timeoutMs ?? SANDBOX_DEFAULT_TIMEOUT_MS;
  if (Buffer.byteLength(source, 'utf8') > SANDBOX_MAX_SOURCE_BYTES) {
    throw new Error(`Compute module for "${addonId}" exceeds max size (${SANDBOX_MAX_SOURCE_BYTES} bytes)`);
  }
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(source)) {
      throw new Error(`Compute module for "${addonId}" rejected: ${rule.reason}`);
    }
  }

  const exportsObj: Record<string, unknown> = {};
  const moduleObj = { exports: exportsObj };
  const globals: Record<string, unknown> = {
    module: moduleObj,
    exports: exportsObj,
    helpers: SANDBOX_HELPERS,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    Map,
    Set,
    Float64Array,
    Int32Array,
    Uint32Array,
    Infinity,
    NaN,
    isNaN,
    isFinite,
    parseInt,
    parseFloat,
    Error,
    TypeError,
    RangeError,
  };
  const ctx = createContext(globals, {
    name: `cw-sandbox:${addonId}`,
    codeGeneration: { strings: false, wasm: false },
  });

  const wrapped = `'use strict';\n${normalizeToCjs(source)}`;
  const initScript = new Script(wrapped, { filename: `${addonId}/compute.mjs` });
  initScript.runInContext(ctx, { timeout });

  const exported = (moduleObj.exports ?? exportsObj) as Record<string, unknown>;
  const callScript = new Script('__cw_fn(...__cw_args)', { filename: `${addonId}/call.js` });

  function runExported(fn: unknown, args: unknown[]): unknown {
    if (typeof fn !== 'function') return undefined;
    globals.__cw_fn = fn;
    globals.__cw_args = args;
    try {
      return callScript.runInContext(ctx, { timeout });
    } finally {
      globals.__cw_fn = undefined;
      globals.__cw_args = undefined;
    }
  }

  const indicatorsMap = (exported.indicators && typeof exported.indicators === 'object'
    ? exported.indicators : null) as Record<string, unknown> | null;
  const detectorsMap = (exported.detectors && typeof exported.detectors === 'object'
    ? exported.detectors : null) as Record<string, unknown> | null;
  const metricsMap = (exported.screenerMetrics && typeof exported.screenerMetrics === 'object'
    ? exported.screenerMetrics : null) as Record<string, unknown> | null;

  return {
    computeIndicator(id, bars, params) {
      const fn = indicatorsMap?.[id] ?? (typeof exported.computeIndicator === 'function' ? exported.computeIndicator : null);
      if (!fn) return null;
      const clonedBars = bars.map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
      const raw = indicatorsMap?.[id]
        ? runExported(fn, [clonedBars, { ...params }, SANDBOX_HELPERS])
        : runExported(fn, [id, clonedBars, { ...params }, SANDBOX_HELPERS]);
      return sanitizeIndicatorOutput(raw, bars.length);
    },

    detectPatterns(id, bars) {
      const fn = detectorsMap?.[id] ?? (typeof exported.detectPatterns === 'function' ? exported.detectPatterns : null);
      if (!fn) return [];
      const clonedBars = bars.map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
      const raw = detectorsMap?.[id]
        ? runExported(fn, [clonedBars, SANDBOX_HELPERS])
        : runExported(fn, [id, clonedBars, SANDBOX_HELPERS]);
      return sanitizePatternHits(raw, addonId, id, bars.length);
    },

    computeScreenerMetric(key, input) {
      const fn = metricsMap?.[key] ?? (typeof exported.computeScreenerMetric === 'function' ? exported.computeScreenerMetric : null);
      if (!fn) return null;
      const clonedBars = input.bars.map(b => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
      const raw = metricsMap?.[key]
        ? runExported(fn, [{ code: input.code, bars: clonedBars }, SANDBOX_HELPERS])
        : runExported(fn, [key, { code: input.code, bars: clonedBars }, SANDBOX_HELPERS]);
      return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
    },
  };
}
