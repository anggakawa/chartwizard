// The Backtest tab: how every pattern has performed on IDX under seven filters, one sortable row per pattern, status and bias,
// and the past signals of the selected row, each opening its stock's daily chart on the signal. A switch reads the same signals two
// ways: at a fixed horizon (this file) or as trades under exit rules (StrategyPanel). Pro only; without it the tab shows one
// upgrade prompt and reads nothing.
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  BACKTEST_KINDS, BACKTEST_PERIODS, DEFAULT_BACKTEST_FILTER, FEW_SIGNALS, HORIZONS, recordKey,
  type BacktestFilter, type BacktestGroup, type BacktestKind, type BacktestOccurrence, type BacktestOccurrences, type BacktestPeriod,
  type BacktestStat, type BacktestStats, type Horizon,
} from '../../shared/backtest';
import type { AppStatus } from '../../shared/ipc';
import { isProState } from '../../shared/license';
import type { StrategyFilter } from '../../shared/strategy';
import { api } from '../api';
import { LockedPanel } from '../LockedPanel';
import { biasColor } from '../chart/theme';
import { useThemeId } from '../chart/useTheme';
import type { PendingHit } from '../chart/state';
import { errorText, humanName, ymdToIso } from '../format';
import { RP_BN, parseMinAvgValue } from '../scanner/filter';
import { Seg } from './Seg';
import { StrategyPanel } from './StrategyPanel';
import { DEFAULT_EXIT_DRAFT, type ExitDraft } from './strategy-view';
import {
  DEFAULT_STAT_SORT, OUTCOME_LABEL, TEXT_STAT_KEYS, coverageLine, fmtPct, fmtRate, limitLine, parseMinScore, sortStats, type StatSort, type StatSortKey,
} from './view';
import '../scanner/scanner.css';
import './backtest.css';

type Props = { status: AppStatus | null; active: boolean; onOpen(r: { code: string; tf: 'D'; pending: PendingHit }): void; onUnlock?: () => void };

/** How the signals are read: the return at a fixed horizon, or as trades under exit rules. */
type Mode = 'fixed' | 'exit';
const MODES: readonly Mode[] = ['fixed', 'exit'];
const MODE_LABELS: Record<Mode, string> = { fixed: 'Fixed horizon', exit: 'Exit rules' };
const KIND_LABELS: Record<BacktestKind, string> = { classic: 'Classic', candle: 'Candles', divergence: 'Divergences' };
const HORIZON_LABELS: Record<Horizon, string> = { 5: '5 days', 10: '10 days', 20: '20 days' };
const PERIOD_LABELS: Record<BacktestPeriod, string> = { all: 'All', '5y': '5 years', '3y': '3 years', '1y': '1 year' };
const BIASES: readonly BacktestFilter['bias'][] = ['all', 'bullish', 'bearish'];
const BIAS_LABELS: Record<BacktestFilter['bias'], string> = { all: 'All', bullish: 'Bullish', bearish: 'Bearish' };
const AVG_VALUE_TITLE = 'Average daily traded value over the last 20 days';
const AVG_VALUE_HINT = 'Enter a number of billions (Rp bn)';
const SCORE_HINT = 'Enter a number from 0 to 1';
const IDLE_BUILD: AppStatus['backtest'] = { running: false, done: 0, total: 0 };
/** How long a filter box waits after the last keystroke before it changes the filter. */
const TYPING_DELAY_MS = 300;
const FOOTER = "Entry at the next day's open. No fees or slippage. Delisted stocks are not included. Past results do not predict future ones.";
const PRO_RESEARCH_INSTALLING = 'Installing Pro Research…';
const PRO_RESEARCH_FAILED = 'Pro Research could not be installed. It will try again.';
const PRO_RESEARCH_OFFLINE = 'Pro Research downloads when you are online.';

/** What the tab says while the paid engine installs, or null when there is nothing to say: idle, absent or installed. */
function installText(install: AppStatus['proResearchInstall']): string | null {
  if (install === undefined || install.state === 'idle') return null;
  if (install.state === 'installing') return PRO_RESEARCH_INSTALLING;
  if (install.state === 'offline') return PRO_RESEARCH_OFFLINE;
  return install.message ?? PRO_RESEARCH_FAILED;
}

