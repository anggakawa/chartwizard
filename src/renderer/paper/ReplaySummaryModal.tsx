// End-of-session performance summary modal shown after finishing a Bar Replay session.
import { useEffect } from 'react';
import { fmtPaperMoney, fmtSignedPct } from '../../shared/paper-sizing';
import { tradesToCsv } from '../../shared/paper-stats';
import { barLabel } from '../../shared/bar-time';
import { bareCode } from '../../shared/markets';
import { api } from '../api';
import { CloseIcon, DownloadIcon } from '../icons';
import type { ReplaySessionSummary } from './replay';

type Props = {
  summary: ReplaySessionSummary;
  onClose(): void;
};

export function ReplaySummaryModal({ summary, onClose }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const { stats, code, startTime, endTime, barsPlayed, buyAndHoldPct, trades } = summary;
  const netReturn = stats.equity - stats.startingBalance;
  const tone = netReturn > 0 ? 'up' : netReturn < 0 ? 'down' : '';
  const bhTone = buyAndHoldPct > 0 ? 'up' : buyAndHoldPct < 0 ? 'down' : '';
  const alphaPct = stats.totalReturnPct - buyAndHoldPct;
  const alphaTone = alphaPct > 0 ? 'up' : alphaPct < 0 ? 'down' : '';

  function exportCsv() {
    if (trades.length === 0) return;
    api.exportCsv(tradesToCsv(trades), `replay-${bareCode(code).toLowerCase()}.csv`).catch(() => {});
  }

  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div
        className="modal replay-summary-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="replay-summary-title"
        data-testid="replay-summary"
      >
        <div className="modal-head">
          <h2 id="replay-summary-title">
            Replay Summary · {bareCode(code)}
            <span className="replay-summary-sub">
              {barLabel(startTime)} → {barLabel(endTime)} ({barsPlayed} {barsPlayed === 1 ? 'bar' : 'bars'})
            </span>
          </h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><CloseIcon size={15} /></button>
        </div>

        <div className="replay-summary-body">
          <div className="replay-hero">
            <div className="replay-hero-main">
              <span className="replay-hero-lbl">Net P&amp;L</span>
              <div className="replay-hero-val">
                <b className={tone}>{fmtPaperMoney(netReturn, stats.currency, true)}</b>
                <span className={`replay-hero-pct ${tone}`}>{fmtSignedPct(stats.totalReturnPct)}</span>
              </div>
            </div>
            <div className="replay-hero-bench">
              <span className="replay-hero-lbl">Buy &amp; Hold</span>
              <b className={bhTone}>{fmtSignedPct(buyAndHoldPct)}</b>
              <span className={`replay-hero-alpha ${alphaTone}`}>
                {fmtSignedPct(alphaPct)} vs B&amp;H
              </span>
            </div>
          </div>

          <div className="replay-summary-grid">
            <div className="replay-stat">
              <span>Ending Equity</span>
              <b>{fmtPaperMoney(stats.equity, stats.currency)}</b>
            </div>
            <div className="replay-stat">
              <span>Closed Trades</span>
              <b>{stats.tradeCount}{stats.openCount > 0 ? ` (+${stats.openCount} open)` : ''}</b>
            </div>
            <div className="replay-stat">
              <span>Win Rate</span>
              <b>{stats.winRate !== null ? `${stats.winRate.toFixed(1)}%` : '—'}</b>
            </div>
            <div className="replay-stat">
              <span>Profit Factor</span>
              <b>
                {stats.profitFactor === null ? '—' : stats.profitFactor === Infinity ? '∞' : stats.profitFactor.toFixed(2)}
              </b>
            </div>
            <div className="replay-stat">
              <span>Max Drawdown</span>
              <b className={stats.maxDrawdownPct > 0 ? 'down' : ''}>
                {stats.maxDrawdownPct > 0 ? `−${stats.maxDrawdownPct.toFixed(2)}%` : '0.00%'}
              </b>
            </div>
            <div className="replay-stat">
              <span>Starting Balance</span>
              <b>{fmtPaperMoney(stats.startingBalance, stats.currency)}</b>
            </div>
          </div>

          <div className="replay-summary-foot">
            {trades.length > 0 && (
              <button type="button" className="btn" onClick={exportCsv}><DownloadIcon size={14} />Export CSV</button>
            )}
            <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
          </div>
        </div>
      </div>
    </div>
  );
}
