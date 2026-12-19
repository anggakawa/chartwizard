// The Broker flow tab: the market as the stored broker rows show it. It starts from the stocks (how each is moving, who buys and
// sells it), goes to one stock's sellers and buyers, and from a broker there to everything that broker traded. The rotation is
// computed in the worker once per sync and Arthara run; this tab only asks for the list and the page being looked at.
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { BrokerRotationOverview, RotationBrokerPayload, RotationStockPayload, RotationUnavailable } from '../../shared/broker-rotation';
import type { AppStatus } from '../../shared/ipc';
import { api } from '../api';
import type { OpenRequest } from '../chart/ChartTab';
import { errorText, ymdToIso } from '../format';
import { BrokersView } from './BrokersView';
import { BrokerView } from './BrokerView';
import { StocksView } from './StocksView';
import { StockView } from './StockView';
import { rotationCredit, unavailableText } from './unavailable-text';
import { windowsText, type FlowTarget, type StockSort } from './view';
import './rotation.css';

/** `request` is a page asked for from outside the tab (the chart's Brokers panel); a higher `seq` is a new ask, even for the same page. */
type Props = { status: AppStatus | null; request: (FlowTarget & { seq: number }) | null; onOpen(r: Omit<OpenRequest, 'seq'>): void; onSettings(): void; active?: boolean };

type Route = { kind: 'stocks' } | { kind: 'brokers' } | { kind: 'stock'; code: string } | { kind: 'broker'; broker: string };
type Detail = { route: Route; payload: RotationStockPayload | RotationBrokerPayload };

const routeKey = (r: Route): string => (r.kind === 'stock' ? `s:${r.code}` : r.kind === 'broker' ? `b:${r.broker}` : r.kind);


