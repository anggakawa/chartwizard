// The Relative Rotation Graph: each sector's tail and latest point against IHSG, drawn as SVG (Lightweight Charts has no
// scatter series). Hovering a sector emphasises it; clicking selects it.
import type { Quadrant, RrgTf, SectorRow } from '../../shared/sectors';
import { QUADRANT_COLORS, rrgDomain } from './rrg-geometry';

type Props = {
  rows: readonly SectorRow[];
  tf: RrgTf;
  selected: string | null;
  hovered: string | null;
  onHover(sector: string | null): void;
  onSelect(sector: string): void;
};

const W = 640, H = 440;
const PAD = { left: 44, right: 16, top: 14, bottom: 36 };
const TICKS = 5;

const CORNERS: { q: Quadrant; label: string; x: 'left' | 'right'; y: 'top' | 'bottom' }[] = [
  { q: 'improving', label: 'Improving', x: 'left', y: 'top' }, { q: 'leading', label: 'Leading', x: 'right', y: 'top' },
  { q: 'lagging', label: 'Lagging', x: 'left', y: 'bottom' }, { q: 'weakening', label: 'Weakening', x: 'right', y: 'bottom' },
];

export function Rrg({ rows, tf, selected, hovered, onHover, onSelect }: Props) {
  const shown = rows.filter(r => r.rrg[tf].length > 0);
  const { x: [x0, x1], y: [y0, y1] } = rrgDomain(shown, tf);
  const sx = (v: number) => PAD.left + ((v - x0) / (x1 - x0)) * (W - PAD.left - PAD.right);
  const sy = (v: number) => H - PAD.bottom - ((v - y0) / (y1 - y0)) * (H - PAD.top - PAD.bottom);
  const cx = sx(100), cy = sy(100);
  const left = PAD.left, right = W - PAD.right, top = PAD.top, bottom = H - PAD.bottom;
  const focus = hovered ?? selected;
  const ticks = (a: number, b: number) => Array.from({ length: TICKS }, (_, i) => a + ((b - a) * i) / (TICKS - 1));

  return (
    <svg className="rrg" data-testid="rrg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Rotation chart of the sectors against IHSG"
      onMouseLeave={() => onHover(null)}>
      {CORNERS.map(c => {
        const rx = c.x === 'left' ? left : cx, ry = c.y === 'top' ? top : cy;
        return (
          <g key={c.q}>
            <rect x={rx} y={ry} width={c.x === 'left' ? cx - left : right - cx} height={c.y === 'top' ? cy - top : bottom - cy}
              fill={QUADRANT_COLORS[c.q]} opacity={0.06} />
            <text className="rrg-corner" x={c.x === 'left' ? left + 8 : right - 8} y={c.y === 'top' ? top + 16 : bottom - 8}
              textAnchor={c.x === 'left' ? 'start' : 'end'} fill={QUADRANT_COLORS[c.q]}>{c.label}</text>
          </g>
        );
      })}
      {ticks(x0, x1).map(v => (
        <text key={`x${v}`} className="rrg-tick" x={sx(v)} y={bottom + 14} textAnchor="middle">{v.toFixed(1)}</text>
      ))}
      {ticks(y0, y1).map(v => (
        <text key={`y${v}`} className="rrg-tick" x={left - 6} y={sy(v) + 4} textAnchor="end">{v.toFixed(1)}</text>
      ))}
      <line className="rrg-axis" x1={cx} y1={top} x2={cx} y2={bottom} />
      <line className="rrg-axis" x1={left} y1={cy} x2={right} y2={cy} />
      <text className="rrg-title" x={(left + right) / 2} y={H - 4} textAnchor="middle">Relative strength</text>
      <text className="rrg-title" x={12} y={(top + bottom) / 2} textAnchor="middle" transform={`rotate(-90 12 ${(top + bottom) / 2})`}>Momentum</text>

      {shown.map(r => {
        const tail = r.rrg[tf];
        const last = tail[tail.length - 1];
        const color = QUADRANT_COLORS[r.quadrant[tf] ?? 'lagging'];
        const dim = focus !== null && focus !== r.sector;
        const strong = focus === r.sector;
        return (
          <g key={r.sector} className="rrg-sector" opacity={dim ? 0.25 : 1} onMouseEnter={() => onHover(r.sector)} onClick={() => onSelect(r.sector)}>
            <polyline points={tail.map(p => `${sx(p.ratio)},${sy(p.momentum)}`).join(' ')} fill="none" stroke={color}
              strokeWidth={strong ? 2.5 : 1.5} strokeLinejoin="round" strokeLinecap="round" opacity={0.75} />
            {tail.slice(0, -1).map(p => <circle key={p.date} cx={sx(p.ratio)} cy={sy(p.momentum)} r={2} fill={color} />)}
            <circle cx={sx(last.ratio)} cy={sy(last.momentum)} r={strong ? 7 : 5.5} fill={color} stroke="var(--bg)" strokeWidth={2}
              aria-label={r.sector} role="button" tabIndex={0}
              onKeyDown={e => { if (e.key === 'Enter') onSelect(r.sector); }}>
              <title>{`${r.sector}: Relative strength ${last.ratio.toFixed(1)} · Momentum ${last.momentum.toFixed(1)}`}</title>
            </circle>
            <text className={strong ? 'rrg-label strong' : 'rrg-label'} x={sx(last.ratio) + 9} y={sy(last.momentum) + 4}>{r.sector}</text>
          </g>
        );
      })}
    </svg>
  );
}
