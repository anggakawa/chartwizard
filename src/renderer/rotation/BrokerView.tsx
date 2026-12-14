// One broker's rotation: what it is leaving, what it is entering and which of those are still held back, who is on the other
// side, when it bought, and the tiers with what to watch for. A stock code opens that stock's page.
import type { ReactNode } from 'react';
import { isHeldBack, type EntryRow, type ExitRow, type RotationBrokerPayload, type StockState, type Tier } from '../../shared/broker-rotation';
import { Chip, Moves, Net, NetBars, Pct, Section, Sides, Stat, StockLink, type Nav } from './parts';
import {
  ENTRY_TIMING_LABEL, EXIT_TIMING_LABEL, STATUS_LABEL, TAG_LABEL, TIER_TEXT, VOLUME_LABEL, fmtBnPlain, fmtNum, fmtPct, fmtSession, summaryLines, tierLine,
} from './view';

type Ok = Extract<RotationBrokerPayload, { state: 'ok' }>;

export function BrokerView({ p, onStock, onBroker }: Nav & { p: Ok }) {
  const { report: r, stocks, windows, names } = p;
  const states = new Map<string, StockState>(Object.entries(stocks).map(([code, s]) => [code, s.state]));
  const held = r.held.flatMap(code => r.entries.find(e => e.code === code) ?? []);
  const rest = r.entries.filter(e => !isHeldBack(e.status));
  // The report carries timing only once the timing window is whole.
  const timed = [...r.entries, ...r.exits].some(e => e.timing !== null);
  const name = (code: string) => <><StockLink code={code} onStock={onStock} /><span className="br-name">{stocks[code]?.name ?? ''}</span></>;
  const session = (at: number): string => fmtSession(windows.timing[at]);

  const exitRows = (rows: readonly ExitRow[]) => (
    <div className="br-scroll">
      <table className="br-table" data-testid="rotation-exits">
        <thead>
          <tr>
            <th>Symbol</th><th className="num">Net 5D</th><th className="num">Net 15D</th><th className="num">20D return</th><th className="num">5D return</th>
            <th className="num" title="Net over gross">Conviction</th><th className="num" title="Net as a share of the stock’s 5-session turnover">Footprint</th>
            <th title="Distribution: sold mostly on days the stock rose">Timing</th><th>Daily net</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(e => {
            const s = states.get(e.code);
            return (
              <tr key={e.code}>
                <td>{name(e.code)}</td>
                <td className="num"><Net value={e.net5} /></td><td className="num"><Net value={e.net15} /></td>
                <td className="num"><Pct value={s?.r20 ?? null} /></td><td className="num"><Pct value={s?.r5 ?? null} /></td>
                <td className="num">{fmtNum(e.conviction)}</td><td className="num">{fmtPct(e.footprint, 1)}</td>
                <td>{e.timing ? EXIT_TIMING_LABEL[e.timing.label] : '—'}</td>
                <td><NetBars daily={e.daily} returns={s?.returns ?? []} sessions={windows.timing} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const entryRows = (rows: readonly EntryRow[], testId: string) => (
    <div className="br-scroll">
      <table className="br-table" data-testid={testId}>
        <thead>
          <tr>
            <th>Symbol</th><th className="num">Net 5D</th><th className="num">Net 15D</th>
            <th className="num" title="Net 5D less a third of net 15D: above 0 is acceleration">Delta</th>
            <th className="num">20D return</th><th className="num">RSI</th><th className="num" title="0 is the 52-week low, 1 the high">52W pos</th>
            <th className="num" title="Last volume over the average of the 20 sessions before it">Vol ratio</th>
            <th className="num" title="Net over gross: 0.5 and up is one-way, 0.2 and under is churn">Conviction</th>
            <th className="num" title="Net as a share of the stock’s 5-session turnover">Footprint</th>
            <th className="num" title="Below the 200-day average is a downtrend: lower is not yet cheap">vs MA200</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(e => {
            const s = states.get(e.code);
            return (
              <tr key={e.code}>
                <td>{name(e.code)}</td>
                <td className="num"><Net value={e.net5} /></td><td className="num"><Net value={e.net15} /></td>
                <td className="num">{e.delta === null ? '—' : <Net value={e.delta} />}</td>
                <td className="num"><Pct value={s?.r20 ?? null} /></td><td className="num">{fmtNum(s?.rsi14 ?? null, 0)}</td><td className="num">{fmtNum(s?.pos52 ?? null)}</td>
                <td className="num">{s?.volRatio == null ? '—' : `${fmtNum(s.volRatio)}×`}{e.volume && <span className="br-muted"> {VOLUME_LABEL[e.volume]}</span>}</td>
                <td className="num">{fmtNum(e.conviction)}</td><td className="num">{fmtPct(e.footprint, 1)}</td>
                <td className="num"><Pct value={s?.vs200 ?? null} /></td>
                <td>
                  {e.tag && <Chip>{TAG_LABEL[e.tag]}</Chip>}
                  {e.status && <Chip tone={e.status === 'extended' ? 'warn' : undefined}>{STATUS_LABEL[e.status]}</Chip>}
                  {e.tier && <Chip tone={e.tier === 'A' ? 'a' : e.tier === 'B' ? 'b' : undefined}>Tier {e.tier}</Chip>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const otherSide = (rows: readonly EntryRow[]) => (
    <div className="br-scroll">
      <table className="br-table">
        <thead>
          <tr><th>Symbol</th><th>Largest buyers</th><th>Largest sellers</th><th className="num" title="Other brokers with a 5-session net above Rp0.5 bn, and their net together">Buying alongside</th></tr>
        </thead>
        <tbody>
          {rows.map(e => (
            <tr key={e.code}>
              <td>{name(e.code)}</td>
              <td><Sides sides={stocks[e.code]?.buyers ?? []} names={names} onBroker={onBroker} self={r.broker} /></td>
              <td><Sides sides={stocks[e.code]?.sellers ?? []} names={names} onBroker={onBroker} self={r.broker} /></td>
              <td className="num">{e.cobuyers} · <Net value={e.cobuyersNet} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const timing = (rows: readonly EntryRow[]) => (
    <div className="br-scroll">
      <table className="br-table">
        <thead>
          <tr>
            <th>Symbol</th><th title="Early: most of the buying came before the stock’s best day. Chasing: on or after it">Timing</th>
            <th className="num">Largest buy</th><th className="num">Stock’s best day</th><th>Daily net, {windows.timing.length} sessions</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(e => (
            <tr key={e.code}>
              <td>{name(e.code)}</td>
              <td>{e.timing ? <Chip tone={e.timing.label === 'chasing' ? 'warn' : undefined}>{ENTRY_TIMING_LABEL[e.timing.label]}</Chip> : '—'}</td>
              <td className="num">{e.timing ? <>{session(e.timing.buyAt)} · <Net value={e.timing.buyNet} /></> : '—'}</td>
              <td className="num">{e.timing ? <>{session(e.timing.surgeAt)} · <Pct value={e.timing.surge} digits={1} /></> : '—'}</td>
              <td><NetBars daily={e.daily} returns={states.get(e.code)?.returns ?? []} sessions={windows.timing} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const none = <p className="br-none">Nothing meets the conditions.</p>;
  const more = (label: string, body: ReactNode) => rest.length > 0 && <details className="br-more"><summary>{label}</summary>{body}</details>;

  return (
    <div className="br-page" data-testid="rotation-broker">
      <div className="br-card br-card-wrap">
        <Stat value={r.broker} label={p.name} />
        <Stat value={`Rp${fmtBnPlain(r.gross5)} bn`} label="gross, 5 sessions (buys + sells)" />
        <Stat value={<><Net value={r.net5} /> bn</>} label="net, 5 sessions, every stock" />
        <Stat value={`${r.exits.length} / ${r.entries.length} / ${held.length}`} label="leaving / entering / held back" />
        <div className="br-moves">
          <div><span className="br-muted">Largest sells, any stock:</span> <Moves moves={r.topSells} onStock={onStock} /></div>
          <div><span className="br-muted">Largest buys, any stock:</span> <Moves moves={r.topBuys} onStock={onStock} /></div>
        </div>
      </div>

      <Section title="1 · Summary"><ol className="br-lines">{summaryLines(r, states, windows).map(l => <li key={l}>{l}</li>)}</ol></Section>

      <Section title="2 · Leaving: sold while the price was strong (Rp bn)">{r.exits.length > 0 ? exitRows(r.exits) : none}</Section>

      <Section title="3 · Entering and still held back (Rp bn)">
        {held.length > 0 ? entryRows(held, 'rotation-held') : none}
        {more(`${rest.length} other ${rest.length === 1 ? 'buy' : 'buys'} that are not held back`, entryRows(rest, 'rotation-entries'))}
      </Section>

      <Section title="4 · The other side: the three largest buyers and sellers (Rp bn, 5 sessions)">
        {held.length > 0 ? otherSide(held) : none}
        {r.overhang.length > 0 && (
          <p className="br-note"><b>Overhang:</b> {r.overhang.map((o, i) => (
            <span key={o.broker}>{i > 0 && ' · '}{o.broker} sells {o.codes.length} of the targets ({o.codes.join(', ')})</span>
          ))}</p>
        )}
        {more(`The other side of the ${rest.length} other ${rest.length === 1 ? 'buy' : 'buys'}`, otherSide(rest))}
      </Section>

      <Section title={`5 · Timing${windows.timing.length > 0 ? `: ${fmtSession(windows.timing[0])} – ${fmtSession(windows.timing[windows.timing.length - 1])}` : ''}`}>
        {!timed ? <p className="br-none">Fewer than 10 sessions are stored, so early buying cannot be told from chasing yet.</p> : held.length > 0 ? timing(held) : none}
        {timed && more(`Timing of the ${rest.length} other ${rest.length === 1 ? 'buy' : 'buys'}`, timing(rest))}
      </Section>

      <Section title="6 · Tiers and what to watch for">
        {held.length === 0 ? <p className="br-none">No entered stock is held back, so there is nothing to rank.</p> : (['A', 'B', 'C'] as Tier[]).map(t => {
          const rows = held.filter(e => e.tier === t);
          return rows.length === 0 ? null : (
            <div key={t} className="br-tier">
              <h3><Chip tone={t === 'A' ? 'a' : t === 'B' ? 'b' : undefined}>Tier {t}</Chip> <span className="br-muted">{TIER_TEXT[t]}</span></h3>
              <ul className="br-lines">
                {rows.map(e => <li key={e.code}><StockLink code={e.code} onStock={onStock} /> — {tierLine(e, r.broker, states.get(e.code)?.volRatio ?? null)}</li>)}
              </ul>
            </div>
          );
        })}
      </Section>
    </div>
  );
}
