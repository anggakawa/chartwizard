// The Backtest tab under Exit rules: the exit row, the strategy table (a total row over one sortable row per pattern, status and
// bias), the signals left out, the trades of the selected row (each opening its stock's daily chart on the signal) and the footer.
import { useEffect, useMemo, useRef, useState } from 'react';
import { FEW_SIGNALS, recordKey, type BacktestGroup } from '../../shared/backtest';
import type { AppStatus } from '../../shared/ipc';
import { IDX_DEFAULT_EXIT_RULES, type StrategyFilter, type StrategyNumbers, type StrategyRequest, type StrategyResult, type StrategyStat, type StrategyTrade, type StrategyTrades } from '../../shared/strategy';
import { api } from '../api';
import { biasColor } from '../chart/theme';
import { useThemeId } from '../chart/useTheme';
import type { PendingHit } from '../chart/state';
import { errorText, humanName, ymdToIso } from '../format';
import { Seg } from './Seg';
import {
  DEFAULT_STRATEGY_SORT, EXIT_HINT, EXIT_PRESET_OPTIONS, STRATEGY_COLUMNS, TRADE_OUTCOME_LABEL, applyFeePreset, fmtBars, fmtFactor, leftOutLine, parseExitDraft,
  setFeeSide, sortStrategy, strategyEmpty, strategyFooter, toggleExitGuard, type ExitBox, type ExitDraft, type StrategySort, type StrategySortKey,
} from './strategy-view';
import { coverageLine, fmtPct, fmtRate, limitLine } from './view';

type Props = {
  /** The tab's filter without its horizon. Its identity must change only when a field does: a new object asks a new run. */
  filter: StrategyFilter;
  draft: ExitDraft; onDraft(d: ExitDraft): void;
  /** Whether the panel is shown; a run is asked only then. */
  active: boolean;
  /** Bumped by the tab when a build ends; with `engineVersion`, a change asks the run again. */
  reloads: number; engineVersion: string | null; build: AppStatus['backtest'];
  onOpen(r: { code: string; tf: 'D'; pending: PendingHit }): void;
  /** Hears the sectors of every answer, for the tab's sector box. */
  onSectors(sectors: string[]): void;
};

const STOPS: readonly ExitDraft['stop'][] = ['none', 'percent', 'invalidation'];
const STOP_LABELS: Record<ExitDraft['stop'], string> = { none: 'None', percent: 'Percent', invalidation: 'Pattern invalidation' };
const TARGETS: readonly ExitDraft['target'][] = ['none', 'percent', 'pattern'];
const TARGET_LABELS: Record<ExitDraft['target'], string> = { none: 'None', percent: 'Percent', pattern: 'Pattern target' };
/** How long the panel waits after the last change of the filter or the exit row before it asks a run. */
const ASK_DELAY_MS = 300;

const groupKey = (g: BacktestGroup): string => recordKey(g.name, g.status, g.bias);
/** `up` or `down` for a return's colour, none for zero or null. */
const tone = (x: number | null): string => (x === null || x === 0 ? '' : x > 0 ? 'up' : 'down');

/** One text box of the exit row. Text, not type=number: a number box reports half-typed input as empty, which would read as no rule. */
function Box({ title, label, box, draft, invalid, unit, placeholder, onDraft, onChange }: {
  title?: string; label: string; box: ExitBox; draft: ExitDraft; invalid: readonly ExitBox[]; unit?: string; placeholder?: string;
  onDraft(d: ExitDraft): void; onChange?(value: string): void;
}) {
  const bad = invalid.includes(box);
  return (
    <div className={title ? 'filter-group bt-box' : 'filter-group bt-box bt-box-joined'}>
      {title && <span className="field-label">{title}</span>}
      <span className="input-affix">
        <input type="text" inputMode="decimal" aria-label={label} aria-invalid={bad} value={draft[box]} placeholder={placeholder}
          onChange={e => (onChange ? onChange(e.target.value) : onDraft({ ...draft, [box]: e.target.value }))} />
        {unit && <span>{unit}</span>}
      </span>
      {bad && <span className="scanner-hint" role="status">{EXIT_HINT[box]}</span>}
    </div>
  );
}

