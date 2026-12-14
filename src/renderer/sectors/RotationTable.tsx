// Each sector's rotation in words: quadrant, distance from IHSG, momentum, latest move and phase, filterable by phase.
import { memo, useMemo } from 'react';
import type { Quadrant } from '../../shared/sectors';
import { SearchIcon } from '../icons';
import {
  filterRotation, isPositivePhase, PHASES, sortRotation, type Phase, type RotationKey, type RotationRow, type RotationSort,
} from './rotation-view';

type Props = {
  rows: readonly RotationRow[];
  sort: RotationSort;
  query: string;
  phase: Phase | null;
  selected: string | null;
  hovered: string | null;
  onSort(sort: RotationSort): void;
  onQuery(query: string): void;
  onPhase(phase: Phase | null): void;
  onHover(sector: string | null): void;
  onSelect(sector: string): void;
};

const QUADRANT_LABELS: Record<Quadrant, string> = { leading: 'Leading', weakening: 'Weakening', lagging: 'Lagging', improving: 'Improving' };

const COLUMNS: { key: RotationKey; label: string; num: boolean; title?: string }[] = [
  { key: 'sector', label: 'Sector', num: false },
  { key: 'quadrant', label: 'Quadrant', num: false },
  { key: 'vsMarket', label: 'vs Market', num: true, title: 'Relative strength − 100: how far ahead of or behind IHSG' },
  { key: 'momentum', label: 'Momentum', num: true, title: 'Momentum: whether that lead or lag is growing' },
  { key: 'move', label: 'Move', num: true, title: 'The latest step on the graph; Fast when longer than the tail’s average step' },
  { key: 'phase', label: 'Phase', num: false },
];

export const RotationTable = memo(function RotationTable({ rows, sort, query, phase, selected, hovered, onSort, onQuery, onPhase, onHover, onSelect }: Props) {
  const present = useMemo(() => PHASES.filter(p => rows.some(r => r.phase === p)), [rows]);
  const shown = useMemo(() => sortRotation(filterRotation(rows, query, phase), sort), [rows, query, phase, sort]);

  return (
    <div className="st-rotation">
      <div className="st-filters">
        <label className="st-search">
          <SearchIcon size={14} />
          <input type="search" value={query} placeholder="Search sector" aria-label="Search sector" onChange={e => onQuery(e.target.value)} />
        </label>
        {present.map(p => (
          <button key={p} type="button" className="st-chip" aria-pressed={phase === p} onClick={() => onPhase(phase === p ? null : p)}>{p}</button>
        ))}
      </div>
      <table className="st-table st-rot" data-testid="sector-rotation">
        <thead>
          <tr>
            {COLUMNS.map(c => {
              const on = sort.key === c.key;
              return (
                <th key={c.key} className={c.num ? 'num' : undefined} title={c.title} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                  <button type="button" className={on ? 'th-sort sorted' : 'th-sort'}
                    onClick={() => onSort({ key: c.key, dir: on ? (sort.dir === 'asc' ? 'desc' : 'asc') : c.key === 'sector' ? 'asc' : 'desc' })}>
                    {c.label}<span className="sort-arrow" aria-hidden="true">{on && sort.dir === 'asc' ? '▲' : '▼'}</span>
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map(r => {
            const cls = [selected === r.sector ? 'selected' : '', hovered === r.sector ? 'hovered' : ''].filter(Boolean).join(' ');
            const ahead = r.vsMarket >= 0;
            const gaining = r.momentum >= 100;
            return (
              <tr key={r.sector} className={cls} tabIndex={0} aria-selected={selected === r.sector}
                onClick={() => onSelect(r.sector)} onKeyDown={e => { if (e.key === 'Enter') onSelect(r.sector); }}
                onMouseEnter={() => onHover(r.sector)} onMouseLeave={() => onHover(null)}>
                <td>{r.sector}</td>
                <td><span className={`st-pill q-${r.quadrant}`}>{QUADRANT_LABELS[r.quadrant]}</span></td>
                <td className={`num ${ahead ? 'up' : 'down'}`}><span className="st-dotted" title={`Relative strength ${r.ratio.toFixed(2)}`}>
                  {ahead ? 'Ahead' : 'Behind'} {Math.abs(r.vsMarket).toFixed(1)}</span></td>
                <td className={`num ${gaining ? 'up' : 'down'}`}><span className="st-dotted" title={`Momentum ${r.momentum.toFixed(2)}`}>{r.momentumLabel}</span></td>
                <td className={`num ${r.heading === '↗' || r.heading === '↖' ? 'up' : 'down'}`}>
                  {r.heading === null ? '—' : <span className="st-dotted" title={`Step of ${r.step!.toFixed(2)} on the graph`}>{r.heading} {r.speed}</span>}
                </td>
                <td><span className={isPositivePhase(r.phase) ? 'st-pill phase-up' : 'st-pill phase-down'}>{r.phase}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {shown.length === 0 && <p className="st-pick">{rows.length === 0 ? 'No sector has enough history for this timeframe.' : 'No sector matches.'}</p>}
    </div>
  );
});
