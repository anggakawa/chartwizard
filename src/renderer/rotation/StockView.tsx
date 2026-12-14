// One stock: how it is moving now, who sells and who buys it, and for each of those brokers where its money moved in other
// stocks. A broker code opens that broker's report.
import { volumeState, type RotationStockPayload, type StockBrokerFlow } from '../../shared/broker-rotation';
import { BrokerLink, Moves, Net, NetBars, Pct, PriceLine, Section, Stat, type Nav } from './parts';
import { fmtBnPlain, fmtNum, fmtPrice, fmtSession, stockLines } from './view';

type Ok = Extract<RotationStockPayload, { state: 'ok' }>;

export function StockView({ p, onStock, onBroker, onChart }: Nav & { p: Ok; onChart(code: string): void }) {
  const { stock, windows, moves, names } = p;
  const s = stock.state;
  const hasBase = windows.base.length > 0;
  const table = (rows: readonly StockBrokerFlow[], other: 'buys' | 'sells', otherLabel: string, testId: string) => (
    rows.length === 0 ? <p className="br-none">None.</p> : (
      <div className="br-scroll">
        <table className="br-table" data-testid={testId}>
          <thead>
            <tr>
              <th>Broker</th>
              <th className="num" title="Rp bn">Net 5D</th>
              <th className="num" title="Rp bn, the 15 sessions before">Net 15D</th>
              <th className="num" title="Net 5D less a third of net 15D: above 0 the broker is buying faster than its baseline">Delta</th>
              <th className="num" title="Net over gross: 1 only buys, −1 only sells, near 0 is churn">Conviction</th>
              <th className="num" title="Net as a share of the stock’s 5-session turnover">Footprint</th>
              <th>Daily net, {windows.timing.length} sessions</th>
              <th title="5-session net in other stocks, Rp bn">{otherLabel}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(f => (
              <tr key={f.broker}>
                <td><BrokerLink broker={f.broker} onBroker={onBroker} /><span className="br-name">{names[f.broker] ?? ''}</span></td>
                <td className="num"><Net value={f.net5} /></td>
                <td className="num">{hasBase ? <Net value={f.net15} /> : '—'}</td>
                <td className="num">{f.delta === null ? '—' : <Net value={f.delta} />}</td>
                <td className="num">{fmtNum(f.conviction)}</td>
                <td className="num"><Pct value={f.footprint} digits={1} /></td>
                <td><NetBars daily={f.daily} returns={s.returns} sessions={windows.timing} /></td>
                <td><Moves moves={moves[f.broker]?.[other] ?? []} onStock={onStock} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  );
  return (
    <div className="br-page" data-testid="rotation-stock">
      <div className="br-card">
        <Stat value={stock.code} label={stock.name} />
        <Stat value={fmtPrice(s.close)} label={`close ${fmtSession(p.asOf)}`} />
        <Stat value={<><Pct value={s.r1} digits={1} /> · <Pct value={s.r5} /> · <Pct value={s.r20} /></>} label="1 day · 5 sessions · 20 sessions" />
        <Stat value={<PriceLine returns={s.returns} width={120} height={30} />} label={`price, ${windows.timing.length} sessions`} />
        <Stat value={`${fmtNum(s.rsi14, 0)} · ${fmtNum(s.pos52)}`} label="RSI 14 · 52-week position" />
        <Stat value={<><Pct value={s.vs20} /> · <Pct value={s.vs50} /> · <Pct value={s.vs200} /></>} label="vs MA20 · MA50 · MA200" />
        <Stat value={`Rp${fmtBnPlain(stock.turnover5)} bn`} label="turnover, 5 sessions" />
        <button type="button" className="btn" onClick={() => onChart(stock.code)}>Open chart</button>
      </div>
      <Section title="Now">
        <ul className="br-lines">{stockLines(stock, volumeState(s.volRatio, s.volRatioPrev)).map(l => <li key={l}>{l}</li>)}</ul>
      </Section>
      <Section title="Sellers, and where they moved (Rp bn, 5 sessions)">{table(stock.sell, 'buys', 'Their largest buys elsewhere', 'rotation-sellers')}</Section>
      <Section title="Buyers, and what they let go (Rp bn, 5 sessions)">{table(stock.buy, 'sells', 'Their largest sells elsewhere', 'rotation-buyers')}</Section>
      <p className="br-foot">Open a broker to follow everything it traded. The dot on the bars is this stock’s best day of the window.</p>
    </div>
  );
}
