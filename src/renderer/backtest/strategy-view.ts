// What the Backtest tab shows under Exit rules, as text and order: the exit boxes read into rules, the strategy table's columns
// and sort, the left-out line, the empty text, the formats and the footer. Pure: no DOM, no window.idx.
import {
  MAX_COST, MAX_HOLD, PCT_MAX, PCT_MIN, type ExitReason, type ExitRules, type LeftOut, type StrategyResult, type StrategyStat, type TradeOutcome,
} from '../../shared/strategy';
import { findIdxFeePreset, IDX_FEE_PRESETS, type IdxFeePresetId } from '../../shared/idx-rules';

/** The exit row as typed: the two choices, the text of every box (percent: `5` is 5%), and the IDX realism controls. */
export type ExitDraft = {
  stop: 'none' | 'percent' | 'invalidation'; stopPct: string;
  target: 'none' | 'percent' | 'pattern'; targetPct: string;
  trail: string; hold: string; cost: string;
  preset: IdxFeePresetId | 'custom';
  buyCost: string; sellCost: string;
  longOnly: boolean; respectLimits: boolean;
};

/** The row the tab opens with: IDX-realistic 0.15% buy / 0.25% sell, long-only and ARA/ARB + zero-volume guards on. */
export const DEFAULT_EXIT_DRAFT: ExitDraft = {
  stop: 'none', stopPct: '5', target: 'none', targetPct: '10', trail: '', hold: '20', cost: '0.4',
  preset: 'idx-default', buyCost: '0.15', sellCost: '0.25', longOnly: true, respectLimits: true,
};

export type ExitBox = 'stopPct' | 'targetPct' | 'trail' | 'hold' | 'buyCost' | 'sellCost' | 'cost';

/** What an invalid box says under it. */
export const EXIT_HINT: Record<ExitBox, string> = {
  stopPct: 'Enter a percent from 0.1 to 50', targetPct: 'Enter a percent from 0.1 to 50', trail: 'Enter a percent from 0.1 to 50',
  hold: 'Enter a whole number from 1 to 250', buyCost: 'Enter a percent from 0 to 5', sellCost: 'Enter a percent from 0 to 5',
  cost: 'Enter a percent from 0 to 5',
};

/** The 1-click raw parity preset label: 0% / 0%, shorts and limit guards on the legacy settings. */
export const PARITY_PRESET_LABEL = 'Parity / Raw (0%)';

/** The preset dropdown's options: the IDX broker presets (zero doubles as Parity / Raw) plus Custom. */
export const EXIT_PRESET_OPTIONS: readonly { id: ExitDraft['preset']; label: string }[] = [
  ...IDX_FEE_PRESETS.map(p => ({ id: p.id as ExitDraft['preset'], label: p.id === 'zero' ? PARITY_PRESET_LABEL : p.label })),
  { id: 'custom', label: 'Custom' },
];

const bpsText = (bps: number): string => String(bps / 100);

/** Applies a broker fee preset to the draft; the zero preset is the raw parity preset (0/0, no long-only, no limit guards). */
export function applyFeePreset(d: ExitDraft, preset: ExitDraft['preset']): ExitDraft {
  if (preset === 'custom') return { ...d, preset: 'custom' };
  const p = findIdxFeePreset(preset);
  if (!p) return d;
  if (preset === 'zero') {
    return { ...d, preset: 'zero', buyCost: '0', sellCost: '0', cost: '0', longOnly: false, respectLimits: false };
  }
  const restoreGuards = d.preset === 'zero' ? { longOnly: true, respectLimits: true } : {};
  return { ...d, ...restoreGuards, preset, buyCost: bpsText(p.buyBps), sellCost: bpsText(p.sellBps), cost: bpsText(p.buyBps + p.sellBps) };
}
export const applyExitPreset = applyFeePreset;

/** Types one buy/sell fee box and switches the preset to Custom, keeping the other side. */
export function setFeeSide(d: ExitDraft, side: 'buyCost' | 'sellCost', value: string): ExitDraft {
  const next: ExitDraft = { ...d, preset: 'custom' };
  next[side] = value;
  const b = Number(next.buyCost.trim() || '0'), s = Number(next.sellCost.trim() || '0');
  if (Number.isFinite(b) && Number.isFinite(s) && b >= 0 && s >= 0) {
    next.cost = String(Math.round((b + s) * 1e4) / 1e4);
  }
  return next;
}

/** Toggles one IDX guard; leaving the Parity preset switches preset to Custom so the dropdown stays honest. */
export function toggleExitGuard(d: ExitDraft, guard: 'longOnly' | 'respectLimits'): ExitDraft {
  return { ...d, [guard]: !d[guard], preset: d.preset === 'zero' ? 'custom' : d.preset };
}

/** A plain decimal number, as typed: digits with at most one point (`5`, `5.`, `.5`). No sign, exponent or other notation. */
const DECIMAL = /^(\d+\.?\d*|\.\d+)$/;

