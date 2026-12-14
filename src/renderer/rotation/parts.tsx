// The small pieces every view of the Broker flow tab is built from: a toned figure, the links to a stock and a broker, and the two
// sparks (a broker's daily net as bars, a stock's path as a line).
import type { ReactNode } from 'react';
import { ROTATION, type BrokerNet, type Move } from '../../shared/broker-rotation';
import { fmtBn, fmtPct, fmtSession, toneOf } from './view';

/** What a view can open: another stock's page or another broker's report. */
export type Nav = { onStock(code: string): void; onBroker(broker: string): void };

export function Net({ value }: { value: number }) {
  return <span className={toneOf(value)}>{fmtBn(value)}</span>;
}

export function Pct({ value, digits = 0 }: { value: number | null; digits?: number }) {
  return <span className={toneOf(value)}>{fmtPct(value, digits)}</span>;
}

export function StockLink({ code, onStock }: { code: string; onStock(code: string): void }) {
  return <button type="button" className="br-link" onClick={e => { e.stopPropagation(); onStock(code); }}>{code}</button>;
}

export function BrokerLink({ broker, name, onBroker, self }: { broker: string; name?: string; onBroker(broker: string): void; self?: boolean }) {
  return (
    <button type="button" className={self ? 'br-link br-self' : 'br-link'} title={name} onClick={e => { e.stopPropagation(); onBroker(broker); }}>{broker}</button>
  );
}

/** `YP +5.0 · XL +3.1`, each broker a link; `self` is the broker whose report this is. */
export function Sides({ sides, names, onBroker, self }: { sides: readonly BrokerNet[]; names?: Record<string, string>; onBroker(broker: string): void; self?: string }) {
  if (sides.length === 0) return <span className="br-muted">—</span>;
  return (
    <>
      {sides.map((s, i) => (
        <span key={s.broker} className="br-pair">
          {i > 0 && <span className="br-dot" aria-hidden="true">·</span>}
          <BrokerLink broker={s.broker} name={names?.[s.broker]} onBroker={onBroker} self={s.broker === self} /> <Net value={s.net} />
        </span>
      ))}
    </>
  );
}

/** `BBRI +301.0 · TLKM +152.7`, each stock a link. */
export function Moves({ moves, onStock }: { moves: readonly Move[]; onStock(code: string): void }) {
  if (moves.length === 0) return <span className="br-muted">—</span>;
  return (
    <>
      {moves.map((m, i) => (
        <span key={m.code} className="br-pair">
          {i > 0 && <span className="br-dot" aria-hidden="true">·</span>}
          <StockLink code={m.code} onStock={onStock} /> <Net value={m.net} />
        </span>
      ))}
    </>
  );
}

const BAR = 8;
const SPARK_H = 26;

/**
 * A broker's net on each timing session as bars around a zero line, scaled to its own largest day. The dot marks the stock's
 * best day of the window when that was a surge.
 */
export function NetBars({ daily, returns, sessions }: { daily: readonly number[]; returns: readonly number[]; sessions: readonly number[] }) {
  if (daily.length === 0) return <span className="br-muted">—</span>;
  const max = Math.max(...daily.map(Math.abs), 1);
  let best = 0;
  returns.forEach((r, i) => { if (r > returns[best]) best = i; });
  return (
    <svg className="br-spark" width={daily.length * BAR} height={SPARK_H} role="img" aria-label={`Net on each of ${daily.length} sessions`}>
      {daily.map((v, i) => {
        const h = Math.max(1, (Math.abs(v) / max) * (SPARK_H / 2 - 1));
        return (
          <rect key={i} x={i * BAR + 1} y={v >= 0 ? SPARK_H / 2 - h : SPARK_H / 2} width={BAR - 2} height={h} className={v >= 0 ? 'br-bar-up' : 'br-bar-down'}>
            <title>{`${fmtSession(sessions[i])}: net ${fmtBn(v)} bn, price ${fmtPct(returns[i] ?? 0, 1)}`}</title>
          </rect>
        );
      })}
      {returns.length > 0 && returns[best] >= ROTATION.surge && (
        <circle cx={best * BAR + BAR / 2} cy={3} r={2.2} className="br-surge"><title>{`The stock's best day: ${fmtSession(sessions[best])}`}</title></circle>
      )}
    </svg>
  );
}

/** A stock's path over the timing sessions, rebuilt from its daily returns. */
export function PriceLine({ returns, width = 80, height = SPARK_H }: { returns: readonly number[]; width?: number; height?: number }) {
  if (returns.length === 0) return <span className="br-muted">—</span>;
  let p = 1;
  const ys = [1, ...returns.map(r => (p *= 1 + r))];
  const lo = Math.min(...ys), span = Math.max(...ys) - lo || 1;
  const points = ys.map((y, i) => `${((i / (ys.length - 1)) * (width - 2) + 1).toFixed(1)},${(height - 2 - ((y - lo) / span) * (height - 4)).toFixed(1)}`).join(' ');
  const total = ys[ys.length - 1] - 1;
  return (
    <svg className="br-spark" width={width} height={height} role="img" aria-label={`Price over ${returns.length} sessions`}>
      <polyline points={points} className={total >= 0 ? 'br-line-up' : 'br-line-down'} />
      <title>{`${returns.length} sessions: ${fmtPct(total, 1)}`}</title>
    </svg>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="br-section"><h2>{title}</h2>{children}</section>;
}

/** A figure with what it is underneath. */
export function Stat({ value, label }: { value: ReactNode; label: string }) {
  return <div className="br-stat"><b>{value}</b><span>{label}</span></div>;
}

export function Chip({ children, tone }: { children: ReactNode; tone?: 'a' | 'b' | 'warn' }) {
  return <span className={tone ? `br-chip br-chip-${tone}` : 'br-chip'}>{children}</span>;
}
