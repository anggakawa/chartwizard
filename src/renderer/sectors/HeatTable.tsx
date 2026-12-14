// The sector returns table: IHSG pinned on top, one row per sector, each return cell coloured within its column.
import { memo, useMemo } from 'react';
import { RETURN_KEYS, type ReturnKey, type Returns, type RrgTf, type SectorRow } from '../../shared/sectors';
import { cellColor, cellValue, columnScale, sortSectors, type HeatMode, type HeatSort } from './heatmap';
import { QUADRANT_COLORS } from './rrg-geometry';

type Props = {
  rows: readonly SectorRow[];
  index: Returns;
  mode: HeatMode;
  tf: RrgTf;
  sort: HeatSort;
  selected: string | null;
  hovered: string | null;
  onSort(sort: HeatSort): void;
  onHover(sector: string | null): void;
  onSelect(sector: string): void;
};

const LABELS: Record<ReturnKey, string> = { d1: '1D', w1: '1W', m1: '1M', m3: '3M', m6: '6M', y1: '1Y' };

const fmt = (v: number | null): string => (v === null ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`);

export const HeatTable = memo(function HeatTable({ rows, index, mode, tf, sort, selected, hovered, onSort, onHover, onSelect }: Props) {
  const scales = useMemo(() => {
    const valid = rows.filter(r => !r.tooFew);
    return Object.fromEntries(RETURN_KEYS.map(k => [k, columnScale(valid, index, k, mode)])) as Record<ReturnKey, number>;
  }, [rows, index, mode]);
  const sorted = useMemo(() => sortSectors(rows, index, sort, mode), [rows, index, sort, mode]);

  const heading = (key: HeatSort['key'], label: string, num: boolean) => {
    const on = sort.key === key;
    const first = key === 'sector' ? 'asc' : 'desc';
    return (
      <th key={key} className={num ? 'num' : undefined} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className={on ? 'th-sort sorted' : 'th-sort'}
          onClick={() => onSort({ key, dir: on ? (sort.dir === 'asc' ? 'desc' : 'asc') : first })}>
          {label}<span className="sort-arrow" aria-hidden="true">{on && sort.dir === 'asc' ? '▲' : '▼'}</span>
        </button>
      </th>
    );
  };

  return (
    <table className="st-table st-heat" data-testid="sector-heatmap">
      <thead>
        <tr>
          {heading('sector', 'Sector', false)}
          {heading('members', 'Stocks', true)}
          {RETURN_KEYS.map(k => heading(k, LABELS[k], true))}
        </tr>
      </thead>
      <tbody>
        <tr className="st-index">
          <td title="IHSG's own return, the baseline of vs IHSG">IHSG</td>
          <td className="num">—</td>
          {RETURN_KEYS.map(k => <td key={k} className="num">{fmt(index[k])}</td>)}
        </tr>
        {sorted.map(r => {
          const q = r.quadrant[tf];
          const cls = [r.tooFew ? 'too-few' : '', selected === r.sector ? 'selected' : '', hovered === r.sector ? 'hovered' : ''].filter(Boolean).join(' ');
          return (
            <tr key={r.sector} className={cls} tabIndex={0} aria-selected={selected === r.sector}
              onClick={() => onSelect(r.sector)} onKeyDown={e => { if (e.key === 'Enter') onSelect(r.sector); }}
              onMouseEnter={() => onHover(r.sector)} onMouseLeave={() => onHover(null)}>
              <td>
                <span className="st-swatch" style={{ background: q ? QUADRANT_COLORS[q] : 'transparent' }} title={q ?? undefined} />
                {r.sector}
                {r.tooFew && <span className="st-badge">too few stocks</span>}
              </td>
              <td className="num">{r.members.length}</td>
              {RETURN_KEYS.map(k => {
                const v = cellValue(r.returns, index, k, mode);
                return <td key={k} className="num" style={{ background: r.tooFew ? undefined : cellColor(v, scales[k]) }}>{fmt(v)}</td>;
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
});
