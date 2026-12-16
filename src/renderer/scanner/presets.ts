// Built-in Scanner presets, user-saved presets, and localStorage filter persistence. Pure: no DOM, no window.idx.
import { PATTERN_NAMES, type Bias, type PatternKind, type PatternStatus } from '../../engine/index';
import { MARKETS, type Market } from '../../shared/markets';
import {
  DEFAULT_MIN_AVG_VALUE, DEFAULT_SCANNER_FILTER, SCANNER_BIASES, SCANNER_CHANNEL_ZONES, SCANNER_KINDS, SCANNER_STATUSES, SCANNER_TREND_DIRS,
  SCANNER_TREND_STRUCTURES, type ChannelZone, type ScannerFilter, type TrendDir, type TrendStructure,
} from '../../shared/scanner-filter';
import type { ScannerSort } from './filter';

/** Filter fields saved in a preset (excludes market-specific liquidity floor `minAvgValue` so a preset works across IDX/US/CC). */
export type PresetFilter = Omit<ScannerFilter, 'minAvgValue'>;

/** What a preset changes outside the filter: the least IDX traded value (in rupiah), one hit a stock and the table's order. */
export type PresetView = { minAvgIdx: number; groupByStock: boolean; sort: ScannerSort };

/** The parts of the Scanner a `PresetView` changes. IDX has two traded-value boxes: one for 1D and 1W, one for 1h and 4h. */
export type ScannerView = { idxFloor: number; intradayFloor: number; groupByStock: boolean; sort: ScannerSort };

export type ScannerPreset = {
  id: string;
  name: string;
  description: string;
  filter: PresetFilter;
  /** Built-in presets only; a preset without one puts back what an earlier one changed. */
  view?: PresetView;
  builtin?: boolean;
};

/** Built-in one-click Scanner presets for common swing-trading setups, and one for scalping. */
export const BUILTIN_SCANNER_PRESETS: readonly ScannerPreset[] = [
  {
    id: 'trend-breakouts',
    name: 'Trend Breakouts',
    description: 'Bullish breakouts aligned with a 60D uptrend and above-average volume (≥ 1.5×)',
    builtin: true,
    filter: {
      kinds: [...SCANNER_KINDS],
      names: [],
      biases: ['bullish'],
      statuses: ['breakout'],
      minScore: 0.5,
      confluence: 'any',
      minVolRatio: 1.5,
      trendDirs: ['up'],
    },
  },
  {
    id: 'uptrend-pullbacks',
    name: 'Uptrend Pullbacks',
    description: 'Bullish reversal setups with confirmation inside an active 60D uptrend',
    builtin: true,
    filter: {
      kinds: [...SCANNER_KINDS],
      names: [],
      biases: ['bullish'],
      statuses: ['forming', 'confirmed', 'breakout'],
      minScore: 0,
      confluence: 'reversal',
      minVolRatio: 0,
      trendDirs: ['up'],
    },
  },
  {
    id: 'squeeze-converging',
    name: 'Squeeze',
    description: 'Active setups on stocks inside a converging swing-trendline squeeze',
    builtin: true,
    filter: {
      kinds: [...SCANNER_KINDS],
      names: [],
      biases: [...SCANNER_BIASES],
      statuses: ['forming', 'confirmed', 'breakout'],
      minScore: 0,
      confluence: 'any',
      minVolRatio: 0,
      trendStructure: 'Converging',
    },
  },
  {
    id: 'volume-spikes',
    name: 'Volume Spikes',
    description: 'Confirmed or breakout setups backed by a fresh ≥ 2.5× volume surge',
    builtin: true,
    filter: {
      kinds: [...SCANNER_KINDS],
      names: [],
      biases: [...SCANNER_BIASES],
      statuses: ['confirmed', 'breakout'],
      minScore: 0,
      confluence: 'any',
      minVolRatio: 2.5,
    },
  },
  {
    id: 'bearish-breakdowns',
    name: 'Bearish Breakdowns',
    description: 'Bearish confirmed or breakout setups inside a 60D downtrend',
    builtin: true,
    filter: {
      kinds: [...SCANNER_KINDS],
      names: [],
      biases: ['bearish'],
      statuses: ['confirmed', 'breakout'],
      minScore: 0.5,
      confluence: 'any',
      minVolRatio: 0,
      trendDirs: ['down'],
    },
  },
  {
    id: 'scalp',
    name: 'Scalp',
    description: 'Bullish confirmed or breakout setups of liquid stocks (IDX: ≥ Rp20 bn a day) in a 60D uptrend, newest first, 1 per stock. Use it on 1h or 4h',
    builtin: true,
    // No volume floor: the ratio sets today's volume so far against whole days, so early in the session it would hide every stock.
    filter: {
      kinds: [...SCANNER_KINDS],
      names: [],
      biases: ['bullish'],
      statuses: ['confirmed', 'breakout'],
      minScore: 0,
      confluence: 'any',
      minVolRatio: 0,
      trendDirs: ['up'],
    },
    view: { minAvgIdx: 2e10, groupByStock: true, sort: { key: 'endDate', dir: 'desc' } },
  },
];

