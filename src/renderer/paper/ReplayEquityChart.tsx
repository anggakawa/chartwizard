// Lightweight, dependency-free responsive SVG chart: strategy vs Buy & Hold return % with an underwater drawdown strip.
import { useState, type MouseEvent } from 'react';
import { barLabel } from '../../shared/bar-time';
import { fmtPaperMoney, fmtSignedPct } from '../../shared/paper-sizing';
import type { ReplayEquityPoint } from '../../shared/paper-stats';
import type { PaperCurrency } from '../../shared/paper';

type Props = {
  points: readonly ReplayEquityPoint[];
  currency: PaperCurrency;
};

const W = 640;
const H = 164;
const TOP_H = 120;
const GAP = 8;
const BOTTOM_TOP = TOP_H + GAP;
const BOTTOM_H = H - BOTTOM_TOP;
const PAD_X = 8;
const PLOT_TOP = 8;
const PLOT_H = 102;

export function ReplayEquityChart({ points, currency }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const valid = points.filter(p =>
    Number.isFinite(p.t) && Number.isFinite(p.equity) && Number.isFinite(p.retPct)
    && Number.isFinite(p.ddPct) && Number.isFinite(p.bhPct));

  if (valid.length === 0) {
    return (
      <div className="replay-eq-wrap replay-eq-empty" data-testid="replay-equity-chart">
        Equity curve will appear as the replay progresses.
      </div>
    );
  }

  const n = valid.length;
  const xAt = (i: number): number => (n === 1 ? W / 2 : PAD_X + (i / (n - 1)) * (W - 2 * PAD_X));
  const values = valid.flatMap(p => [p.retPct, p.bhPct]);
  let minV = Math.min(0, ...values);
  let maxV = Math.max(0, ...values);
  if (maxV - minV < 1e-9) {
    minV -= 1;
    maxV += 1;
  } else {
    const pad = (maxV - minV) * 0.1;
    minV -= pad;
    maxV += pad;
  }
  const yTop = (v: number): number => PLOT_TOP + ((maxV - v) / (maxV - minV)) * PLOT_H;
  const yZero = yTop(0);
  const linePath = (pick: (p: ReplayEquityPoint) => number): string =>
    valid.map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(2)},${yTop(pick(p)).toFixed(2)}`).join(' ');
  const strategyPath = linePath(p => p.retPct);
  const bhPath = linePath(p => p.bhPct);

  const minDd = Math.min(0, ...valid.map(p => p.ddPct));
  const yDd = (dd: number): number => {
    if (minDd >= 0) return BOTTOM_TOP;
    return BOTTOM_TOP + (Math.min(0, dd) / minDd) * (BOTTOM_H - 1);
  };
  const ddPoints = valid.map((p, i) => `${xAt(i).toFixed(2)},${yDd(p.ddPct).toFixed(2)}`).join(' L');
  const ddArea = `M${xAt(0).toFixed(2)},${BOTTOM_TOP} L${ddPoints} L${xAt(n - 1).toFixed(2)},${BOTTOM_TOP} Z`;

  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const rel = (e.clientX - rect.left) / rect.width;
    const idx = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(rel * (n - 1))));
    setHover(idx);
  };
  const hp = hover !== null ? valid[hover] : null;
  const hx = hover !== null ? xAt(hover) : 0;

  return (
    <div className="replay-eq-wrap" data-testid="replay-equity-chart-wrap">
      <svg
        className="replay-eq-svg"
        data-testid="replay-equity-chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label="Strategy return versus Buy and Hold with underwater drawdown"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
      >
        <rect x="0" y="0" width={W} height={TOP_H} className="replay-eq-top-bg" />
        <line x1={PAD_X} x2={W - PAD_X} y1={yZero} y2={yZero} className="replay-eq-zero" />
        <text x={W - PAD_X} y={Math.max(10, yZero - 3)} textAnchor="end" className="replay-eq-axis">0%</text>

        <path d={bhPath} className="replay-eq-bh" />
        <path d={strategyPath} className="replay-eq-strategy" />
        {n === 1 && (
          <circle cx={xAt(0)} cy={yTop(valid[0].retPct)} r="3" className="replay-eq-strategy-dot" />
        )}

        <rect x="0" y={BOTTOM_TOP} width={W} height={BOTTOM_H} className="replay-eq-dd-bg" />
        <line x1={PAD_X} x2={W - PAD_X} y1={BOTTOM_TOP} y2={BOTTOM_TOP} className="replay-eq-zero" />
        <path d={ddArea} className="replay-eq-dd-area" />
        <text x={PAD_X + 2} y={H - 4} className="replay-eq-axis">Drawdown</text>

        {hp && hover !== null && (
          <>
            <line x1={hx} x2={hx} y1={4} y2={TOP_H - 2} className="replay-eq-crosshair" />
            <line x1={hx} x2={hx} y1={BOTTOM_TOP} y2={H - 2} className="replay-eq-crosshair" />
            <circle cx={hx} cy={yTop(hp.retPct)} r="3.2" className="replay-eq-strategy-dot" />
            <circle cx={hx} cy={yTop(hp.bhPct)} r="2.6" className="replay-eq-bh-dot" />
          </>
        )}
      </svg>
      {hp && hover !== null && (
        <div
          className="replay-eq-tip"
          style={{ left: `${Math.max(12, Math.min(88, (hx / W) * 100))}%` }}
        >
          <b>{barLabel(hp.t)}</b>
          <span>Equity {fmtPaperMoney(hp.equity, currency)}</span>
          <span>Strategy {fmtSignedPct(hp.retPct)}</span>
          <span>B&amp;H {fmtSignedPct(hp.bhPct)}</span>
        </div>
      )}
      {n === 1 && <div className="replay-eq-single">First bar recorded — step forward to build the curve.</div>}
    </div>
  );
}
