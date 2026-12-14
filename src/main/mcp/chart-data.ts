// Shapes a chart payload for the MCP tools: the window of bars and hits, the indicator requests, the text answer of
// get_chart_data and the caption of get_chart_image. Pure: no `electron` import, so it runs under vitest.
import { defaultParams, indicatorDef, instanceLabel } from '../../renderer/chart/indicators';
import type { IndicatorDef, IndicatorOutput, ParamValues } from '../../renderer/chart/indicators';
import { hitKey } from '../../renderer/chart/overlays';
import { ymdToIso } from '../../renderer/format';
import type { ChartPayload } from '../../shared/ipc';
import type { Bar, PatternHit } from '../../shared/types';
import { McpError } from './errors';

/** An indicator an agent asked for: its catalogue id and the settings it overrides. */
export type IndicatorRequest = { id: string; params?: Record<string, number | string> };
/** An indicator checked against the catalogue, with every setting filled in. */
export type ResolvedIndicator = { def: IndicatorDef; params: ParamValues };

/**
 * Checks each request against the catalogue and fills the settings it leaves out from the defaults. Throws
 * `McpError('invalid_input', …)` for an unknown id, an unknown setting, a number outside its range or a choice that is not an option.
 */
export function resolveIndicators(reqs: IndicatorRequest[]): ResolvedIndicator[] {
  return reqs.map(req => {
    const def = indicatorDef(req.id);
    if (!def) throw new McpError('invalid_input', `Unknown indicator "${req.id}". Call list_indicators for the available ids.`);
    const params = defaultParams(def);
    for (const [key, value] of Object.entries(req.params ?? {})) {
      const spec = def.params.find(p => p.key === key);
      if (!spec) {
        const known = def.params.map(p => p.key).join(', ');
        throw new McpError('invalid_input', `Indicator "${def.id}" has no param "${key}"${known ? ` (params: ${known})` : ' (it takes no params)'}.`);
      }
      if (spec.kind === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < spec.min || value > spec.max) {
          throw new McpError('invalid_input', `Indicator "${def.id}": param "${key}" must be a number from ${spec.min} to ${spec.max} (got ${JSON.stringify(value)}).`);
        }
      } else if (typeof value !== 'string' || !spec.options.includes(value)) {
        throw new McpError('invalid_input', `Indicator "${def.id}": param "${key}" must be one of ${spec.options.join(', ')} (got ${JSON.stringify(value)}).`);
      }
      params[key] = value;
    }
    return { def, params };
  });
}

/**
 * The last bars of a chart and the hits that touch them. `from` is the index of `bars[0]` in `payload.bars`; each hit is
 * re-indexed to `bars` (its indexes can be negative when it starts before the window) and keyed by `hitKey` of the original.
 */
export type ChartWindow = { payload: ChartPayload; from: number; bars: Bar[]; hits: { key: string; hit: PatternHit }[] };

/** The last `count` bars of `payload` (all of them when it has fewer) and the hits whose bars overlap them. */
export function sliceChart(payload: ChartPayload, count: number): ChartWindow {
  const from = Math.max(0, payload.bars.length - count);
  const hits = payload.hits.filter(h => h.endIdx >= from && h.startIdx < payload.bars.length).map(h => ({
    key: hitKey(h),
    hit: {
      ...h, startIdx: h.startIdx - from, endIdx: h.endIdx - from,
      points: h.points.map(p => ({ ...p, idx: p.idx - from })),
      ...(h.lines && { lines: h.lines.map(l => ({ ...l, from: { ...l.from, idx: l.from.idx - from }, to: { ...l.to, idx: l.to.idx - from } })) }),
    },
  }));
  return { payload, from, bars: payload.bars.slice(from), hits };
}

/**
 * Each indicator computed on the whole history and then cut to the window, so a 200-bar average is right on the first bar
 * shown: every line's `values` (and `colors`) start at the window, `levels` stay as they are, and the `path` swings are
 * re-indexed to the window with those before it dropped.
 */