/** Persisted Scanner UI preferences restored across sessions. */
export type PersistedScannerState = {
  filter: PresetFilter;
  floors: Record<Market, number>;
  watchlistOnly: boolean;
  groupByStock: boolean;
  previewOpen: boolean;
  filtersCollapsed: boolean;
};

const ALL_PATTERN_NAMES = new Set<string>(SCANNER_KINDS.flatMap(k => PATTERN_NAMES[k]));
const CONFLUENCE_SET = new Set<ScannerFilter['confluence']>(['any', 'with', 'reversal']);

function sameSet<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every(x => b.includes(x));
}

function normalizeTrendDirs(dirs: readonly TrendDir[] | undefined): TrendDir[] | undefined {
  if (dirs === undefined || sameSet(dirs, SCANNER_TREND_DIRS)) return undefined;
  return SCANNER_TREND_DIRS.filter(d => dirs.includes(d));
}

function normalizeStructure(s: TrendStructure | 'any' | undefined): TrendStructure | undefined {
  return s === undefined || s === 'any' ? undefined : s;
}

function normalizeZone(z: ChannelZone | 'any' | undefined): ChannelZone | undefined {
  return z === undefined || z === 'any' ? undefined : z;
}

/** Strips `minAvgValue` and normalizes optional trend fields so presets compare and serialize consistently. */
export function toPresetFilter(f: ScannerFilter | PresetFilter): PresetFilter {
  const dirs = normalizeTrendDirs(f.trendDirs);
  const structure = normalizeStructure(f.trendStructure);
  const zone = normalizeZone(f.channelZone);
  const minRR = f.minRR !== undefined && f.minRR > 0 ? Math.round(f.minRR * 100) / 100 : undefined;
  return {
    kinds: SCANNER_KINDS.filter(k => f.kinds.includes(k)),
    names: [...f.names].sort(),
    biases: SCANNER_BIASES.filter(b => f.biases.includes(b)),
    statuses: SCANNER_STATUSES.filter(s => f.statuses.includes(s)),
    minScore: Math.round(f.minScore * 100) / 100,
    confluence: f.confluence,
    minVolRatio: f.minVolRatio,
    ...(dirs !== undefined ? { trendDirs: dirs } : {}),
    ...(structure !== undefined ? { trendStructure: structure } : {}),
    ...(f.withTrend === true ? { withTrend: true } : {}),
    ...(zone !== undefined ? { channelZone: zone } : {}),
    ...(minRR !== undefined ? { minRR } : {}),
  };
}

/** Applies a preset onto the current Scanner filter while preserving the market's liquidity floor. */
export function applyPreset(current: ScannerFilter, preset: PresetFilter): ScannerFilter {
  const norm = toPresetFilter(preset);
  return { ...norm, minAvgValue: current.minAvgValue };
}

/**
 * The view after a preset is chosen, and what to put back later. `before` is the view an earlier preset replaced, or null. A preset
 * with a view starts from that one (a floor the user set higher stays); one without puts it back.
 */
export function applyPresetView(
  now: ScannerView, before: ScannerView | null, view: PresetView | undefined,
): { next: ScannerView; before: ScannerView | null } {
  const base = before ?? now;
  if (view === undefined) return { next: base, before: null };
  return {
    next: {
      idxFloor: Math.max(base.idxFloor, view.minAvgIdx), intradayFloor: Math.max(base.intradayFloor, view.minAvgIdx),
      groupByStock: view.groupByStock, sort: view.sort,
    },
    before: base,
  };
}

/** Whether the active Scanner filter matches `preset` (ignoring `minAvgValue`). */
export function matchesPreset(current: ScannerFilter, preset: PresetFilter): boolean {
  const a = toPresetFilter(current);
  const b = toPresetFilter(preset);
  return sameSet(a.kinds, b.kinds)
    && sameSet(a.names, b.names)
    && sameSet(a.biases, b.biases)
    && sameSet(a.statuses, b.statuses)
    && a.minScore === b.minScore
    && a.confluence === b.confluence
    && a.minVolRatio === b.minVolRatio
    && sameSet(a.trendDirs ?? SCANNER_TREND_DIRS, b.trendDirs ?? SCANNER_TREND_DIRS)
    && (a.trendStructure ?? 'any') === (b.trendStructure ?? 'any')
    && (a.withTrend === true) === (b.withTrend === true)
    && (a.channelZone ?? 'any') === (b.channelZone ?? 'any')
    && (a.minRR ?? 0) === (b.minRR ?? 0);
}