/** The numbers of a row or of the total, as the table's thirteen number cells. */
function NumberCells({ n }: { n: StrategyNumbers }) {
  return (
    <>
      <td className="num">{n.trades.toLocaleString('en-US')}</td>
      <td className="num">{fmtRate(n.winRate)}</td>
      <td className={`num ${tone(n.avgWin)}`}>{fmtPct(n.avgWin, true)}</td>
      <td className={`num ${tone(n.avgLoss)}`}>{fmtPct(n.avgLoss, true)}</td>
      <td className="num">{fmtFactor(n.profitFactor)}</td>
      <td className={`num ${tone(n.mean)}`}>{fmtPct(n.mean, true)}</td>
      <td className={`num ${tone(n.median)}`}>{fmtPct(n.median, true)}</td>
      <td className={`num ${tone(n.excess)}`}>{fmtPct(n.excess, true)}</td>
      <td className="num">{fmtBars(n.avgBars)}</td>
      <td className="num">{fmtRate(n.exits.stop)}</td>
      <td className="num">{fmtRate(n.exits.target)}</td>
      <td className="num">{fmtRate(n.exits.trail)}</td>
      <td className="num">{fmtRate(n.exits.time)}</td>
      <td className="bt-fill" />
    </>
  );
}

/** One group's row; a click lists its trades. */
function StrategyRow({ r, selected, onPick }: { r: StrategyStat; selected: boolean; onPick(r: StrategyStat): void }) {
  useThemeId();   // the bias colour comes from the theme
  const few = r.trades < FEW_SIGNALS;
  const classes = [few ? 'bt-few' : '', selected ? 'selected' : ''].filter(Boolean).join(' ');
  return (
    <tr tabIndex={0} className={classes || undefined} aria-selected={selected} onClick={() => onPick(r)} onKeyDown={e => { if (e.key === 'Enter') onPick(r); }}>
      <td className="scanner-pattern">{humanName(r.name)}{few && <span className="tag bt-few-tag">few signals</span>}</td>
      <td><span className={`badge status-${r.status}`}>{humanName(r.status)}</span></td>
      <td><span className="bias" style={{ color: biasColor(r.bias) }}><span className="bias-dot" style={{ background: biasColor(r.bias) }} />{humanName(r.bias)}</span></td>
      <NumberCells n={r} />
    </tr>
  );
}

/** One trade; a click opens its stock's daily chart on the signal. */
function TradeRow({ t, onOpen }: { t: StrategyTrade; onOpen(t: StrategyTrade): void }) {
  return (
    <tr tabIndex={0} onClick={() => onOpen(t)} onKeyDown={e => { if (e.key === 'Enter') onOpen(t); }}>
      <td className="date">{ymdToIso(t.signalDate)}</td>
      <td className="scanner-stock"><span className="scanner-code">{t.code}</span><span className="scanner-company" title={t.company}>{t.company}</span></td>
      <td className="num">{t.score.toFixed(2)}</td>
      <td className="date">{t.entryDate === null ? '—' : ymdToIso(t.entryDate)}</td>
      <td className="date">{t.exitDate === null ? '—' : ymdToIso(t.exitDate)}</td>
      <td className="num">{t.bars === null ? '—' : t.bars}</td>
      <td className={`num ${tone(t.ret)}`}>{fmtPct(t.ret, true)}</td>
      <td className={`num ${tone(t.excess)}`}>{fmtPct(t.excess, true)}</td>
      <td className={`bt-outcome outcome-${t.outcome}`}>{TRADE_OUTCOME_LABEL[t.outcome]}</td>
      <td className="bt-fill" />
    </tr>
  );
}

/**
 * The panel. A run is asked 300 ms after the last change of the filter or of a valid exit row, and at once when the panel is shown,
 * a build ends or the engine version changes. An invalid box asks nothing: the last numbers stay. While a run is in flight the table
 * keeps the last numbers, dimmed. A null answer (a newer run replaced it) and an answer to a request no longer shown are ignored.
 */
