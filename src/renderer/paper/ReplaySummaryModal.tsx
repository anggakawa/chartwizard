// End-of-session performance summary modal shown after finishing a Bar Replay session.
import { useEffect, useMemo, useState } from 'react';
import { fmtPaperMoney, fmtPaperQtyLong, fmtSignedPct } from '../../shared/paper-sizing';
import {
  MISTAKE_TAG_PRESETS, SETUP_TAG_PRESETS, tagBreakdown, tradesToCsv,
} from '../../shared/paper-stats';
import { MAX_TRADE_TAG_LEN, MAX_TRADE_TAGS, type PaperTrade } from '../../shared/paper';
import { barLabel } from '../../shared/bar-time';
import { bareCode } from '../../shared/markets';
import { api } from '../api';
import { CloseIcon, DownloadIcon } from '../icons';
import type { ReplaySessionSummary } from './replay';
import { ReplayEquityChart } from './ReplayEquityChart';

type Props = {
  summary: ReplaySessionSummary;
  onUpdateTradeJournal?(tradeId: string, patch: { tags?: string[]; note?: string }): Promise<void>;
  onClose(): void;
};

export function ReplaySummaryModal({ summary, onUpdateTradeJournal, onClose }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const { stats, code, startTime, endTime, barsPlayed, buyAndHoldPct } = summary;
  const [trades, setTrades] = useState<PaperTrade[]>(() => summary.trades);
  const [tradesOpen, setTradesOpen] = useState(false);
  const [editing, setEditing] = useState<{ id: string; tags: string[]; note: string; custom: string } | null>(null);

  useEffect(() => {
    setTrades(summary.trades);
    setEditing(null);
  }, [summary]);

  const tagStats = useMemo(() => tagBreakdown(trades), [trades]);
  const netReturn = stats.equity - stats.startingBalance;
  const tone = netReturn > 0 ? 'up' : netReturn < 0 ? 'down' : '';
  const bhTone = buyAndHoldPct > 0 ? 'up' : buyAndHoldPct < 0 ? 'down' : '';
  const alphaPct = stats.totalReturnPct - buyAndHoldPct;
  const alphaTone = alphaPct > 0 ? 'up' : alphaPct < 0 ? 'down' : '';
  const expectancy = stats.tradeCount > 0 ? stats.realizedPnl / stats.tradeCount : null;
  const totalFees = summary.totalFees ?? trades.reduce((sum, t) => sum + t.fees, 0);

  function exportCsv() {
    if (trades.length === 0) return;
    api.exportCsv(tradesToCsv(trades), `replay-${bareCode(code).toLowerCase()}.csv`).catch(() => {});
  }

  function toggleTag(tag: string) {
    setEditing(prev => {
      if (!prev) return prev;
      if (prev.tags.includes(tag)) return { ...prev, tags: prev.tags.filter(t => t !== tag) };
      if (prev.tags.length >= MAX_TRADE_TAGS) return prev;
      return { ...prev, tags: [...prev.tags, tag] };
    });
  }

  function addCustomTag() {
    setEditing(prev => {
      if (!prev) return prev;
      const tag = prev.custom.trim().slice(0, MAX_TRADE_TAG_LEN);
      if (tag === '') return prev;
      const tags = prev.tags.includes(tag) || prev.tags.length >= MAX_TRADE_TAGS ? prev.tags : [...prev.tags, tag];
      return { ...prev, tags, custom: '' };
    });
  }

  function saveEdit(tradeId: string) {
    if (!editing || editing.id !== tradeId) return;
    const patch = { tags: editing.tags, note: editing.note };
    setTrades(prev => prev.map(t => (t.id === tradeId ? { ...t, tags: [...editing.tags], note: editing.note } : t)));
    void onUpdateTradeJournal?.(tradeId, patch);
    setEditing(null);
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

          <ReplayEquityChart points={summary.equityCurve ?? []} currency={stats.currency} />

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
            <div className="replay-stat">
              <span>Total Fees Paid</span>
              <b>{fmtPaperMoney(totalFees, stats.currency)}</b>
              {stats.currency === 'IDR' && <small className="replay-stat-sub">IDX commission + PPh Final</small>}
            </div>
            <div className="replay-stat">
              <span>Expectancy (Avg Trade)</span>
              <b className={(expectancy ?? 0) > 0 ? 'up' : (expectancy ?? 0) < 0 ? 'down' : ''}>
                {expectancy === null ? '—' : fmtPaperMoney(expectancy, stats.currency, true)}
              </b>
            </div>
          </div>

          {tagStats.length > 0 && (
            <div className="replay-tag-breakdown" data-testid="replay-tag-breakdown">
              <div className="replay-section-title">Setup &amp; Mistake Tag Breakdown</div>
              <table className="replay-tag-table">
                <thead>
                  <tr><th>Tag</th><th>Trades</th><th>Win %</th><th>Avg Ret</th><th>Net P&amp;L</th></tr>
                </thead>
                <tbody>
                  {tagStats.map(s => (
                    <tr key={s.tag}>
                      <td><span className="op-tag-pill">{s.tag}</span></td>
                      <td>{s.trades}</td>
                      <td>{s.winRate.toFixed(0)}%</td>
                      <td className={s.avgReturnPct > 0 ? 'up' : s.avgReturnPct < 0 ? 'down' : ''}>{fmtSignedPct(s.avgReturnPct)}</td>
                      <td className={s.netPnl > 0 ? 'up' : s.netPnl < 0 ? 'down' : ''}>{fmtPaperMoney(s.netPnl, stats.currency, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {trades.length > 0 && (
            <div className="replay-trades-section">
              <button
                type="button"
                className="replay-trades-toggle"
                data-testid="replay-trades-toggle"
                aria-expanded={tradesOpen}
                onClick={() => setTradesOpen(o => !o)}
              >
                <span>{tradesOpen ? '▾' : '▸'} Closed Trades ({trades.length})</span>
                <span className="replay-trades-hint">Inline tags &amp; note</span>
              </button>
              {tradesOpen && (
                <div className="replay-trades-list">
                  {trades.map(t => {
                    const cls = t.netPnl > 0 ? 'up' : t.netPnl < 0 ? 'down' : '';
                    const isEditing = editing?.id === t.id;
                    return (
                      <div key={t.id} className="replay-trade-card" data-testid={`replay-trade-${t.id}`}>
                        <div className="replay-trade-row">
                          <b>{t.side === 'long' ? 'Long' : 'Short'} {fmtPaperQtyLong(t.qty, t.code)}</b>
                          <span className={cls}>
                            {fmtPaperMoney(t.netPnl, stats.currency, true)} ({fmtSignedPct(t.returnPct)})
                          </span>
                        </div>
                        <div className="replay-trade-meta">
                          <span>{barLabel(t.entryTime)} → {barLabel(t.exitTime)}</span>
                          <span>{t.exitReason.toUpperCase()}</span>
                          {!isEditing && onUpdateTradeJournal && (
                            <button
                              type="button"
                              className="paper-drawer-btn"
                              onClick={() => setEditing({ id: t.id, tags: [...(t.tags ?? [])], note: t.note ?? '', custom: '' })}
                            >
                              Edit tags
                            </button>
                          )}
                        </div>
                        {t.tags && t.tags.length > 0 && (
                          <div className="op-card-tags">
                            {t.tags.map(tag => <span key={tag} className="op-tag-pill">{tag}</span>)}
                          </div>
                        )}
                        {t.note && <div className="op-card-note">{t.note}</div>}
                        {isEditing && editing && (
                          <div className="op-trade-editor">
                            <div className="op-tag-chips">
                              {[...SETUP_TAG_PRESETS, ...MISTAKE_TAG_PRESETS].map(tag => (
                                <button
                                  key={tag}
                                  type="button"
                                  className={`op-tag-chip${editing.tags.includes(tag) ? ' is-on' : ''}`}
                                  aria-pressed={editing.tags.includes(tag)}
                                  onClick={() => toggleTag(tag)}
                                >
                                  {tag}
                                </button>
                              ))}
                            </div>
                            <div className="op-tag-custom">
                              <input
                                type="text"
                                className="paper-inline-input"
                                placeholder="Add custom tag"
                                maxLength={MAX_TRADE_TAG_LEN}
                                value={editing.custom}
                                onChange={e => setEditing(prev => (prev ? { ...prev, custom: e.target.value } : prev))}
                                onKeyDown={e => {
                                  if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addCustomTag(); }
                                }}
                              />
                              <button type="button" className="paper-drawer-btn" onClick={addCustomTag}>Add</button>
                            </div>
                            <input
                              type="text"
                              className="op-note-input"
                              placeholder="Trade note"
                              maxLength={500}
                              value={editing.note}
                              onChange={e => setEditing(prev => (prev ? { ...prev, note: e.target.value } : prev))}
                            />
                            <div className="op-trade-editor-actions">
                              <button type="button" onClick={() => setEditing(null)}>Cancel</button>
                              <button type="button" className="btn-primary" onClick={() => saveEdit(t.id)}>Save</button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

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
