// Journal v2 insights: Leak Ledger, What-If Rule Lab and Weekly Review.
// Purely derived from the loaded book detail via shared pure helpers (no IPC, no clock).
import { useMemo, useState } from 'react';
import { bareCode } from '../../shared/markets';
import { fmtPaperMoney } from '../../shared/paper-sizing';
import { DEFAULT_RULE_LAB_RULES, buildLeakLedger, buildWeeklyReview, simulateRuleLab } from '../../shared/trading/journal-insights';
import type { JournalBookDetail } from '../../shared/trading/journal-types';
import type { LeakLedgerRow, RuleLabRules } from '../../shared/trading/journal-v2-types';
import { fmtJournalPct, fmtJournalR, formatJournalDate, slugifyChip, uniqueMistakeLabels } from './helpers';

function toneOf(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value === 0) return '';
  return value > 0 ? 'up' : 'down';
}

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

const MAX_TRADES_OPTIONS: readonly (number | null)[] = [null, 1, 2, 3, 5];
const LOSS_LIMIT_OPTIONS: readonly (number | null)[] = [null, 1, 2, 3];

function Fact({ label, value, tone = '', testId }: { label: string; value: string; tone?: string; testId?: string }) {
  return (
    <div className="journal-fact" data-testid={testId}>
      <dt>{label}</dt>
      <dd className={tone || undefined}>{value}</dd>
    </div>
  );
}