export function StrategyPanel({ filter, draft, onDraft, active, reloads, engineVersion, build, onOpen, onSectors }: Props) {
  const { rules, invalid } = useMemo(() => parseExitDraft(draft), [draft]);
  // The request as text: equal requests are equal strings, so retyping the same number asks nothing.
  const wanted = rules === null ? null : JSON.stringify({ filter, exit: rules } satisfies StrategyRequest);
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    if (wanted === null) return;
    const t = setTimeout(() => setAsked(wanted), ASK_DELAY_MS);
    return () => clearTimeout(t);
  }, [wanted]);
  const request = useMemo(() => (asked === null ? null : JSON.parse(asked) as StrategyRequest), [asked]);

  const [result, setResult] = useState<StrategyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [sort, setSort] = useState<StrategySort>(DEFAULT_STRATEGY_SORT);
  const [selected, setSelected] = useState<BacktestGroup | null>(null);
  // The trades with the request they answer, so a list for another row or rule is never shown as this one's.
  const [trades, setTrades] = useState<{ key: string; data: StrategyTrades } | null>(null);
  const [tradesError, setTradesError] = useState<{ key: string; text: string } | null>(null);

  const runKey = asked === null ? null : `${asked}|${reloads}|${engineVersion}`;
  const loadedRunKey = useRef<string | null>(null);
  useEffect(() => {
    if (!active || request === null || runKey === null || loadedRunKey.current === runKey) return;
    let live = true;   // an answer arriving after this effect is cleaned up answers a request or build no longer shown
    setRunning(true);
    api.runStrategy(request).then(
      r => {
        if (!live) return;
        setRunning(false);
        if (r === null) return;   // a newer run replaced this one in the worker
        loadedRunKey.current = runKey;
        setResult(r);
        setError(null);
        onSectors(r.sectors);
        // A run that no longer holds the selected row's group closes its list.
        setSelected(g => (g !== null && r.rows.some(x => groupKey(x) === groupKey(g)) ? g : null));
      },
      e => { if (live) { setRunning(false); setError(errorText(e)); } },
    );
    return () => { live = false; setRunning(false); };
    // `onSectors` is left out: it is the tab's state setter, stable, and never a reason to ask again.
  }, [active, request, runKey]);

  // The list is read for the selected row under the request, and again with the run, so it never lags the row it sits under.
  const listKey = selected === null || runKey === null ? null : `${groupKey(selected)}|${runKey}`;
  const loadedTradesKey = useRef<string | null>(null);
  useEffect(() => {
    if (!active || selected === null || request === null || listKey === null || loadedTradesKey.current === listKey) return;
    let live = true;
    api.listStrategyTrades(request, selected).then(
      data => {
        if (live && data !== null) {
          loadedTradesKey.current = listKey;
          setTrades({ key: listKey, data });
          setTradesError(null);
        }
      },
      e => { if (live) setTradesError({ key: listKey, text: errorText(e) }); },
    );
    return () => { live = false; };
  }, [active, request, selected, listKey]);

  const rows = useMemo(() => sortStrategy(result?.rows ?? [], sort), [result, sort]);
  const list = trades !== null && trades.key === listKey ? trades.data : null;
  const listError = tradesError !== null && tradesError.key === listKey ? tradesError.text : null;
  const empty = strategyEmpty(result, error);
  const leftOut = result === null ? null : leftOutLine(result.leftOut);
  const limit = list === null ? null : limitLine(list.total, list.rows.length);

  function sortBy(key: StrategySortKey, numeric: boolean) {
    setSort(s => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: numeric ? 'desc' : 'asc' }));
  }

  function pick(r: StrategyStat) {
    const g: BacktestGroup = { name: r.name, status: r.status, bias: r.bias };
    setSelected(s => (s !== null && groupKey(s) === groupKey(g) ? null : g));
  }

  function openTrade(t: StrategyTrade) {
    if (selected === null) return;
    onOpen({ code: t.code, tf: 'D', pending: { name: selected.name, startDate: t.startDate, endDate: t.endDate, offsets: null } });
  }

  return (
    <>
      <div className="filters bt-exit">
        <div className="filter-row">
          <Seg title="Stop" all={STOPS} value={draft.stop} label={s => STOP_LABELS[s]} onPick={stop => onDraft({ ...draft, stop })} />
          {draft.stop === 'percent' && <Box label="Stop percent" box="stopPct" unit="%" draft={draft} invalid={invalid} onDraft={onDraft} />}
          <Seg title="Target" all={TARGETS} value={draft.target} label={t => TARGET_LABELS[t]} onPick={target => onDraft({ ...draft, target })} />
          {draft.target === 'percent' && <Box label="Target percent" box="targetPct" unit="%" draft={draft} invalid={invalid} onDraft={onDraft} />}
          <Box title="Trailing %" label="Trailing percent" box="trail" placeholder="none" draft={draft} invalid={invalid} onDraft={onDraft} />
          <Box title="Hold (bars)" label="Hold in bars" box="hold" draft={draft} invalid={invalid} onDraft={onDraft} />
          <div className="filter-group">
            <span className="field-label">Fee preset</span>
            <select aria-label="Fee preset" data-testid="fee-preset" value={draft.preset}
              onChange={e => onDraft(applyFeePreset(draft, e.target.value as ExitDraft['preset']))}>
              {EXIT_PRESET_OPTIONS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </div>
          <Box title="Buy fee %" label="Buy fee percent" box="buyCost" unit="%" draft={draft} invalid={invalid}
            onDraft={onDraft} onChange={v => onDraft(setFeeSide(draft, 'buyCost', v))} />
          <Box title="Sell fee %" label="Sell fee percent" box="sellCost" unit="%" draft={draft} invalid={invalid}
            onDraft={onDraft} onChange={v => onDraft(setFeeSide(draft, 'sellCost', v))} />
          <div className="filter-group">
            <span className="field-label">IDX guards</span>
            <div className="chips" role="group" aria-label="IDX guards">
              <button type="button" className="chip" aria-pressed={draft.longOnly}
                onClick={() => onDraft(toggleExitGuard(draft, 'longOnly'))}>Long-only (IDX)</button>
              <button type="button" className="chip" aria-pressed={draft.respectLimits}
                onClick={() => onDraft(toggleExitGuard(draft, 'respectLimits'))}>ARA/ARB &amp; 0-vol lock</button>
            </div>
          </div>
        </div>
      </div>
      <div className="scanner-summary">
        <span data-testid="backtest-coverage">{coverageLine(result?.coverage ?? null, build)}</span>
        {running && <span className="bt-running" role="status">Running…</span>}
        <span className="scanner-summary-tip">Click a row to list its trades · click a column heading to sort</span>
      </div>
      <div className="scanner-scroll">
        {error !== null ? <p className="scanner-empty" role="alert">{error}</p> : <>
          <table className={running ? 'scanner-table bt-table bt-strategy bt-stale' : 'scanner-table bt-table bt-strategy'} data-testid="strategy-table">
            <thead>
              <tr>
                {STRATEGY_COLUMNS.map(c => {
                  const sorted = sort.key === c.key;
                  return (
                    <th key={c.key} className={c.numeric ? 'num' : undefined} title={c.title}
                      aria-sort={sorted ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                      <button type="button" className={sorted ? 'th-sort sorted' : 'th-sort'} onClick={() => sortBy(c.key, c.numeric === true)}>
                        {c.label}<span className="sort-arrow" aria-hidden="true">{sorted && sort.dir === 'asc' ? '▲' : '▼'}</span>
                      </button>
                    </th>
                  );
                })}
                <th className="bt-fill" />
              </tr>
            </thead>
            <tbody>
              {result !== null && result.total !== null && (
                <tr className="bt-total">
                  <td className="scanner-pattern" colSpan={3}>All patterns</td>
                  <NumberCells n={result.total} />
                </tr>
              )}
              {rows.map(r => {
                const key = groupKey(r);
                return <StrategyRow key={key} r={r} selected={selected !== null && groupKey(selected) === key} onPick={pick} />;
              })}
            </tbody>
          </table>
          {empty !== null && <p className="scanner-empty">{empty}</p>}
          {leftOut !== null && <p className="bt-leftout" data-testid="strategy-leftout">{leftOut}</p>}
        </>}
      </div>
      {selected !== null && (
        <section className="bt-occ" data-testid="strategy-trades" aria-label="Trades">
          <div className="bt-occ-head">
            <h3>{`${humanName(selected.name)} · ${humanName(selected.status)} · ${humanName(selected.bias)}`}</h3>
            {list !== null && <span>{`${list.total.toLocaleString('en-US')} trades`}</span>}
            {limit !== null && <span className="bt-limit">{limit}</span>}
            <span className="scanner-summary-tip">Click a trade to open its chart</span>
          </div>
          <div className="bt-occ-scroll">
            {listError !== null ? <p className="scanner-empty" role="alert">{listError}</p> : list === null ? <p className="scanner-empty">Loading…</p> : (
              <table className="scanner-table">
                <thead>
                  <tr>
                    <th>Date</th><th>Stock</th><th className="num">Score</th><th>Entry</th><th>Exit</th><th className="num">Bars</th>
                    <th className="num">Return</th><th className="num">vs IHSG</th><th>Outcome</th>
                    <th className="bt-fill" />
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((t, i) => <TradeRow key={`${t.code}:${t.signalDate}:${t.startDate}:${i}`} t={t} onOpen={openTrade} />)}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}
      <footer className="bt-foot">{strategyFooter(rules ?? request?.exit ?? { ...IDX_DEFAULT_EXIT_RULES, longOnly: draft.longOnly, respectLimits: draft.respectLimits })}</footer>
    </>
  );
}
