// The broker list: every broker with rows in the window, largest gross first, with where its money came from and went.
import type { RotationBrokerRow } from '../../shared/broker-rotation';
import { Moves, Net, type Nav } from './parts';
import { fmtBnPlain } from './view';

export function BrokersView({ rows, onStock, onBroker }: Nav & { rows: readonly RotationBrokerRow[] }) {
  return (
    <div className="br-scroll">
      <table className="br-table br-rows" data-testid="rotation-brokers">
        <thead>
          <tr>
            <th>Broker</th>
            <th className="num" title="Buys plus sells over the 5 sessions, Rp bn">Gross 5D</th>
            <th className="num" title="Buys minus sells over every stock, Rp bn">Net 5D</th>
            <th title="5-session net, Rp bn">Largest sells</th>
            <th title="5-session net, Rp bn">Largest buys</th>
            <th className="num" title="Stocks sold into strength">Leaving</th>
            <th className="num" title="Stocks net bought above Rp1 bn">Entering</th>
            <th className="num" title="Entered stocks whose price has not moved">Held back</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.broker} tabIndex={0} onClick={() => onBroker(r.broker)} onKeyDown={e => { if (e.key === 'Enter') onBroker(r.broker); }}>
              <td><span className="br-code">{r.broker}</span><span className="br-name">{r.name}</span></td>
              <td className="num">{fmtBnPlain(r.gross5)}</td>
              <td className="num"><Net value={r.net5} /></td>
              <td><Moves moves={r.topSells} onStock={onStock} /></td>
              <td><Moves moves={r.topBuys} onStock={onStock} /></td>
              <td className="num">{r.exits}</td>
              <td className="num">{r.entries}</td>
              <td className="num">{r.held}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