/** The stats table's columns, in order. */
const COLUMNS: { label: string; key: StatSortKey; numeric?: boolean; title?: string }[] = [
  { label: 'Pattern', key: 'name' }, { label: 'Status', key: 'status' }, { label: 'Bias', key: 'bias' },
  { label: 'Signals', key: 'signals', numeric: true },
  { label: 'Win', key: 'winRate', numeric: true, title: 'Share of signals that moved the way the pattern points by the horizon' },
  { label: 'Median', key: 'median', numeric: true }, { label: 'Average', key: 'mean', numeric: true },
  { label: 'vs IHSG', key: 'excess', numeric: true, title: 'Median return over the index across the same days' },
  { label: 'Target', key: 'targetRate', numeric: true, title: 'Share of raced signals that reached their target first' },
  { label: 'Invalidated', key: 'invalidatedRate', numeric: true, title: 'Share of raced signals that hit their invalidation first' },
];

const groupKey = (g: BacktestGroup): string => recordKey(g.name, g.status, g.bias);
/** `up` or `down` for a return's colour, none for zero or null. */
const tone = (x: number | null): string => (x === null || x === 0 ? '' : x > 0 ? 'up' : 'down');

/** One row of the stats table. */
function StatRow({ r, selected, onPick }: { r: BacktestStat; selected: boolean; onPick(r: BacktestStat): void }) {
  useThemeId();   // the bias colour comes from the theme
  const few = r.signals < FEW_SIGNALS;
  const classes = [few ? 'bt-few' : '', selected ? 'selected' : ''].filter(Boolean).join(' ');
  return (
    <tr tabIndex={0} className={classes || undefined} aria-selected={selected} onClick={() => onPick(r)} onKeyDown={e => { if (e.key === 'Enter') onPick(r); }}>
      <td className="scanner-pattern">{humanName(r.name)}{few && <span className="tag bt-few-tag">few signals</span>}</td>
      <td><span className={`badge status-${r.status}`}>{humanName(r.status)}</span></td>
      <td><span className="bias" style={{ color: biasColor(r.bias) }}><span className="bias-dot" style={{ background: biasColor(r.bias) }} />{humanName(r.bias)}</span></td>
      <td className="num">{r.signals.toLocaleString('en-US')}</td>
      <td className="num">{fmtRate(r.winRate)}</td>
      <td className={`num ${tone(r.median)}`}>{fmtPct(r.median, true)}</td>
      <td className={`num ${tone(r.mean)}`}>{fmtPct(r.mean, true)}</td>
      <td className={`num ${tone(r.excess)}`}>{fmtPct(r.excess, true)}</td>
      <td className="num">{fmtRate(r.targetRate)}</td>
      <td className="num">{fmtRate(r.invalidatedRate)}</td>
      <td className="bt-fill" />
    </tr>
  );
}

/** One past signal; a click opens its stock's daily chart on it. */
function OccurrenceRow({ o, onOpen }: { o: BacktestOccurrence; onOpen(o: BacktestOccurrence): void }) {
  return (
    <tr tabIndex={0} onClick={() => onOpen(o)} onKeyDown={e => { if (e.key === 'Enter') onOpen(o); }}>
      <td className="date">{ymdToIso(o.signalDate)}</td>
      <td className="scanner-stock"><span className="scanner-code">{o.code}</span><span className="scanner-company" title={o.company}>{o.company}</span></td>
      <td className="num">{o.score.toFixed(2)}</td>
      <td className={`num ${tone(o.ret)}`}>{fmtPct(o.ret, true)}</td>
      <td className={`num ${tone(o.excess)}`}>{fmtPct(o.excess, true)}</td>
      <td className={`bt-outcome outcome-${o.outcome}`}>{OUTCOME_LABEL[o.outcome]}</td>
      <td className="bt-fill" />
    </tr>
  );
}

/**
 * The Backtest tab. `status` gives the build's progress and the engine version (a change of either reloads the stats); `active` is
 * whether the tab is shown, and the stats and the list are read only then; `onOpen` opens a past signal's daily chart.
 * The method and the exit row live here, so they survive switching methods and tabs for the session; they are not saved.
 */