/** The box's percent as a fraction rounded to 6 decimals, or null when it is not a plain number from `min` to `max`. */
function percentBox(text: string, min: number, max: number): number | null {
  const t = text.trim();
  if (!DECIMAL.test(t)) return null;
  const v = Math.round(Number(t) * 1e4) / 1e6;
  return v >= min && v <= max ? v : null;
}

/**
 * The rules the boxes ask for, or null with the boxes at fault (in the row's order). A box is read only when its rule uses it: a
 * percent box only beside a choice of Percent. An empty trailing box is no trailing stop and an empty cost is zero; an empty hold,
 * or an empty percent box in use, is invalid.
 */
export function parseExitDraft(d: ExitDraft): { rules: ExitRules | null; invalid: ExitBox[] } {
  const invalid: ExitBox[] = [];
  const read = (box: ExitBox, v: number | null): number => {
    if (v === null) invalid.push(box);
    return v ?? 0;
  };
  const stop = d.stop === 'none' ? null : d.stop === 'invalidation' ? { type: 'invalidation' as const }
    : { type: 'percent' as const, pct: read('stopPct', percentBox(d.stopPct, PCT_MIN, PCT_MAX)) };
  const target = d.target === 'none' ? null : d.target === 'pattern' ? { type: 'pattern' as const }
    : { type: 'percent' as const, pct: read('targetPct', percentBox(d.targetPct, PCT_MIN, PCT_MAX)) };
  const trailPct = d.trail.trim() === '' ? null : read('trail', percentBox(d.trail, PCT_MIN, PCT_MAX));
  const hold = d.hold.trim();
  const maxHold = read('hold', /^\d+$/.test(hold) && Number(hold) >= 1 && Number(hold) <= MAX_HOLD ? Number(hold) : null);
  const hasSides = d.buyCost !== undefined || d.sellCost !== undefined;
  let costPct: number;
  let buyCostPct = 0, sellCostPct = 0;
  if (hasSides) {
    const readSide = (text: string | undefined, box: ExitBox): number =>
      (text === undefined || text.trim() === '' ? 0 : read(box, percentBox(text, 0, MAX_COST)));
    buyCostPct = readSide(d.buyCost, 'buyCost');
    sellCostPct = readSide(d.sellCost, 'sellCost');
    // The legacy round-trip cost stays consistent with the two sides (clamped to the legacy validator's ceiling).
    costPct = Math.round(Math.min(MAX_COST, buyCostPct + sellCostPct) * 1e6) / 1e6;
  } else {
    const cost = d.cost ?? '';
    costPct = cost.trim() === '' ? 0 : read('cost', percentBox(cost, 0, MAX_COST));
  }
  if (invalid.length) return { rules: null, invalid };
  const rules: ExitRules = hasSides
    ? {
      stop, target, trailPct, maxHold, costPct, buyCostPct, sellCostPct,
      ...(d.longOnly !== undefined ? { longOnly: d.longOnly } : {}),
      ...(d.respectLimits !== undefined ? { respectLimits: d.respectLimits } : {}),
    }
    : { stop, target, trailPct, maxHold, costPct };
  return { rules, invalid };
}

/** The strategy table's sortable columns: a group's fields, its numbers, and one per exit reason (its share of the trades). */
export type StrategySortKey = 'name' | 'status' | 'bias' | 'trades' | 'winRate' | 'avgWin' | 'avgLoss' | 'profitFactor' | 'mean' | 'median' | 'excess' | 'avgBars' | ExitReason;
export type StrategySort = { key: StrategySortKey; dir: 'asc' | 'desc' };

/** The order the table opens in: most trades first. */
export const DEFAULT_STRATEGY_SORT: StrategySort = { key: 'trades', dir: 'desc' };

/** The table's columns in order. A `numeric` column is right-aligned and sorts biggest first on its first click; a text one A to Z. */
export const STRATEGY_COLUMNS: { label: string; key: StrategySortKey; numeric?: boolean; title?: string }[] = [
  { label: 'Pattern', key: 'name' }, { label: 'Status', key: 'status' }, { label: 'Bias', key: 'bias' },
  { label: 'Trades', key: 'trades', numeric: true }, { label: 'Win', key: 'winRate', numeric: true },
  { label: 'Avg win', key: 'avgWin', numeric: true }, { label: 'Avg loss', key: 'avgLoss', numeric: true },
  { label: 'Profit factor', key: 'profitFactor', numeric: true, title: 'Sum of the winning returns over the sum of the losing ones' },
  { label: 'Expectancy', key: 'mean', numeric: true, title: 'Average return per trade' },
  { label: 'Median', key: 'median', numeric: true }, { label: 'vs IHSG', key: 'excess', numeric: true },
  { label: 'Bars', key: 'avgBars', numeric: true, title: 'Average bars held' },
  { label: 'Stop', key: 'stop', numeric: true, title: 'Share of trades that ended by the stop' },
  { label: 'Target', key: 'target', numeric: true, title: 'Share of trades that ended by the target' },
  { label: 'Trail', key: 'trail', numeric: true, title: 'Share of trades that ended by the trailing stop' },
  { label: 'Time', key: 'time', numeric: true, title: 'Share of trades that ended by the maximum hold' },
];