function LeakLedgerCard({ rows, currency }: { rows: readonly LeakLedgerRow[]; currency: JournalBookDetail['book']['currency'] }) {
  return (
    <section className="journal-card journal-insights-card" data-testid="journal-leak-ledger">
      <div className="journal-card-head">
        <div>
          <h2>Leak Ledger</h2>
          <span className="journal-card-sub">Mistakes ranked by P&amp;L impact</span>
        </div>
      </div>
      {rows.length === 0 ? (
        <div className="journal-empty journal-empty-sm">Tag mistakes in trade reviews to reveal leaks.</div>
      ) : (
        <ul className="journal-leak-list">
          {rows.map((leak, idx) => (
            <li key={leak.key} className="journal-leak-row" data-testid="journal-leak-row">
              <span className="journal-leak-rank" aria-hidden="true">{idx + 1}</span>
              <span className="journal-leak-main">
                <span className="journal-leak-label" title={leak.label}>{leak.label}</span>
                <span className="journal-leak-trades">{plural(leak.trades, 'trade')}</span>
              </span>
              <span className="journal-leak-figures">
                <span className={`journal-leak-pnl ${toneOf(leak.netPnl)}`}>{fmtPaperMoney(leak.netPnl, currency, true)}</span>
                <span className={`journal-leak-impact ${leak.impact > 0 ? 'down' : leak.impact < 0 ? 'up' : ''}`}>
                  Impact {fmtPaperMoney(leak.impact, currency)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RuleLabCard({
  detail, mistakeLabels,
}: {
  detail: JournalBookDetail;
  mistakeLabels: readonly string[];
}) {
  const currency = detail.book.currency;
  const [rules, setRules] = useState<RuleLabRules>(() => ({
    ...DEFAULT_RULE_LAB_RULES,
    skipMistakes: [],
  }));

  const result = useMemo(
    () => simulateRuleLab(detail.analytics.trades, rules, detail.book.startingBalance),
    [detail.analytics.trades, detail.book.startingBalance, rules],
  );
  const { baseline, simulated, skipped } = result;
  const deltaTone = toneOf(simulated.deltaNetPnl);

  const activeMistake = (label: string): boolean => (
    rules.skipMistakes.some(v => v.trim().toLowerCase() === label.toLowerCase())
  );

  function toggleMistake(label: string) {
    setRules(prev => {
      const key = label.toLowerCase();
      const on = prev.skipMistakes.some(v => v.trim().toLowerCase() === key);
      return {
        ...prev,
        skipMistakes: on
          ? prev.skipMistakes.filter(v => v.trim().toLowerCase() !== key)
          : [...prev.skipMistakes, label],
      };
    });
  }

  return (
    <section className="journal-card journal-insights-card journal-rule-lab" data-testid="journal-rule-lab">
      <div className="journal-card-head">
        <div>
          <h2>What-If Rule Lab</h2>
          <span className="journal-card-sub">Replay closed trades under stricter rules</span>
        </div>
      </div>

      <div className="journal-rule-controls">
        <label className="journal-field journal-rule-field">
          <span className="journal-field-label">Max trades / day</span>
          <select
            data-testid="journal-rule-max-trades"
            value={rules.maxTradesPerDay === null ? '' : String(rules.maxTradesPerDay)}
            onChange={e => setRules(prev => ({
              ...prev,
              maxTradesPerDay: e.target.value === '' ? null : Number(e.target.value),
            }))}
          >
            {MAX_TRADES_OPTIONS.map(opt => (
              <option key={opt === null ? 'off' : String(opt)} value={opt === null ? '' : String(opt)}>
                {opt === null ? 'Off' : String(opt)}
              </option>
            ))}
          </select>
        </label>

        <label className="journal-field journal-rule-field">
          <span className="journal-field-label">Daily loss limit</span>
          <select
            data-testid="journal-rule-loss-limit"
            value={rules.dailyLossLimitR === null ? '' : String(rules.dailyLossLimitR)}
            onChange={e => setRules(prev => ({
              ...prev,
              dailyLossLimitR: e.target.value === '' ? null : Number(e.target.value),
            }))}
          >
            {LOSS_LIMIT_OPTIONS.map(opt => (
              <option key={opt === null ? 'off' : String(opt)} value={opt === null ? '' : String(opt)}>
                {opt === null ? 'Off' : `${opt}R`}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="journal-field">
        <span className="journal-field-label">Skip trades tagged with mistakes</span>
        {mistakeLabels.length === 0 ? (
          <span className="journal-muted journal-insights-note">No mistake tags on these trades yet.</span>
        ) : (
          <div className="journal-chips" role="group" aria-label="Skip mistakes">
            {mistakeLabels.map(label => {
              const active = activeMistake(label);
              return (
                <button
                  key={`${label.toLowerCase()}`}
                  type="button"
                  className={`journal-chip${active ? ' is-on' : ''}`}
                  data-testid={`journal-rule-mistake-${slugifyChip(label)}`}
                  aria-pressed={active}
                  onClick={() => toggleMistake(label)}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="journal-rule-summary">
        <div className="journal-rule-delta">
          <span className="journal-kpi-label">Delta net P&amp;L</span>
          <b className={`journal-rule-delta-value ${deltaTone}`} data-testid="journal-rule-delta">
            {fmtPaperMoney(simulated.deltaNetPnl, currency, true)}
          </b>
          <span className="journal-kpi-help">
            {simulated.kept} kept · {simulated.skipped} skipped
          </span>
        </div>
        <div className="journal-table-wrap">
          <table className="journal-table journal-rule-table">
            <thead>
              <tr>
                <th>Metric</th>
                <th className="num">Baseline</th>
                <th className="num">Simulated</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Net P&amp;L</td>
                <td className={`num ${toneOf(baseline.netPnl)}`} data-testid="journal-rule-baseline-net">
                  {fmtPaperMoney(baseline.netPnl, currency, true)}
                </td>
                <td className={`num ${toneOf(simulated.netPnl)}`} data-testid="journal-rule-simulated-net">
                  {fmtPaperMoney(simulated.netPnl, currency, true)}
                </td>
              </tr>
              <tr>
                <td>Trades</td>
                <td className="num" data-testid="journal-rule-baseline-trades">{baseline.trades}</td>
                <td className="num" data-testid="journal-rule-simulated-trades">
                  {simulated.trades} kept / {simulated.skipped} skipped
                </td>
              </tr>
              <tr>
                <td>Win rate</td>
                <td className="num">{fmtJournalPct(baseline.winRate, 1)}</td>
                <td className="num">{fmtJournalPct(simulated.winRate, 1)}</td>
              </tr>
              <tr>
                <td>Avg R</td>
                <td className={`num ${toneOf(baseline.avgR)}`}>{fmtJournalR(baseline.avgR)}</td>
                <td className={`num ${toneOf(simulated.avgR)}`}>{fmtJournalR(simulated.avgR)}</td>
              </tr>
              <tr>
                <td>Max drawdown</td>
                <td className={`num ${baseline.maxDrawdownPct > 0 ? 'down' : ''}`}>{fmtJournalPct(baseline.maxDrawdownPct, 1)}</td>
                <td className={`num ${simulated.maxDrawdownPct > 0 ? 'down' : ''}`}>{fmtJournalPct(simulated.maxDrawdownPct, 1)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {skipped.length > 0 && (
        <div className="journal-rule-skipped" data-testid="journal-rule-skipped">
          <span className="journal-field-label">
            Skipped {plural(simulated.skipped, 'trade')}{skipped.length > 5 ? ` (showing first 5 of ${skipped.length})` : ''}
          </span>
          <ul className="journal-rule-skipped-list">
            {skipped.slice(0, 5).map(s => (
              <li key={s.tradeId} className="journal-rule-skipped-row" data-testid="journal-rule-skipped-item">
                <b>{bareCode(s.code)}</b>
                <span>{s.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="journal-insights-note">Simulation skips trades; it is not a prediction.</p>
    </section>
  );
}

export function JournalInsights({ detail }: { detail: JournalBookDetail }) {
  const { analytics } = detail;
  const currency = detail.book.currency;
  const leaks = useMemo(() => buildLeakLedger(analytics.trades).slice(0, 5), [analytics.trades]);
  const mistakeLabels = useMemo(() => uniqueMistakeLabels(analytics.trades), [analytics.trades]);
  const weekly = useMemo(
    () => buildWeeklyReview(analytics.trades, detail.asOfDate),
    [analytics.trades, detail.asOfDate],
  );

  const bestText = weekly.bestTrade === null
    ? '—'
    : `${bareCode(weekly.bestTrade.code)} · ${fmtPaperMoney(weekly.bestTrade.netPnl, currency, true)}`;
  const worstText = weekly.worstTrade === null
    ? '—'
    : `${bareCode(weekly.worstTrade.code)} · ${fmtPaperMoney(weekly.worstTrade.netPnl, currency, true)}`;

  return (
    <div className="journal-insights-grid" data-testid="journal-insights">
      <LeakLedgerCard rows={leaks} currency={currency} />

      <RuleLabCard detail={detail} mistakeLabels={mistakeLabels} />

      <section className="journal-card journal-insights-card journal-weekly-review" data-testid="journal-weekly-review">
        <div className="journal-card-head">
          <div>
            <h2>Weekly Review</h2>
            <span className="journal-card-sub" data-testid="journal-weekly-window">
              {formatJournalDate(weekly.fromDate)} – {formatJournalDate(weekly.toDate)}
            </span>
          </div>
        </div>
        <dl className="journal-facts journal-weekly-facts">
          <Fact label="Trades" value={String(weekly.trades)} testId="journal-weekly-trades" />
          <Fact
            label="Net P&L"
            value={fmtPaperMoney(weekly.netPnl, currency, true)}
            tone={toneOf(weekly.netPnl)}
            testId="journal-weekly-net"
          />
          <Fact label="Win rate" value={fmtJournalPct(weekly.winRate, 1)} />
          <Fact label="Avg R" value={fmtJournalR(weekly.avgR)} tone={toneOf(weekly.avgR)} />
          <Fact label="Best trade" value={bestText} tone={toneOf(weekly.bestTrade?.netPnl)} testId="journal-weekly-best" />
          <Fact label="Worst trade" value={worstText} tone={toneOf(weekly.worstTrade?.netPnl)} testId="journal-weekly-worst" />
          <Fact label="Top leak" value={weekly.topLeak === null ? '—' : weekly.topLeak.label} testId="journal-weekly-leak" />
          <Fact label="Unreviewed" value={String(weekly.unreviewedCount)} testId="journal-weekly-unreviewed" />
        </dl>
        <div className="journal-weekly-experiment">
          <span className="journal-weekly-experiment-label">Try next week</span>
          <p className="journal-weekly-suggestion" data-testid="journal-weekly-suggestion">{weekly.suggestion}</p>
        </div>
      </section>
    </div>
  );
}