export const BacktestTab = memo(function BacktestTab({ status, active, onOpen, onUnlock }: Props) {
  const proResearch = status?.proResearch ?? isProState(status?.license.state ?? 'none');
  const [mode, setMode] = useState<Mode>('fixed');
  const [draft, setDraft] = useState<ExitDraft>(DEFAULT_EXIT_DRAFT);
  // The sectors a strategy run answered with: under Exit rules no stats are read, so the sector box lists these.
  const [strategySectors, setStrategySectors] = useState<string[] | null>(null);
  const [filter, setFilter] = useState<BacktestFilter>(DEFAULT_BACKTEST_FILTER);
  // The boxes keep what was typed (it may be half a number); the filter keeps the last valid value.
  const [avgText, setAvgText] = useState(() => String(DEFAULT_BACKTEST_FILTER.minAvgValue / RP_BN));
  const [scoreText, setScoreText] = useState(() => String(DEFAULT_BACKTEST_FILTER.minScore));
  const [sort, setSort] = useState<StatSort>(DEFAULT_STAT_SORT);
  const [selected, setSelected] = useState<BacktestGroup | null>(null);
  const [stats, setStats] = useState<BacktestStats | null>(null);
  const [statsError, setStatsError] = useState<string | null>(null);
  // The occurrences with the request they answer, so a list for another row or filter is never shown as this one's.
  const [occ, setOcc] = useState<{ request: string; data: BacktestOccurrences } | null>(null);
  const [occError, setOccError] = useState<{ request: string; text: string } | null>(null);

  const build = status?.backtest ?? IDLE_BUILD;
  const engineVersion = status?.engineVersion ?? null;
  // Bumped when a build ends, so a user watching a first build sees it fill. The reads run only while the tab is shown: a build
  // that ends or an engine change while it is hidden is read when it is shown again (showing it reruns them).
  const [reloads, setReloads] = useState(0);
  const wasRunning = useRef(build.running);
  useEffect(() => {
    if (wasRunning.current && !build.running) setReloads(n => n + 1);
    wasRunning.current = build.running;
  }, [build.running]);

  // The two boxes change the filter 300 ms after the last keystroke, so typing a number reads the stats once, not once per digit.
  useEffect(() => {
    const value = parseMinAvgValue(avgText);
    if (value === null) return;
    const t = setTimeout(() => setFilter(f => (f.minAvgValue === value ? f : { ...f, minAvgValue: value })), TYPING_DELAY_MS);
    return () => clearTimeout(t);
  }, [avgText]);
  useEffect(() => {
    const value = parseMinScore(scoreText);
    if (value === null) return;
    const t = setTimeout(() => setFilter(f => (f.minScore === value ? f : { ...f, minScore: value })), TYPING_DELAY_MS);
    return () => clearTimeout(t);
  }, [scoreText]);

  // The fixed-horizon reads run only under Fixed horizon: under Exit rules the panel asks its own run.
  // Skip re-fetching when switching back to the tab if filter, reloads, and engineVersion are unchanged.
  const fixed = active && mode === 'fixed';
  const statsKey = `${JSON.stringify(filter)}|${reloads}|${engineVersion}|${proResearch ? 1 : 0}`;
  const loadedStatsKey = useRef<string | null>(null);
  useEffect(() => {
    if (!fixed || !proResearch || loadedStatsKey.current === statsKey) return;
    let live = true;   // a response arriving after this effect is cleaned up answers a filter or build no longer shown
    api.getBacktestStats(filter).then(
      s => {
        if (!live) return;
        loadedStatsKey.current = statsKey;
        setStats(s);
        setStatsError(null);
        // A filter that leaves out the selected row's group closes its list.
        setSelected(g => (g !== null && s.rows.some(r => groupKey(r) === groupKey(g)) ? g : null));
      },
      e => { if (live) setStatsError(errorText(e)); },
    );
    return () => { live = false; };
  }, [fixed, proResearch, filter, statsKey]);

  // The list is read for the selected row under the filter, and again with the stats, so it never lags the row it sits under.
  const request = selected === null ? null : `${groupKey(selected)}|${statsKey}`;
  const loadedOccKey = useRef<string | null>(null);
  useEffect(() => {
    if (!fixed || !proResearch || selected === null || request === null || loadedOccKey.current === request) return;
    let live = true;   // as above: only the latest request's list is shown
    api.listBacktestSignals(filter, selected).then(
      data => {
        if (live) {
          loadedOccKey.current = request;
          setOcc({ request, data });
          setOccError(null);
        }
      },
      e => { if (live) setOccError({ request, text: errorText(e) }); },
    );
    return () => { live = false; };
  }, [fixed, proResearch, filter, selected, request]);

  // The strategy's filter is the tab's without the horizon, and changes only when one of its own fields does.
  const { kind, period, bias, minAvgValue, minScore, sector } = filter;
  const strategyFilter = useMemo<StrategyFilter>(() => ({ kind, period, bias, minAvgValue, minScore, sector }), [kind, period, bias, minAvgValue, minScore, sector]);

  const rows = useMemo(() => sortStats(stats?.rows ?? [], sort), [stats, sort]);
  const occurrences = occ !== null && occ.request === request ? occ.data : null;
  const occurrenceError = occError !== null && occError.request === request ? occError.text : null;

  function sortBy(key: StatSortKey) {
    setSort(s => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: TEXT_STAT_KEYS.includes(key) ? 'asc' : 'desc' }));
  }

  function pick(r: BacktestStat) {
    const g: BacktestGroup = { name: r.name, status: r.status, bias: r.bias };
    setSelected(s => (s !== null && groupKey(s) === groupKey(g) ? null : g));
  }

  function openOccurrence(o: BacktestOccurrence) {
    if (selected === null) return;
    onOpen({ code: o.code, tf: 'D', pending: { name: selected.name, startDate: o.startDate, endDate: o.endDate, offsets: null } });
  }

  const avgInvalid = parseMinAvgValue(avgText) === null;
  const scoreInvalid = parseMinScore(scoreText) === null;

  const sectors = (mode === 'exit' ? strategySectors : null) ?? stats?.sectors ?? [];
  // A sector picked earlier stays listed even if the latest answer lacks it, so the box never shows another one.
  const sectorOptions = filter.sector !== null && !sectors.includes(filter.sector) ? [filter.sector, ...sectors] : sectors;
  const empty = stats === null ? (statsError === null ? 'Loading…' : null) : rows.length === 0 ? 'No past signals match the filters.' : null;
  const limit = occurrences === null ? null : limitLine(occurrences.total, occurrences.rows.length);

  // Without Pro Research there is nothing to read: the whole tab is the upgrade prompt, and no stats call is made.
  // While the engine installs (or its install failed or waits for a connection) that state takes the prompt's place.
  if (!proResearch) {
    const message = installText(status?.proResearchInstall);
    return (
      <div className="scanner-tab backtest-tab">
        {message === null ? (
          <LockedPanel
            title="Backtest (Pro Research)"
            text="See how every pattern performed historically: win rates, returns and target hits across years of IDX history."
            onUnlock={() => onUnlock?.()}
          />
        ) : (
          <div className="locked-panel" data-testid="pro-research-install" role="status">
            <p>{message}</p>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="scanner-tab backtest-tab">
      <div className="filters">
        <div className="filter-row">
          <Seg title="Method" all={MODES} value={mode} label={m => MODE_LABELS[m]} onPick={m => setMode(m)} testId="backtest-method" />
          <Seg title="Kind" all={BACKTEST_KINDS} value={filter.kind} label={k => KIND_LABELS[k]} onPick={kind => setFilter(f => ({ ...f, kind }))} />
          {mode === 'fixed' && <Seg title="Horizon" all={HORIZONS} value={filter.horizon} label={h => HORIZON_LABELS[h]} onPick={horizon => setFilter(f => ({ ...f, horizon }))} />}
          <Seg title="Period" all={BACKTEST_PERIODS} value={filter.period} label={p => PERIOD_LABELS[p]} onPick={period => setFilter(f => ({ ...f, period }))} />
          <Seg title="Bias" all={BIASES} value={filter.bias} label={b => BIAS_LABELS[b]} onPick={bias => setFilter(f => ({ ...f, bias }))} />
        </div>
        <div className="filter-row">
          {/* Text, not type=number, for both boxes: a number box reports half-typed or invalid input as empty, which would read as no floor. */}
          <div className="filter-group scanner-avg">
            <span className="field-label" title={AVG_VALUE_TITLE}>Avg value 20d ≥</span>
            <span className="input-affix">
              <span>Rp</span>
              <input type="text" inputMode="decimal" aria-label="Min. avg. traded value (Rp bn)" aria-invalid={avgInvalid} value={avgText}
                placeholder="any" onChange={e => setAvgText(e.target.value)} />
              <span>bn</span>
            </span>
            {avgInvalid && <span className="scanner-hint" role="status">{AVG_VALUE_HINT}</span>}
          </div>
          <div className="filter-group bt-score">
            <span className="field-label">Min score</span>
            <span className="input-affix">
              <input type="text" inputMode="decimal" aria-label="Min score" aria-invalid={scoreInvalid} value={scoreText}
                placeholder="any" onChange={e => setScoreText(e.target.value)} />
            </span>
            {scoreInvalid && <span className="scanner-hint" role="status">{SCORE_HINT}</span>}
          </div>
          <div className="filter-group">
            <span className="field-label">Sector</span>
            <select value={filter.sector ?? ''} aria-label="Sector" onChange={e => { const v = e.target.value; setFilter(f => ({ ...f, sector: v === '' ? null : v })); }}>
              <option value="">All sectors</option>
              {sectorOptions.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>
        </div>
      </div>
      {mode === 'exit' ? (
        <StrategyPanel filter={strategyFilter} draft={draft} onDraft={setDraft} active={active} reloads={reloads} engineVersion={engineVersion}
          build={build} onOpen={onOpen} onSectors={setStrategySectors} />
      ) : <>
      <div className="scanner-summary">
        <span data-testid="backtest-coverage">{coverageLine(stats?.coverage ?? null, build)}</span>
        <span className="scanner-summary-tip">Click a row to list its past signals · click a column heading to sort</span>
      </div>
      <div className="scanner-scroll">
        {statsError !== null ? <p className="scanner-empty" role="alert">{statsError}</p> : <>
          <table className="scanner-table bt-table" data-testid="backtest-table">
            <thead>
              <tr>
                {COLUMNS.map(c => {
                  const sorted = sort.key === c.key;
                  return (
                    <th key={c.key} className={c.numeric ? 'num' : undefined} title={c.title}
                      aria-sort={sorted ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                      <button type="button" className={sorted ? 'th-sort sorted' : 'th-sort'} onClick={() => sortBy(c.key)}>
                        {c.label}<span className="sort-arrow" aria-hidden="true">{sorted && sort.dir === 'asc' ? '▲' : '▼'}</span>
                      </button>
                    </th>
                  );
                })}
                <th className="bt-fill" />
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const key = groupKey(r);
                return <StatRow key={key} r={r} selected={selected !== null && groupKey(selected) === key} onPick={pick} />;
              })}
            </tbody>
          </table>
          {empty !== null && <p className="scanner-empty">{empty}</p>}
        </>}
      </div>
      {selected !== null && (
        <section className="bt-occ" data-testid="backtest-occurrences" aria-label="Past signals">
          <div className="bt-occ-head">
            <h3>{`${humanName(selected.name)} · ${humanName(selected.status)} · ${humanName(selected.bias)}`}</h3>
            {occurrences !== null && <span>{`${occurrences.total.toLocaleString('en-US')} past signals`}</span>}
            {limit !== null && <span className="bt-limit">{limit}</span>}
            <span className="scanner-summary-tip">Click a signal to open its chart</span>
          </div>
          <div className="bt-occ-scroll">
            {occurrenceError !== null ? <p className="scanner-empty" role="alert">{occurrenceError}</p> : occurrences === null ? <p className="scanner-empty">Loading…</p> : (
              <table className="scanner-table">
                <thead>
                  <tr>
                    <th>Date</th><th>Stock</th><th className="num">Score</th><th className="num">Return</th><th className="num">vs IHSG</th><th>Outcome</th>
                    <th className="bt-fill" />
                  </tr>
                </thead>
                <tbody>
                  {occurrences.rows.map(o => <OccurrenceRow key={`${o.code}:${o.signalDate}:${o.startDate}`} o={o} onOpen={openOccurrence} />)}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}
      <footer className="bt-foot">{FOOTER}</footer>
      </>}
    </div>
  );
});
