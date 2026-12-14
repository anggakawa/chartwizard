// The card shown beside a detected pattern hovered on the chart: what it is, when, how it scores, where its levels sit against
// the last close, and how such signals did before. One place for what the dots, callouts and drawings leave unsaid.
import type { Bar, Bias, PatternHit, PatternStatus } from '../../engine/index';
import { barLabel } from '../../shared/bar-time';
import { fmtPrice, humanName } from '../format';
import type { RecordOf } from './overlays';

export type HitCardRow = { label: string; value: string; note?: string; tone?: 'up' | 'down' };
export type HitCard = { title: string; bias: Bias; status: PatternStatus; statusText: string; when: string; rows: HitCardRow[] };

/** A level against the last close, as a signed percentage with a true minus sign. */
function fromClose(level: number, close: number): Pick<HitCardRow, 'note' | 'tone'> {
  if (!(close > 0)) return {};
  const pct = ((level - close) / close) * 100;
  const text = `${Math.abs(pct).toFixed(1)}%`;
  return pct > 0 ? { note: `+${text}`, tone: 'up' } : pct < 0 ? { note: `−${text}`, tone: 'down' } : { note: text };
}

export function hitCard(h: PatternHit, bars: readonly Bar[], record: ReturnType<RecordOf>): HitCard {
  const close = bars.at(-1)?.c ?? NaN;
  const [start, end] = [barLabel(bars[h.startIdx].t), barLabel(bars[h.endIdx].t)];
  const rows: HitCardRow[] = [];
  const level = h.kind === 'level' ? h.lines?.[0]?.to.price : undefined;
  if (level !== undefined) rows.push({ label: 'Level', value: fmtPrice(level), ...fromClose(level, close) });
  if (h.target !== undefined) rows.push({ label: 'Target', value: fmtPrice(h.target), ...fromClose(h.target, close) });
  if (h.invalidation !== undefined) rows.push({ label: 'Invalidation', value: fmtPrice(h.invalidation), ...fromClose(h.invalidation, close) });
  if (h.confluence?.length) rows.push({ label: 'Confluence', value: h.confluence.map(c => humanName(c.name)).join(', ') });
  if (record !== null) rows.push({ label: 'Past signals', value: record.text });
  return {
    title: humanName(h.name), bias: h.bias, status: h.status, statusText: humanName(h.status),
    when: `${start === end ? start : `${start} → ${end}`} · score ${h.score.toFixed(2)}`, rows,
  };
}
