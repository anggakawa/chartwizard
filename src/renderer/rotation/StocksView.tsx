// The market list: every stock read with how it is moving now and who leads each side. A row opens the stock's page.
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { RotationStockRow } from '../../shared/broker-rotation';
import { Pct, PriceLine, Sides, type Nav } from './parts';
import { fmtBnPlain, fmtNum, fmtPrice, sortStocks, type StockSort, type StockSortKey } from './view';

type Props = Nav & { rows: readonly RotationStockRow[]; sort: StockSort; query: string; onSort(sort: StockSort): void; onQuery(query: string): void };

const ROW_HEIGHT = 36;
const OVERSCAN = 12;

type Column = { key?: StockSortKey; label: string; title?: string; text?: boolean };
const COLUMNS: Column[] = [
  { key: 'code', label: 'Symbol', text: true },
  { key: 'close', label: 'Price' },
  { key: 'r1', label: '1D' }, { key: 'r5', label: '5D' }, { key: 'r20', label: '20D' },
  { label: '10 sessions', text: true },
  { key: 'rsi14', label: 'RSI' },
  { key: 'pos52', label: '52W pos', title: '0 is the 52-week low, 1 the high' },
  { key: 'volRatio', label: 'Vol ratio', title: 'Last volume over the average of the 20 sessions before it' },
  { key: 'vs200', label: 'vs MA200', title: 'Below the 200-day average is a downtrend: lower is not yet cheap' },
  { key: 'turnover5', label: 'Turnover 5D', title: 'Rp bn' },
  { key: 'buyer', label: 'Top buyers', title: '5-session net, Rp bn; ordered by the largest buyer’s share of the turnover', text: true },
  { key: 'seller', label: 'Top sellers', title: '5-session net, Rp bn; ordered by the largest seller’s share of the turnover', text: true },
];

export const StocksView = memo(function StocksView({ rows, sort, query, onSort, onQuery, onStock, onBroker }: Props) {
  const deferredQuery = useDeferredValue(query);
  const shown = useMemo(() => sortStocks(rows, sort, deferredQuery), [rows, sort, deferredQuery]);
  const { up, down } = useMemo(() => {
    let u = 0, d = 0;
    for (const r of rows) {
      const r1 = r.state.r1 ?? 0;
      if (r1 > 0) u++;
      else if (r1 < 0) d++;
    }
    return { up: u, down: d };
  }, [rows]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollState, setScrollState] = useState({ top: 0, height: 700 });
  const rafRef = useRef<number | null>(null);
  const onScroll = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const el = scrollRef.current;
      if (el) setScrollState({ top: el.scrollTop, height: el.clientHeight || 700 });
    });
  }, []);
  useEffect(() => () => { if (rafRef.current !== null) cancelAnimationFrame(rafRef.current); }, []);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setScrollState(prev => (prev.height === (el.clientHeight || 700) ? prev : { top: el.scrollTop, height: el.clientHeight || 700 }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const startIdx = Math.max(0, Math.floor(scrollState.top / ROW_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(shown.length, Math.ceil((scrollState.top + scrollState.height) / ROW_HEIGHT) + OVERSCAN);
  const topPad = startIdx * ROW_HEIGHT;
  const bottomPad = Math.max(0, (shown.length - endIdx) * ROW_HEIGHT);
  const visible = shown.slice(startIdx, endIdx);

  return (
    <>
      <div className="br-bar">
        <input type="search" className="br-filter" placeholder="Filter by code or name" aria-label="Filter stocks" value={query} onChange={e => onQuery(e.target.value)} />
        <span className="br-muted">{shown.length} of {rows.length} stocks · <span className="up">{up} up</span> · <span className="down">{down} down</span> on the last session</span>
      </div>
      <div className="br-scroll" ref={scrollRef} onScroll={onScroll}>
        <table className="br-table br-rows" data-testid="rotation-stocks">
          <thead>
            <tr>
              {COLUMNS.map(c => {
                const key = c.key;
                if (!key) return <th key={c.label} title={c.title}>{c.label}</th>;
                const on = sort.key === key;
                return (
                  <th key={c.label} className={c.text ? undefined : 'num'} title={c.title} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                    <button type="button" className={on ? 'th-sort sorted' : 'th-sort'}
                      onClick={() => onSort({ key, dir: on ? (sort.dir === 'asc' ? 'desc' : 'asc') : key === 'code' ? 'asc' : 'desc' })}>
                      {c.label}<span className="sort-arrow" aria-hidden="true">{on && sort.dir === 'asc' ? '▲' : '▼'}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {topPad > 0 && <tr aria-hidden="true" style={{ height: topPad }}><td colSpan={COLUMNS.length} style={{ padding: 0, border: 0 }} /></tr>}
            {visible.map(r => {
              const s = r.state;
              return (
                <tr key={r.code} tabIndex={0} onClick={() => onStock(r.code)} onKeyDown={e => { if (e.key === 'Enter') onStock(r.code); }}>
                  <td><span className="br-code">{r.code}</span><span className="br-name">{r.name}</span></td>
                  <td className="num">{fmtPrice(s.close)}</td>
                  <td className="num"><Pct value={s.r1} digits={1} /></td>
                  <td className="num"><Pct value={s.r5} /></td>
                  <td className="num"><Pct value={s.r20} /></td>
                  <td><PriceLine returns={s.returns} /></td>
                  <td className="num">{fmtNum(s.rsi14, 0)}</td>
                  <td className="num">{fmtNum(s.pos52)}</td>
                  <td className="num">{s.volRatio === null ? '—' : `${fmtNum(s.volRatio)}×`}</td>
                  <td className="num"><Pct value={s.vs200} /></td>
                  <td className="num">{fmtBnPlain(r.turnover5)}</td>
                  <td><Sides sides={r.buyers.slice(0, 2)} onBroker={onBroker} /></td>
                  <td><Sides sides={r.sellers.slice(0, 2)} onBroker={onBroker} /></td>
                </tr>
              );
            })}
            {bottomPad > 0 && <tr aria-hidden="true" style={{ height: bottomPad }}><td colSpan={COLUMNS.length} style={{ padding: 0, border: 0 }} /></tr>}
          </tbody>
        </table>
        {shown.length === 0 && <p className="br-none">No stock matches.</p>}
      </div>
    </>
  );
});
