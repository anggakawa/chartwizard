// The selected sector's stocks with their returns against IHSG and the sector; a row opens its chart.
import { memo, useMemo } from 'react';
import { fmtMetric } from '../screener/metrics-meta';
import { sortDrill, type DrillKey, type DrillRow } from './drilldown';

type Props = {
  rows: readonly DrillRow[];
  sort: { key: DrillKey; dir: 'asc' | 'desc' };
  onSort(sort: { key: DrillKey; dir: 'asc' | 'desc' }): void;
  onOpen(code: string): void;
};

type Column = { key: DrillKey; label: string; title?: string; cell(r: DrillRow): string; tone?: boolean };

const COLUMNS: Column[] = [
  { key: 'price', label: 'Price', cell: r => fmtMetric('price', r.price) },
  { key: 'change1w', label: '1W', cell: r => fmtMetric('change1w', r.change1w), tone: true },
  { key: 'change1m', label: '1M', cell: r => fmtMetric('change1m', r.change1m), tone: true },
  { key: 'rs1m', label: 'RS vs IHSG 1M', title: '1-month return minus the IHSG’s, in percentage points', cell: r => fmtMetric('rs1m', r.rs1m), tone: true },
  { key: 'rsSector1m', label: 'RS vs sector 1M', title: '1-month return minus the sector index’s, in percentage points', cell: r => fmtMetric('rs1m', r.rsSector1m), tone: true },
  { key: 'vsMa50', label: 'vs MA50', cell: r => fmtMetric('vsMa50', r.vsMa50), tone: true },
  { key: 'avgValue20', label: 'Avg value 20D', cell: r => fmtMetric('avgValue20', r.avgValue20) },
  { key: 'weight', label: 'Weight', title: 'Share of the sector index', cell: r => `${(r.weight * 100).toFixed(1)}%` },
];

export const DrillTable = memo(function DrillTable({ rows, sort, onSort, onOpen }: Props) {
  const sorted = useMemo(() => sortDrill(rows, sort.key, sort.dir), [rows, sort.key, sort.dir]);
  const heading = (key: DrillKey, label: string, num: boolean, title?: string) => {
    const on = sort.key === key;
    return (
      <th key={key} className={num ? 'num' : undefined} title={title} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
        <button type="button" className={on ? 'th-sort sorted' : 'th-sort'}
          onClick={() => onSort({ key, dir: on ? (sort.dir === 'asc' ? 'desc' : 'asc') : key === 'code' ? 'asc' : 'desc' })}>
          {label}<span className="sort-arrow" aria-hidden="true">{on && sort.dir === 'asc' ? '▲' : '▼'}</span>
        </button>
      </th>
    );
  };

  return (
    <table className="st-table" data-testid="sector-drilldown">
      <thead>
        <tr>
          {heading('code', 'Symbol', false)}
          {COLUMNS.map(c => heading(c.key, c.label, true, c.title))}
          <th className="st-fill" />
        </tr>
      </thead>
      <tbody>
        {sorted.map(r => (
          <tr key={r.code} tabIndex={0} onClick={() => onOpen(r.code)} onKeyDown={e => { if (e.key === 'Enter') onOpen(r.code); }}>
            <td><span className="st-code">{r.code}</span><span className="st-name">{r.name}</span></td>
            {COLUMNS.map(c => {
              const v = r[c.key];
              const tone = c.tone && typeof v === 'number' && v !== 0 ? (v > 0 ? ' up' : ' down') : '';
              return <td key={c.key} className={`num${tone}`}>{c.cell(r)}</td>;
            })}
            <td className="st-fill" />
          </tr>
        ))}
      </tbody>
    </table>
  );
});