export function windowIndicators(w: ChartWindow, inds: ResolvedIndicator[]): { ind: ResolvedIndicator; output: IndicatorOutput }[] {
  return inds.map(ind => {
    const full = ind.def.compute(w.payload.bars, ind.params, { flow: w.payload.flow });
    const output: IndicatorOutput = {
      ...full,
      lines: full.lines.map(l => ({ ...l, values: l.values.slice(w.from), ...(l.colors && { colors: l.colors.slice(w.from) }) })),
    };
    if (full.path) output.path = full.path.filter(s => s.idx >= w.from).map(s => ({ ...s, idx: s.idx - w.from }));
    return { ind, output };
  });
}

const round4 = (x: number): number | null => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);

/** The ISO date of the bar at `idx` of the window (the whole history reaches before it); null for an index outside the history. */
function dateAt(w: ChartWindow, idx: number): string | null {
  const bar = w.payload.bars[idx + w.from];
  return bar ? ymdToIso(bar.t) : null;
}

/**
 * The get_chart_data answer as text: a JSON header line, then the labelled sections `bars` (CSV), `indicators` (JSON),
 * `patterns` (JSON) and, when a detector failed, `detectorErrors` (JSON). Prices are plain numbers, indicator values are
 * rounded to four decimals, and a value that does not exist yet is an empty CSV cell or `null`.
 */
export function chartDataText(w: ChartWindow, inds: ResolvedIndicator[]): string {
  const { payload } = w;
  const first = w.bars[0], last = w.bars.at(-1);
  const header = {
    code: payload.code, name: payload.name, tf: payload.tf, adjusted: payload.adjusted,
    from: first ? ymdToIso(first.t) : null, to: last ? ymdToIso(last.t) : null, live: payload.live,
  };
  const csv = ['date,open,high,low,close,volume', ...w.bars.map(b => [ymdToIso(b.t), b.o, b.h, b.l, b.c, b.v].join(','))];
  const indicators = windowIndicators(w, inds).map(({ ind, output }) => ({
    id: ind.def.id, params: ind.params,
    lines: output.lines.map(l => ({ label: l.label, values: l.values.map(round4) })),
    ...(output.levels && { levels: output.levels }),
    ...(output.note && { note: output.note }),
    ...(output.path && { path: output.path.map(s => ({ date: dateAt(w, s.idx), price: round4(s.price) })) }),
  }));
  const point = (p: { idx: number; price: number }) => ({ date: dateAt(w, p.idx), price: p.price });
  const patterns = w.hits.map(({ key, hit: h }) => ({
    key, name: h.name, kind: h.kind, bias: h.bias, status: h.status, score: h.score,
    start: dateAt(w, h.startIdx), end: dateAt(w, h.endIdx),
    points: h.points.map(p => ({ role: p.role, ...point(p) })),
    lines: h.lines?.map(l => ({ role: l.role, from: point(l.from), to: point(l.to) })),
    target: h.target, invalidation: h.invalidation, confluence: h.confluence,
  }));
  const parts = [JSON.stringify(header), 'bars', ...csv, 'indicators', JSON.stringify(indicators), 'patterns', JSON.stringify(patterns)];
  if (payload.detectorErrors.length > 0) parts.push('detectorErrors', JSON.stringify(payload.detectorErrors));
  return parts.join('\n');
}

/**
 * The caption sent with a chart image: ticker, range, last close, the indicators and the patterns drawn (by key), so the
 * agent can ask get_chart_data for exact numbers. `drawn` lists the keys of the patterns actually drawn.
 */
export function imageCaption(w: ChartWindow, inds: ResolvedIndicator[], drawn: string[]): string {
  const { payload } = w;
  const first = w.bars[0], last = w.bars.at(-1);
  const range = first && last ? `${ymdToIso(first.t)} to ${ymdToIso(last.t)}, ${w.bars.length} bars` : 'no bars';
  const close = last ? ` Last close ${last.c} on ${ymdToIso(last.t)}.` : '';
  const labels = inds.map(i => instanceLabel(i.def, i.params));
  const patterns = drawn.map(key => {
    const hit = w.hits.find(h => h.key === key)?.hit;
    return hit ? `${key} (${hit.name}, ${hit.status})` : key;
  });
  return `${payload.code} (${payload.name}), ${payload.tf}, ${range}.${close} Indicators: ${labels.length ? labels.join(', ') : 'none'}. `
    + `Patterns drawn: ${patterns.length ? patterns.join('; ') : 'none'}. Use get_chart_data for exact numbers.`;
}