function parseList<T extends string>(raw: unknown, allowed: readonly T[], fallback: readonly T[]): T[] {
  if (!Array.isArray(raw)) return [...fallback];
  const valid = raw.filter((v): v is T => typeof v === 'string' && (allowed as readonly string[]).includes(v));
  return allowed.filter(v => valid.includes(v));
}

/** Validates an untrusted object into a safe `PresetFilter`, or null if malformed. */
export function parsePresetFilter(raw: unknown): PresetFilter | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const kinds = parseList<PatternKind>(r.kinds, SCANNER_KINDS, SCANNER_KINDS);
  const biases = parseList<Bias>(r.biases, SCANNER_BIASES, SCANNER_BIASES);
  const statuses = parseList<PatternStatus>(r.statuses, SCANNER_STATUSES, SCANNER_STATUSES);
  const allowedNames = new Set<string>(kinds.flatMap(k => PATTERN_NAMES[k]));
  const names = Array.isArray(r.names)
    ? [...new Set(r.names.filter((v): v is string => typeof v === 'string' && ALL_PATTERN_NAMES.has(v) && allowedNames.has(v)))]
    : [];
  const minScore = typeof r.minScore === 'number' && Number.isFinite(r.minScore) && r.minScore >= 0 && r.minScore <= 1 ? r.minScore : 0;
  const confluence = typeof r.confluence === 'string' && CONFLUENCE_SET.has(r.confluence as ScannerFilter['confluence'])
    ? (r.confluence as ScannerFilter['confluence']) : 'any';
  const minVolRatio = typeof r.minVolRatio === 'number' && Number.isFinite(r.minVolRatio) && r.minVolRatio >= 0 ? r.minVolRatio : 0;
  const rawDirs = Array.isArray(r.trendDirs)
    ? r.trendDirs.filter((v): v is TrendDir => typeof v === 'string' && (SCANNER_TREND_DIRS as readonly string[]).includes(v))
    : undefined;
  const trendDirs = normalizeTrendDirs(rawDirs);
  const trendStructure = typeof r.trendStructure === 'string' && (SCANNER_TREND_STRUCTURES as readonly string[]).includes(r.trendStructure)
    ? (r.trendStructure as TrendStructure) : undefined;
  const channelZone = typeof r.channelZone === 'string' && (SCANNER_CHANNEL_ZONES as readonly string[]).includes(r.channelZone)
    ? (r.channelZone as ChannelZone) : undefined;
  const minRR = typeof r.minRR === 'number' && Number.isFinite(r.minRR) && r.minRR > 0 ? r.minRR : undefined;
  return {
    kinds, names, biases, statuses, minScore, confluence, minVolRatio,
    ...(trendDirs !== undefined ? { trendDirs } : {}),
    ...(trendStructure !== undefined ? { trendStructure } : {}),
    ...(r.withTrend === true ? { withTrend: true } : {}),
    ...(channelZone !== undefined ? { channelZone } : {}),
    ...(minRR !== undefined ? { minRR } : {}),
  };
}

/** Parses user-saved Scanner presets from JSON storage; returns an empty list on invalid or missing input. */
export function parseSavedPresets(text: string | null): ScannerPreset[] {
  if (!text) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: ScannerPreset[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const { id, name, description, filter } = item as Record<string, unknown>;
    if (typeof id !== 'string' || id.trim() === '' || seen.has(id)) continue;
    if (typeof name !== 'string' || name.trim() === '') continue;
    const parsed = parsePresetFilter(filter);
    if (parsed === null) continue;
    seen.add(id);
    out.push({
      id: id.slice(0, 64),
      name: name.trim().slice(0, 40),
      description: typeof description === 'string' ? description.slice(0, 160) : '',
      filter: parsed,
    });
    if (out.length >= 20) break;
  }
  return out;
}

/** Parses persisted Scanner state (filters, per-market liquidity floors, toggles) from JSON storage. */
export function parsePersistedState(text: string | null): PersistedScannerState | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const filter = parsePresetFilter(r.filter) ?? toPresetFilter(DEFAULT_SCANNER_FILTER);
  const rawFloors = typeof r.floors === 'object' && r.floors !== null ? (r.floors as Record<string, unknown>) : {};
  const floors = { ...DEFAULT_MIN_AVG_VALUE } as Record<Market, number>;
  for (const m of MARKETS) {
    const v = rawFloors[m];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) floors[m] = v;
  }
  return {
    filter,
    floors,
    watchlistOnly: r.watchlistOnly === true,
    groupByStock: r.groupByStock === true,
    previewOpen: r.previewOpen === true,
    filtersCollapsed: r.filtersCollapsed === true,
  };
}