const isReason = (key: StrategySortKey): key is ExitReason => key === 'stop' || key === 'target' || key === 'trail' || key === 'time';

/** What a row holds under a sort key: an exit reason reads its share. */
const cell = (r: StrategyStat, key: StrategySortKey): string | number | null => (isReason(key) ? r.exits[key] : r[key]);

/** `rows` sorted by `sort`, in a new array. Text compares the raw strings; a null sorts last in either direction; ties keep their order. */
export function sortStrategy(rows: readonly StrategyStat[], sort: StrategySort): StrategyStat[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = cell(a, sort.key), y = cell(b, sort.key);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return x < y ? -sign : x > y ? sign : 0;
  });
}

const count = (n: number): string => n.toLocaleString('en-US');

/** The line under the table: the signals a run left out and why, in a fixed order, zero parts omitted; null when none was. */
export function leftOutLine(l: LeftOut): string | null {
  const parts = [
    [l.skipped, 'skipped (opened past a level)'], [l.noLevel, 'without the level'], [l.open, 'still open'],
    [l.pending, 'awaiting entry'], [l.dropped, 'dropped (bad bars)'],
    [l.shortSkipped ?? 0, 'short skipped'], [l.locked ?? 0, 'locked (ARA/ARB or 0-vol)'],
  ] as const;
  const line = parts.filter(([n]) => n > 0).map(([n, text]) => `${count(n)} ${text}`).join(' · ');
  return line === '' ? null : line;
}

/** What stands in for the table: `Loading…` before the first answer, the empty text for a run without a trade, else nothing (an error shows itself). */
export function strategyEmpty(result: StrategyResult | null, error: string | null): string | null {
  if (error !== null) return null;
  if (result === null) return 'Loading…';
  return result.rows.length === 0 ? 'No trades match the filters and exit rules.' : null;
}

/** A profit factor with two decimals: `1.5` → `1.50`; null is `—`. */
export function fmtFactor(x: number | null): string {
  return x === null || !Number.isFinite(x) ? '—' : x.toFixed(2);
}

/** Bars held with one decimal: `8.25` → `8.3`; null is `—`. */
export function fmtBars(x: number | null): string {
  return x === null || !Number.isFinite(x) ? '—' : x.toFixed(1);
}

/** How each outcome of a listed trade reads. */
export const TRADE_OUTCOME_LABEL: Record<TradeOutcome, string> = {
  stop: 'Stop', target: 'Target', trail: 'Trail', time: 'Time', open: 'Open', pending: 'Pending', skipped: 'Skipped', locked: 'Locked',
};

const pctText = (x: number): string => `${Number((x * 100).toFixed(4))}%`;

/**
 * What the numbers leave out (strategy spec 3.4), under the table. Reflects the active IDX toggles and warns prominently when
 * fees/costs are 0% or when bearish signals are traded as shorts (longOnly off / omitted).
 */
export function strategyFooter(rules: ExitRules): string {
  const parts: string[] = [
    'Entry at the next day\'s open. Stops and targets fill at their level, or at the open after a gap; when a bar touches both, the stop is counted.',
  ];
  const hasSideFees = rules.buyCostPct !== undefined || rules.sellCostPct !== undefined;
  if (hasSideFees) {
    const buy = rules.buyCostPct ?? 0, sell = rules.sellCostPct ?? 0;
    if (buy === 0 && sell === 0) {
      const parityTag = !rules.longOnly && !rules.respectLimits ? ` (${PARITY_PRESET_LABEL})` : '';
      parts.push(`Warning: 0% fees${parityTag} — no broker commission or PPh Final tax is deducted.`);
    } else {
      parts.push(`Asymmetric IDX fees: ${pctText(buy)} buy / ${pctText(sell)} sell, applied multiplicatively per side.`);
    }
  } else if (rules.costPct === 0) {
    parts.push('Warning: 0% costs — no broker commission or tax is deducted from trades.');
  } else {
    parts.push(`Round-trip cost: ${pctText(rules.costPct)} of the entry value, taken off every trade once.`);
  }
  if (rules.longOnly === true) parts.push('IDX long-only is on: bearish signals are skipped.');
  else parts.push('Warning: IDX shorting is enabled (long-only off) — bearish signals are traded as shorts, which IDX does not offer.');
  if (rules.respectLimits === true) {
    parts.push('ARA/ARB limit-locks and zero-volume bars block entries and defer exits to the first tradeable open; no lookahead is used.');
  } else {
    parts.push('Price-limit guards are off: entries and exits fill on ARA/ARB limit-locked or zero-volume bars.');
  }
  parts.push('No slippage or lot sizes. Every signal is its own trade, so the numbers are not a portfolio\'s return. '
    + 'Delisted stocks are not included. Past results do not predict future ones.');
  return parts.join(' ');
}

/** The footer for the IDX default rules (kept as a named constant for callers that show the default copy). */
export const STRATEGY_FOOTER: string = strategyFooter({
  stop: null, target: null, trailPct: null, maxHold: 20, costPct: 0.004,
  buyCostPct: 0.0015, sellCostPct: 0.0025, longOnly: true, respectLimits: true,
});
