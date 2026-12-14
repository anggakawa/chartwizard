// The Brokers panel: a stock's top net buyers and sellers over a window, from the stored Arthara broker rows. It is only
// mounted while open, so a closed panel asks for nothing.
import { useEffect, useRef, useState } from 'react';
import type { ExtraSource } from '../../shared/invezgo';
import { BROKER_DESKS, BROKER_WINDOWS, type BrokerDesk, type BrokerSide, type BrokerWindow } from '../../shared/arthara';
import { bareCode } from '../../shared/markets';
import { api } from '../api';
import type { FlowTarget } from '../rotation/view';
import { errorText } from '../format';
import { BROKERS_DEBOUNCE_MS, DESK_LABEL, WINDOW_LABEL, fmtAvg, fmtNet, footerText, shownPayload, stateText, type HeldSummary } from './brokers-text';

/** `onFlow`, when given, opens a stock or a broker in the Broker flow tab: the stock's code and each broker's code become links. */
type Props = { code: string; onFlow?: (target: FlowTarget) => void; /** The active extra-data source, named when its key is missing. */ source?: ExtraSource };

function SideTable({ title, testId, rows, onBroker }: { title: string; testId: string; rows: BrokerSide[]; onBroker?: (broker: string) => void }) {
  return (
    <section data-testid={testId} className="brokers-side">
      <h3>{title}</h3>
      <table>
        <thead><tr><th>Broker</th><th>Name</th><th className="num">Net</th><th className="num">Avg</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.broker}>
              <td className="brokers-code">
                {onBroker ? <button type="button" className="brokers-link" title={`Everything ${r.broker} traded`} onClick={() => onBroker(r.broker)}>{r.broker}</button> : r.broker}
              </td>
              <td className="brokers-name" title={r.name}>{r.name}</td>
              <td className={`num ${r.net > 0 ? 'up' : r.net < 0 ? 'down' : ''}`}>{fmtNet(r.net)}</td>
              <td className="num">{fmtAvg(r.avg)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function BrokersPanel({ code, onFlow, source }: Props) {
  const onBroker = onFlow && ((broker: string) => onFlow({ kind: 'broker', broker }));
  const [win, setWin] = useState<BrokerWindow>(20);
  const [desk, setDesk] = useState<BrokerDesk>('all');
  const [held, setHeld] = useState<HeldSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Only an answer for this stock is drawn; a window or desk change keeps the stock's last tables, dimmed, while it loads.
  const shown = shownPayload(held, code);
  const payload = shown?.payload ?? null;

  // The code the last run of the effect below was for: a new code waits, a window or desk change on the same code does not.
  const lastCode = useRef(code);

  // A late answer for an earlier code, window or desk is dropped: the effect's cleanup marks its request stale. A new stock is asked
  // for only once the code has stood still for BROKERS_DEBOUNCE_MS (each ask can cost metered calls); the cleanup cancels the wait.
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    const ask = (): void => {
      api.getBrokerSummary({ code, window: win, desk }).then(
        p => { if (alive) { setHeld({ code, window: win, desk, payload: p }); setLoading(false); } },
        (e: unknown) => { if (alive) { setHeld(null); setError(errorText(e)); setLoading(false); } },
      );
    };
    const moved = lastCode.current !== code;
    lastCode.current = code;
    const timer = moved ? setTimeout(ask, BROKERS_DEBOUNCE_MS) : null;
    if (timer === null) ask();
    return () => {
      alive = false;
      if (timer !== null) clearTimeout(timer);
    };
  }, [code, win, desk]);

  return (
    <aside className="brokers-panel" data-testid="brokers-panel" aria-label="Broker summary">
      <div className="panel-head">
        <strong>{bareCode(code)}</strong>
        {onFlow && <button type="button" className="brokers-link" data-testid="brokers-flow" title="Who sells and buys this stock, and where they moved" onClick={() => onFlow({ kind: 'stock', code: bareCode(code) })}>Flow</button>}
        <div className="seg" role="group" aria-label="Window">
          {BROKER_WINDOWS.map(w => (
            <button key={w} type="button" aria-pressed={win === w} onClick={() => setWin(w)}>{WINDOW_LABEL[w]}</button>
          ))}
        </div>
      </div>
      <div className="brokers-desks">
        <div className="seg" role="group" aria-label="Desk">
          {BROKER_DESKS.map(d => (
            <button key={d} type="button" aria-pressed={desk === d} onClick={() => setDesk(d)}>{DESK_LABEL[d]}</button>
          ))}
        </div>
        {loading && <span className="brokers-loading">Loading…</span>}
      </div>
      {error !== null && <div className="brokers-notice" role="alert">{error}</div>}
      {payload !== null && payload.notice !== null && <div className="brokers-notice">{payload.notice}</div>}
      {payload !== null && payload.state !== 'ok' && <div className="brokers-state" data-testid="brokers-state">{stateText(payload.state, source)}</div>}
      {shown !== null && payload !== null && payload.state === 'ok' && (
        <div className={`brokers-tables${loading ? ' loading' : ''}`}>
          <SideTable title="Top buyers" testId="brokers-buyers" rows={payload.summary.buyers} onBroker={onBroker} />
          <SideTable title="Top sellers" testId="brokers-sellers" rows={payload.summary.sellers} onBroker={onBroker} />
          <div className="brokers-footer" data-testid="brokers-footer">
            {footerText(payload.summary.through, payload.summary.sessions, shown.window, source)}
          </div>
        </div>
      )}
    </aside>
  );
}