export const RotationTab = memo(function RotationTab({ status, request, onOpen, onSettings, active = true }: Props) {
  const [overview, setOverview] = useState<BrokerRotationOverview | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** The pages opened, the current one last; Back pops it. */
  const [trail, setTrail] = useState<Route[]>([{ kind: 'stocks' }]);
  const [sort, setSort] = useState<StockSort>({ key: 'turnover5', dir: 'desc' });
  const [query, setQuery] = useState('');
  const [finished, setFinished] = useState(0);
  const route = trail[trail.length - 1];
  const key = routeKey(route);

  // A finished sync may have stored bars, and a finished Arthara or Invezgo run broker rows.
  const working = (status?.sync.running ?? false) || (status?.arthara.running ?? false) || (status?.invezgo.running ?? false);
  const wasWorking = useRef(working);
  useEffect(() => {
    if (wasWorking.current && !working) setFinished(n => n + 1);
    wasWorking.current = working;
  }, [working]);
  const latestDate = status?.latestDate ?? null;
  const attempt = Math.max(status?.arthara.lastAttempt?.at ?? 0, status?.invezgo.lastAttempt?.at ?? 0) || null;

  // Overview only reloads when market/broker data changes (never on in-tab route switches or while hidden).
  const overviewKeyRef = useRef<string | null>(null);
  const overviewKey = `${latestDate ?? ''}|${attempt ?? ''}|${finished}`;
  useEffect(() => {
    if (!active || overviewKeyRef.current === overviewKey) return;
    let live = true;
    setBusy(true);
    api.getBrokerRotation().then(
      o => { if (live) { overviewKeyRef.current = overviewKey; setOverview(o); setError(null); setBusy(false); } },
      e => { if (live) { setError(errorText(e)); setBusy(false); } },
    );
    return () => { live = false; };
  }, [active, overviewKey]);

  // Detail page (stock or broker drill-down) fetches only when visible on that detail route or when data refreshes.
  const detailKeyRef = useRef<string | null>(null);
  const detailKey = `${key}|${overviewKey}`;
  useEffect(() => {
    if (route.kind !== 'stock' && route.kind !== 'broker') {
      detailKeyRef.current = null;
      setDetail(null);
      return;
    }
    if (!active || detailKeyRef.current === detailKey) return;
    let live = true;
    setBusy(true);
    const page: Promise<Detail> = route.kind === 'stock'
      ? api.getRotationStock(route.code).then(payload => ({ route, payload }))
      : api.getRotationBroker(route.broker).then(payload => ({ route, payload }));
    page.then(
      d => { if (live) { detailKeyRef.current = detailKey; setDetail(d); setError(null); setBusy(false); } },
      e => { if (live) { setError(errorText(e)); setBusy(false); } },
    );
    return () => { live = false; };
    // `key` stands for `route`: a new object for the same page is not a new page.
  }, [active, key, detailKey]);

  const go = useCallback((next: Route) => setTrail(t => (routeKey(t[t.length - 1]) === routeKey(next) ? t : [...t, next])), []);
  const onStock = useCallback((code: string) => go({ kind: 'stock', code }), [go]);
  const onBroker = useCallback((broker: string) => go({ kind: 'broker', broker }), [go]);
  const asked = request?.seq ?? null;
  useEffect(() => {
    if (request !== null) go(request.kind === 'stock' ? { kind: 'stock', code: request.code } : { kind: 'broker', broker: request.broker });
    // Only a new ask opens a page: `asked` stands for `request`.
  }, [asked, go]);
  const back = (): void => setTrail(t => (t.length > 1 ? t.slice(0, -1) : t));
  const onOpenRef = useRef(onOpen);
  useEffect(() => { onOpenRef.current = onOpen; });
  const onChart = useCallback((code: string) => onOpenRef.current({ code, tf: 'D' }), []);

  const ok = overview?.state === 'ok' ? overview : null;
  const list = route.kind === 'stocks' || route.kind === 'brokers';
  // The page asked for, once its answer is the one held.
  const shown = !list && detail !== null && routeKey(detail.route) === key ? detail.payload : null;

  return (
    <div className="rotation-tab">
      <div className="br-head">
        <h1>Broker flow</h1>
        {ok && <span className="br-asof">as of {ymdToIso(ok.asOf)} · {windowsText(ok.windows)}</span>}
        {busy && overview !== null && <span className="br-asof">Updating…</span>}
        <span className="br-spacer" />
        {ok && trail.length > 1 && <button type="button" className="btn" onClick={back}>Back</button>}
        {ok && (
          <div className="seg" role="group" aria-label="Broker flow view">
            <button type="button" aria-pressed={route.kind === 'stocks'} onClick={() => go({ kind: 'stocks' })}>Stocks</button>
            <button type="button" aria-pressed={route.kind === 'brokers'} onClick={() => go({ kind: 'brokers' })}>Brokers</button>
          </div>
        )}
      </div>

      {error !== null && <div className="messages"><div>{error}</div></div>}

      {overview === null ? (error === null && <div className="br-empty"><p>Loading…</p></div>)
        : overview.state !== 'ok' ? (
          <div className="br-empty" data-testid="rotation-unavailable">
            <p>{unavailableText(overview.state, status?.extraSource)}</p>
            <button type="button" className="btn btn-primary" onClick={onSettings}>Open Settings</button>
          </div>
        ) : (
          <>
            {!list && (
              <div className="br-crumb">
                <button type="button" className="br-link" onClick={() => go({ kind: route.kind === 'stock' ? 'stocks' : 'brokers' })}>{route.kind === 'stock' ? 'Stocks' : 'Brokers'}</button>
                <span aria-hidden="true"> › </span>{route.kind === 'stock' ? route.code : route.kind === 'broker' ? route.broker : ''}
              </div>
            )}
            {route.kind === 'stocks' && <StocksView rows={overview.stocks} sort={sort} query={query} onSort={setSort} onQuery={setQuery} onStock={onStock} onBroker={onBroker} />}
            {route.kind === 'brokers' && <BrokersView rows={overview.brokers} onStock={onStock} onBroker={onBroker} />}
            {!list && (shown === null ? <div className="br-empty"><p>Loading…</p></div>
              : shown.state === 'unknown' ? (
                <div className="br-empty"><p>{route.kind === 'stock'
                  ? `${route.code} is not among the stocks read: it traded under Rp2 bn over the 5 sessions, or its broker rows do not cover the whole window.`
                  : `${route.kind === 'broker' ? route.broker : ''} has no rows in these sessions.`}</p></div>
              ) : shown.state !== 'ok' ? <div className="br-empty"><p>{unavailableText(shown.state, status?.extraSource)}</p></div>
              : 'stock' in shown ? <StockView p={shown} onStock={onStock} onBroker={onBroker} onChart={onChart} />
              : <BrokerView p={shown} onStock={onStock} onBroker={onBroker} />)}
            <p className="br-limits" data-testid="rotation-limits">
              {overview.stocks.length} stocks read over {overview.windows.recent.length} + {overview.windows.base.length} sessions; {overview.skipped} more with broker rows
              are left out (under Rp2 bn of turnover, or rows that do not cover the window). A net is zero-sum: one broker’s net buying is
              another’s net selling, never new money. A broker code pools many clients, not one owner. End-of-day data: this describes
              what was traded, and forecasts nothing.{rotationCredit(status?.extraSource) !== '' && <> {rotationCredit(status?.extraSource)}</>}
            </p>
          </>
        )}
    </div>
  );
});
