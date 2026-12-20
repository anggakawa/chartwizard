// Live Trade & Signal Desk (3 tabs: Book & Tape for execution, Setup for Trend/Chart/Indicator & Scalp/Swing verification, Radar for graded signals).
// Displays real-time IDX order books, tape prints, and alerts enriched with Chartwizard technical confluence and executable trade plans.
import { useEffect, useMemo, useState } from 'react';
import { ADDON_ATTRIBUTION } from '../../shared/arthara-addon';
import { top3BidShare } from '../../shared/book-pressure';
import { INDEX_CODE } from '../../shared/data-types';
import { LIVE_BRIDGE_NOTICE_TITLE, liveBridgeNoticeParagraphs } from '../../shared/data-notice';
import { isIntradayTf } from '../../shared/intraday';
import type { ChartTf } from '../../shared/ipc';
import {
  LIVE_BRIDGE_ACTIVE_MS,
  LIVE_ORDERBOOK_STALE_MS,
  type LiveOrderbook,
  type LiveRadarAlert,
  type LiveTick,
} from '../../shared/live-feed';
import { bareCode, marketOf } from '../../shared/markets';
import type { OrderSide, OrderType } from '../../shared/paper';
import type {
  CheckStatus,
  ModeEvaluation,
  SetupGrade,
  SignalSetupAnalysis,
  TradeMode,
  TradePlan,
} from '../../shared/signal-check';
import { DataNoticeDialog } from '../DataNoticeDialog';
import { errorText, fmtPrice } from '../format';
import {
  clearLiveRadarAlerts,
  updateLiveBridgeSettings,
  useLiveBridgeView,
  useLiveOrderbook,
  useLiveOrderbookList,
  useLiveQuote,
  useLiveRadarAlerts,
  useLiveTicks,
} from '../live-feed';
import { readStorage, writeStorage } from '../storage';
import { CryptoDesk } from './CryptoDesk';
import './orderbook-panel.css';

export type OrderDraftRequest = {
  code: string;
  side: OrderSide;
  orderType: OrderType;
  price?: number;
  sl?: number | null;
  tp?: number | null;
  qtyMode?: 'notional' | 'qty' | 'pct' | 'risk';
  qtyInput?: string;
  modeLabel?: string;
};

type Props = {
  code: string;
  tf: ChartTf;
  tradeMode: TradeMode;
  onTradeModeChange(mode: TradeMode): void;
  setup: SignalSetupAnalysis | null;
  latestAlert: LiveRadarAlert | null;
  canIntraday: boolean;
  onOpenTicker(code: string, preferredTf?: ChartTf): void;
  onSelectTf(tf: ChartTf): void;
  onPrefillOrder(draft: OrderDraftRequest): void;
  onQuickTrade(plan: TradePlan): void;
  onOpenSettings(): void;
  /** The Arthara add-on serves data: its stream fills the panel, so the local feed's prompt never shows. */
  addonServes?: boolean;
  /** Crypto comes from Binance + OKX now; a `.CC` book needs this to be live. */
  cryptoLive?: boolean;
};

type PanelTab = 'book' | 'setup' | 'radar';
type RadarFilter = 'all' | 'ab' | 'uptrend' | 'bullish' | 'watchlist' | 'pattern';

const MAX_LADDER_ROWS = 15;
const MAX_TAPE_ROWS = 25;
const WHALE_TICK_IDR = 100_000_000;
const WIB_OFFSET_MS = 7 * 3600_000;
const AUTO_TF_KEY = 'idx-chart.radar-auto-tf';
const QUICK_TFS: readonly ChartTf[] = ['1m', '5m', '15m', '1h', 'D'];

function fmtInt(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '–';
  return Math.round(n).toLocaleString('en-US');
}

function fmtCompact(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '0';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e12) return `${sign}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${Math.round(abs)}`;
}

function fmtIdrSigned(n: number): string {
  if (!Number.isFinite(n) || n === 0) return '0';
  return `${n > 0 ? '+' : ''}${fmtCompact(n)}`;
}

function fmtPriceColor(price: number, prev: number): 'up' | 'down' | 'flat' {
  if (prev <= 0 || price === prev) return 'flat';
  return price > prev ? 'up' : 'down';
}

function fmtWibClock(ms: number): string {
  const d = new Date(ms + WIB_OFFSET_MS);
  const p = (v: number) => String(v).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

function fmtSignedPct(n: number): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;
}

function gradeClass(g: SetupGrade): string {
  if (g === 'A') return 'grade-a';
  if (g === 'B') return 'grade-b';
  if (g === 'C') return 'grade-c';
  return 'grade-d';
}

function trendArrow(dir: 'up' | 'down' | 'flat'): string {
  return dir === 'up' ? '↗ Up' : dir === 'down' ? '↘ Down' : '→ Flat';
}

function maLabel(stack: SignalSetupAnalysis['trend']['maStack']): string {
  if (stack === 'bullish') return 'Bull stack';
  if (stack === 'above20') return '> MA20';
  if (stack === 'below20') return '< MA20';
  if (stack === 'bearish') return 'Bear stack';
  return 'Mixed';
}

function checkGlyph(status: CheckStatus): string {
  if (status === 'pass') return '✓';
  if (status === 'warn') return '!';
  if (status === 'fail') return '✕';
  return '·';
}

function CompactSetupStrip({
  setup,
  mode,
  onOpenSetup,
  onPrefillPlan,
}: {
  setup: SignalSetupAnalysis;
  mode: TradeMode;
  onOpenSetup(): void;
  onPrefillPlan(plan: TradePlan): void;
}) {
  const ev = mode === 'scalp' ? setup.scalp : setup.swing;
  const plan = ev.plan;
  return (
    <div className="setup-strip" data-testid="setup-compact-strip">
      <div className="setup-strip-top">
        <span className={`setup-grade-pill ${gradeClass(ev.grade)}`}>
          {mode === 'scalp' ? 'Scalp' : 'Swing'} {ev.grade} · {ev.score}
        </span>
        <span className="setup-strip-verdict" title={ev.verdict}>{ev.verdict}</span>
        <div className="setup-strip-btns">
          <button type="button" className="setup-mini-btn" onClick={onOpenSetup} title="Inspect full Trend, Chart & Indicator checklist">
            Check
          </button>
          {plan && (
            <button type="button" className="setup-mini-btn primary" onClick={() => onPrefillPlan(plan)} title="Load SL/TP plan into Order Panel">
              Plan →
            </button>
          )}
        </div>
      </div>
      <div className="setup-strip-pills">
        <span className={`cw-pill ${setup.trend.dir === 'up' ? 'up' : setup.trend.dir === 'down' ? 'down' : ''}`}>
          {trendArrow(setup.trend.dir)} · {setup.trend.zone}
        </span>
        <span className={`cw-pill ${setup.trend.maStack === 'bullish' || setup.trend.maStack === 'above20' ? 'up' : setup.trend.maStack === 'bearish' ? 'down' : ''}`}>
          {maLabel(setup.trend.maStack)}
        </span>
        {setup.indicators.rsi !== null && (
          <span className={`cw-pill ${setup.indicators.rsi > 75 ? 'warn' : setup.indicators.rsi >= 45 && setup.indicators.rsi <= 70 ? 'up' : ''}`}>
            RSI {setup.indicators.rsi.toFixed(0)}
          </span>
        )}
        {setup.flow.vsVwapPct !== null && (
          <span className={`cw-pill ${setup.flow.aboveVwap ? 'up' : 'down'}`}>
            VWAP {fmtSignedPct(setup.flow.vsVwapPct)}
          </span>
        )}
        {setup.levels.resistanceDistPct !== null && (
          <span className={`cw-pill ${setup.levels.atResistance ? 'warn' : ''}`}>
            Res +{setup.levels.resistanceDistPct.toFixed(1)}%
          </span>
        )}
      </div>
    </div>
  );
}

function SetupCheckView({
  code,
  tf,
  tradeMode,
  onTradeModeChange,
  setup,
  latestAlert,
  canIntraday,
  onSelectTf,
  onPrefillPlan,
  onQuickTrade,
}: {
  code: string;
  tf: ChartTf;
  tradeMode: TradeMode;
  onTradeModeChange(mode: TradeMode): void;
  setup: SignalSetupAnalysis | null;
  latestAlert: LiveRadarAlert | null;
  canIntraday: boolean;
  onSelectTf(tf: ChartTf): void;
  onPrefillPlan(plan: TradePlan): void;
  onQuickTrade(plan: TradePlan): void;
}) {
  if (!setup) {
    return (
      <div className="ob-empty" data-testid="setup-check-panel">
        <p className="ob-empty-title">No chart bars loaded for {code}</p>
        <p className="ob-empty-desc">
          Open a ticker with price history to evaluate its Trend, Chart Levels, Indicators, and Scalp/Swing trade plan.
        </p>
      </div>
    );
  }

  const activeEval: ModeEvaluation = tradeMode === 'scalp' ? setup.scalp : setup.swing;
  const plan = activeEval.plan;
  const alertMovePct = latestAlert && latestAlert.price > 0
    ? ((setup.price - latestAlert.price) / latestAlert.price) * 100
    : null;

  return (
    <div className="setup-wrap" data-testid="setup-check-panel">
      {/* Received Radar Signal context banner */}
      {latestAlert && (
        <div className={`setup-signal-banner ${latestAlert.sentiment}`}>
          <div className="setup-signal-head">
            <span className={`radar-badge ${latestAlert.sentiment}`}>{latestAlert.label}</span>
            <span className="setup-signal-meta">
              @ {fmtInt(latestAlert.price)}
              {alertMovePct !== null && (
                <b className={alertMovePct >= 0 ? 'up' : 'down'}> ({fmtSignedPct(alertMovePct)})</b>
              )}
            </span>
            <span className="radar-time">{latestAlert.timeStr || fmtWibClock(latestAlert.ts)}</span>
          </div>
          {latestAlert.summary && <div className="setup-signal-summary">{latestAlert.summary}</div>}
        </div>
      )}

      {/* Side-by-side Scalp vs Swing grade comparison */}
      <div className="setup-mode-grid">
        {([setup.scalp, setup.swing] as const).map(ev => {
          const isCurrent = ev.mode === tradeMode;
          return (
            <button
              key={ev.mode}
              type="button"
              className={`setup-mode-card${isCurrent ? ' is-current' : ''}`}
              aria-pressed={isCurrent}
              onClick={() => onTradeModeChange(ev.mode)}
            >
              <div className="setup-mode-card-top">
                <span className="setup-mode-name">{ev.mode === 'scalp' ? 'Scalp' : 'Swing'}</span>
                <span className={`setup-grade-pill ${gradeClass(ev.grade)}`}>
                  {ev.grade} · {ev.score}
                </span>
              </div>
              <span className="setup-mode-verdict">{ev.verdict}</span>
            </button>
          );
        })}
      </div>

      {/* Quick Multi-Timeframe verification bar */}
      <div className="setup-tf-row">
        <span className="setup-section-lbl">Chart TF ({tf})</span>
        <div className="setup-tf-chips">
          {QUICK_TFS.map(t => {
            const disabled = isIntradayTf(t) && !canIntraday;
            return (
              <button
                key={t}
                type="button"
                className={`ob-chip${tf === t ? ' is-current' : ''}`}
                disabled={disabled}
                onClick={() => onSelectTf(t)}
              >
                {t === 'D' ? '1D' : t}
              </button>
            );
          })}
        </div>
      </div>

      {/* Technical Snapshot Grid */}
      <div className="setup-metrics">
        <div className="ob-stat">
          <span>Trend</span>
          <b className={setup.trend.dir === 'up' ? 'up' : setup.trend.dir === 'down' ? 'down' : ''}>
            {trendArrow(setup.trend.dir)} {fmtSignedPct(setup.trend.pct)}
          </b>
        </div>
        <div className="ob-stat">
          <span>Channel</span>
          <b>{setup.trend.zone} ({Math.round(setup.trend.pos * 100)}%)</b>
        </div>
        <div className="ob-stat">
          <span>MA Stack</span>
          <b className={setup.trend.maStack === 'bullish' || setup.trend.maStack === 'above20' ? 'up' : setup.trend.maStack === 'bearish' ? 'down' : ''}>
            {maLabel(setup.trend.maStack)}
          </b>
        </div>
        <div className="ob-stat">
          <span>RSI (14)</span>
          <b className={setup.indicators.rsi !== null && setup.indicators.rsi > 75 ? 'down' : ''}>
            {setup.indicators.rsi !== null ? setup.indicators.rsi.toFixed(1) : '–'}
          </b>
        </div>
        <div className="ob-stat">
          <span>Stoch</span>
          <b>
            {setup.indicators.stochK !== null && setup.indicators.stochD !== null
              ? `${setup.indicators.stochK.toFixed(0)}/${setup.indicators.stochD.toFixed(0)}`
              : '–'}
          </b>
        </div>
        <div className="ob-stat">
          <span>ADX / Vol</span>
          <b>
            {setup.indicators.adx !== null ? setup.indicators.adx.toFixed(0) : '–'}
            {' · '}
            {setup.indicators.volRatio !== null ? `${setup.indicators.volRatio.toFixed(1)}×` : '–'}
          </b>
        </div>
        <div className="ob-stat">
          <span>Support</span>
          <b className="up">
            {setup.levels.support !== null ? fmtPrice(setup.levels.support) : '–'}
          </b>
        </div>
        <div className="ob-stat">
          <span>Resist</span>
          <b className="down">
            {setup.levels.resistance !== null ? fmtPrice(setup.levels.resistance) : '–'}
          </b>
        </div>
        <div className="ob-stat">
          <span>ATR %</span>
          <b>{setup.indicators.atrPct !== null ? `${setup.indicators.atrPct.toFixed(1)}%` : '–'}</b>
        </div>
      </div>

      {/* Checklist */}
      <div className="setup-checklist">
        <div className="setup-section-lbl">
          {tradeMode === 'scalp' ? 'Scalp' : 'Swing'} Verification Checklist
        </div>
        {activeEval.checks.map((chk, idx) => (
          <div key={`${chk.category}-${chk.label}-${idx}`} className={`setup-check-row is-${chk.status}`}>
            <span className={`setup-check-icon is-${chk.status}`}>{checkGlyph(chk.status)}</span>
            <span className="setup-check-lbl">{chk.label}</span>
            <span className="setup-check-detail">{chk.detail}</span>
          </div>
        ))}
      </div>

      {/* Executable Trade Plan */}
      {plan && (
        <div className="setup-plan-card" data-testid="setup-trade-plan">
          <div className="setup-plan-head">
            <span className="setup-section-lbl">
              {tradeMode === 'scalp' ? 'Scalp' : 'Swing'} Trade Plan ({plan.side === 'buy' ? 'Long' : 'Short'})
            </span>
            <span className="setup-plan-risk">Risk {plan.riskPctDefault}% eq</span>
          </div>
          <div className="setup-plan-grid">
            <div className="setup-plan-cell">
              <span>Entry</span>
              <b>{fmtPrice(plan.entry)}</b>
            </div>
            <div className="setup-plan-cell">
              <span>SL ({plan.slBasis})</span>
              <b className="down">
                {fmtPrice(plan.sl)} <small>({fmtSignedPct(plan.slPct)})</small>
              </b>
            </div>
            <div className="setup-plan-cell">
              <span>TP1 (1:{plan.rr1.toFixed(1)})</span>
              <b className="up">
                {fmtPrice(plan.tp1)} <small>({fmtSignedPct(plan.tp1Pct)})</small>
              </b>
            </div>
            <div className="setup-plan-cell">
              <span>TP2 (1:{plan.rr2.toFixed(1)})</span>
              <b className="up">
                {fmtPrice(plan.tp2)} <small>({fmtSignedPct(plan.tp2Pct)})</small>
              </b>
            </div>
          </div>
          <div className="setup-plan-actions">
            <button
              type="button"
              className="btn setup-act-load"
              data-testid="setup-load-order"
              onClick={() => onPrefillPlan(plan)}
            >
              Load in Order Panel
            </button>
            <button
              type="button"
              className={`btn setup-act-exec ${plan.side === 'buy' ? 'is-buy' : 'is-sell'}`}
              data-testid="setup-quick-trade"
              onClick={() => onQuickTrade(plan)}
            >
              {plan.side === 'buy' ? 'Buy' : 'Sell'} + SL/TP
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function OrderbookLadder({
  book,
  onPickPrice,
}: {
  book: LiveOrderbook;
  onPickPrice(price: number, side: 'bid' | 'offer'): void;
}) {
  const rows = Math.min(MAX_LADDER_ROWS, Math.max(book.bids.length, book.offers.length));
  const whaleBids = new Set(book.summary?.whaleBidPrices ?? []);
  const whaleOffers = new Set(book.summary?.whaleOfferPrices ?? []);

  let maxLot = 0;
  for (let i = 0; i < rows; i++) {
    if (book.bids[i] && book.bids[i].lot > maxLot) maxLot = book.bids[i].lot;
    if (book.offers[i] && book.offers[i].lot > maxLot) maxLot = book.offers[i].lot;
  }

  const bidSharePct = book.totals.bidSharePct ?? (
    book.totals.bidLot + book.totals.offerLot > 0
      ? Math.round((book.totals.bidLot / (book.totals.bidLot + book.totals.offerLot)) * 100)
      : 50
  );
  const top3Pct = Math.round((book.summary?.top3BidShare ?? top3BidShare(book) ?? bidSharePct / 100) * 100);
  const sum = book.summary;
  const netForeign = book.stats.fBuy !== null && book.stats.fSell !== null ? book.stats.fBuy - book.stats.fSell : null;

  return (
    <div className="ob-content">
      {/* Top pressure bar + 60s tape summary */}
      <div className="ob-pressure">
        <div className="ob-pressure-row">
          <span className={top3Pct >= 58 ? 'up' : top3Pct <= 42 ? 'down' : 'muted'}>
            Top-3 Bid {top3Pct}%
          </span>
          {sum?.pressureLabel && <span className="ob-pressure-lbl">{sum.pressureLabel}</span>}
          {sum?.netVal60s !== undefined && (sum.prints60s ?? 0) > 0 && (
            <span className={`ob-flow-pill ${sum.netVal60s > 0 ? 'up' : sum.netVal60s < 0 ? 'down' : ''}`} title="Last 60s HAKA minus HAKI value">
              60s {fmtIdrSigned(sum.netVal60s)}
            </span>
          )}
        </div>
        <div className="ob-scalebar" aria-label={`Bid share ${bidSharePct}%`}>
          <div className="ob-scalebar-bid" style={{ width: `${Math.max(0, Math.min(100, bidSharePct))}%` }} />
        </div>
      </div>

      {/* Active spoof pull / iceberg events */}
      {book.events.length > 0 && (
        <div className="ob-events">
          {book.events.slice(0, 3).map((ev, i) => (
            <div key={`${ev.kind}-${ev.price}-${i}`} className={`ob-event ${ev.sentiment}`}>
              <span className="ob-event-lbl">{ev.label}</span>
              <span className="ob-event-px">@ {fmtInt(ev.price)}</span>
              <span className="ob-event-val">Rp {fmtCompact(ev.value)}</span>
            </div>
          ))}
        </div>
      )}

      {/* 6-column IDX Order Book Ladder (click Bid/Offer price to prefill Order Panel) */}
      <table className="ob-table" data-testid="orderbook-table">
        <thead>
          <tr>
            <th className="num">Freq</th>
            <th className="num">Bid Lot</th>
            <th className="num ob-px-col">Bid</th>
            <th className="num ob-px-col">Offer</th>
            <th className="num">Off Lot</th>
            <th className="num">Freq</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, i) => {
            const b = book.bids[i];
            const o = book.offers[i];
            const bPct = b ? (b.pct !== null ? Math.min(100, Math.max(0, b.pct)) : maxLot > 0 ? (b.lot / maxLot) * 100 : 0) : 0;
            const oPct = o ? (o.pct !== null ? Math.min(100, Math.max(0, o.pct)) : maxLot > 0 ? (o.lot / maxLot) * 100 : 0) : 0;
            const bWhale = b ? whaleBids.has(b.price) : false;
            const oWhale = o ? whaleOffers.has(o.price) : false;
            const bCls = b ? fmtPriceColor(b.price, book.prevClose) : 'flat';
            const oCls = o ? fmtPriceColor(o.price, book.prevClose) : 'flat';
            return (
              <tr key={i}>
                <td className="num muted">{b && b.freq > 0 ? fmtInt(b.freq) : b ? '-' : ''}</td>
                <td className={`num ob-lot-cell ob-bid-lot${bWhale ? ' whale' : ''}`} title={bWhale ? 'Concentrated whale bid block' : undefined}>
                  {b && <span className="ob-bar ob-bar-bid" style={{ width: `${bPct.toFixed(1)}%` }} />}
                  <span className="ob-cell-txt">{b ? fmtInt(b.lot) : ''}</span>
                </td>
                <td
                  className={`num ob-px ${bCls}${b && b.price === book.lastPrice ? ' last' : ''}${b ? ' ob-px-click' : ''}`}
                  title={b ? `Click to prefill Buy order @ ${fmtInt(b.price)}` : undefined}
                  onClick={() => b && onPickPrice(b.price, 'bid')}
                >
                  {b ? fmtInt(b.price) : ''}
                </td>
                <td
                  className={`num ob-px ${oCls}${o && o.price === book.lastPrice ? ' last' : ''}${o ? ' ob-px-click' : ''}`}
                  title={o ? `Click to prefill order @ ${fmtInt(o.price)}` : undefined}
                  onClick={() => o && onPickPrice(o.price, 'offer')}
                >
                  {o ? fmtInt(o.price) : ''}
                </td>
                <td className={`num ob-lot-cell ob-off-lot${oWhale ? ' whale' : ''}`} title={oWhale ? 'Concentrated whale offer block' : undefined}>
                  {o && <span className="ob-bar ob-bar-off" style={{ width: `${oPct.toFixed(1)}%` }} />}
                  <span className="ob-cell-txt">{o ? fmtInt(o.lot) : ''}</span>
                </td>
                <td className="num muted">{o && o.freq > 0 ? fmtInt(o.freq) : o ? '-' : ''}</td>
              </tr>
            );
          })}
        </tbody>
        {(book.totals.bidLot > 0 || book.totals.offerLot > 0) && (
          <tfoot>
            <tr>
              <td className="num muted">{fmtInt(book.totals.bidFreq)}</td>
              <td className="num up">{fmtInt(book.totals.bidLot)}</td>
              <td colSpan={2} className="ob-tot-mid">Total</td>
              <td className="num down">{fmtInt(book.totals.offerLot)}</td>
              <td className="num muted">{fmtInt(book.totals.offerFreq)}</td>
            </tr>
          </tfoot>
        )}
      </table>

      {/* Session OHLC / Limits / Foreign Stats */}
      <div className="ob-stats">
        <div className="ob-stat"><span>Open</span><b>{fmtInt(book.stats.open)}</b></div>
        <div className="ob-stat"><span>High</span><b className="up">{fmtInt(book.stats.high)}</b></div>
        <div className="ob-stat"><span>Low</span><b className="down">{fmtInt(book.stats.low)}</b></div>
        <div className="ob-stat"><span>Prev</span><b>{fmtInt(book.prevClose)}</b></div>
        <div className="ob-stat"><span>Avg</span><b>{fmtInt(book.vwap)}</b></div>
        <div className="ob-stat"><span>Val</span><b>{book.stats.val > 0 ? fmtCompact(book.stats.val) : '–'}</b></div>
        <div className="ob-stat"><span>ARA</span><b className="up">{fmtInt(book.ara)}</b></div>
        <div className="ob-stat"><span>ARB</span><b className="down">{fmtInt(book.arb)}</b></div>
        <div className="ob-stat"><span>Lot</span><b>{book.stats.lot > 0 ? fmtCompact(book.stats.lot) : '–'}</b></div>
        {netForeign !== null && (
          <>
            <div className="ob-stat"><span>F Buy</span><b className="up">{fmtCompact(book.stats.fBuy ?? 0)}</b></div>
            <div className="ob-stat"><span>F Sell</span><b className="down">{fmtCompact(book.stats.fSell ?? 0)}</b></div>
            <div className="ob-stat">
              <span>Net F</span>
              <b className={netForeign > 0 ? 'up' : netForeign < 0 ? 'down' : ''}>{fmtIdrSigned(netForeign)}</b>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function MiniTape({ code, ticks }: { code: string; ticks: readonly LiveTick[] }) {
  const recent = useMemo(() => ticks.slice(-MAX_TAPE_ROWS).reverse(), [ticks]);
  const totals = useMemo(() => {
    let buyVal = 0;
    let sellVal = 0;
    for (const t of ticks) {
      if (t.side === 'BUY') buyVal += t.value;
      else if (t.side === 'SELL') sellVal += t.value;
    }
    const tot = buyVal + sellVal;
    return {
      buyVal,
      sellVal,
      netVal: buyVal - sellVal,
      buyPct: tot > 0 ? Math.round((buyVal / tot) * 100) : 50,
    };
  }, [ticks]);

  return (
    <section className="ob-tape" data-testid="mini-tape" aria-label={`Live tape for ${code}`}>
      <div className="ob-tape-head">
        <span className="ob-tape-title">Live Tape · {code}</span>
        {ticks.length > 0 && (
          <span className={`ob-tape-net ${totals.netVal > 0 ? 'up' : totals.netVal < 0 ? 'down' : 'muted'}`}>
            {totals.buyPct}% HAKA · {fmtIdrSigned(totals.netVal)}
          </span>
        )}
      </div>
      {ticks.length > 0 && (
        <div className="ob-scalebar ob-tape-bar">
          <div className="ob-scalebar-bid" style={{ width: `${totals.buyPct}%` }} />
        </div>
      )}
      {recent.length === 0 ? (
        <p className="ob-tape-empty">No live {code} prints received yet.</p>
      ) : (
        <div className="ob-tape-scroll">
          <table className="ob-tape-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Side</th>
                <th className="num">Price</th>
                <th className="num">Lot</th>
                <th className="num">Val</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((t, i) => {
                const isBuy = t.side === 'BUY';
                const isSell = t.side === 'SELL';
                const isWhale = t.value >= WHALE_TICK_IDR;
                return (
                  <tr key={`${t.ts}-${i}`} className={isWhale ? `whale ${isBuy ? 'up' : isSell ? 'down' : ''}` : ''}>
                    <td className="muted">{fmtWibClock(t.ts)}</td>
                    <td>
                      <span className={`ob-side-tag ${isBuy ? 'buy' : isSell ? 'sell' : 'flat'}`}>
                        {isBuy ? 'HAKA' : isSell ? 'HAKI' : '–'}
                      </span>
                    </td>
                    <td className={`num ${isBuy ? 'up' : isSell ? 'down' : ''}`}>{fmtInt(t.price)}</td>
                    <td className="num">{fmtInt(t.lot)}</td>
                    <td className="num muted">{fmtCompact(t.value)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function RadarFeed({
  alerts,
  currentCode,
  tradeMode,
  canIntraday,
  onSelectTicker,
}: {
  alerts: readonly LiveRadarAlert[];
  currentCode: string;
  tradeMode: TradeMode;
  canIntraday: boolean;
  onSelectTicker(code: string, preferredTf?: ChartTf): void;
}) {
  const [filter, setFilter] = useState<RadarFilter>('all');
  const [autoTf, setAutoTf] = useState(() => readStorage(AUTO_TF_KEY) !== 'off');

  useEffect(() => {
    writeStorage(AUTO_TF_KEY, autoTf ? 'on' : 'off');
  }, [autoTf]);

  const filtered = useMemo(() => {
    return alerts.filter(a => {
      const modeGrade = a.cw?.tech?.[tradeMode]?.grade;
      if (filter === 'ab') return modeGrade === 'A' || modeGrade === 'B';
      if (filter === 'uptrend') return a.cw?.tech?.dir === 'up';
      if (filter === 'bullish') return a.sentiment === 'bullish';
      if (filter === 'watchlist') return Boolean(a.cw?.inWatchlist);
      if (filter === 'pattern') return Boolean(a.cw?.pattern);
      return true;
    });
  }, [alerts, filter, tradeMode]);

  function openAlert(code: string) {
    if (!autoTf) {
      onSelectTicker(code);
      return;
    }
    const preferred: ChartTf = tradeMode === 'scalp' ? (canIntraday ? '15m' : 'D') : 'D';
    onSelectTicker(code, preferred);
  }

  return (
    <div className="radar-wrap" data-testid="radar-feed">
      <div className="radar-toolbar">
        <div className="radar-filters" role="group" aria-label="Filter radar alerts">
          {([
            ['all', 'All'],
            ['ab', 'A/B'],
            ['uptrend', 'Uptrend'],
            ['bullish', 'Bullish'],
            ['watchlist', 'Watchlist'],
            ['pattern', 'Pattern'],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`ob-chip${filter === id ? ' is-current' : ''}`}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="radar-tools-right">
          <button
            type="button"
            className={`ob-chip${autoTf ? ' is-current' : ''}`}
            aria-pressed={autoTf}
            title={`Auto-switch timeframe when clicking a signal (${tradeMode === 'scalp' ? '15m for Scalp' : '1D for Swing'})`}
            onClick={() => setAutoTf(v => !v)}
          >
            Auto TF
          </button>
          {alerts.length > 0 && (
            <button type="button" className="radar-clear" onClick={clearLiveRadarAlerts} title="Clear radar list">
              Clear
            </button>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="ob-empty">
          <p className="ob-empty-title">
            {alerts.length === 0 ? 'Waiting for Radar signals' : 'No alerts match this filter'}
          </p>
          <p className="ob-empty-desc">
            {alerts.length === 0
              ? 'Incoming signals are automatically checked against daily Trend, S/R Levels, RSI/Stoch/ADX/MA indicators, patterns, and 5-day foreign flow for Scalp & Swing setups.'
              : 'Try switching back to All to see incoming signals.'}
          </p>
        </div>
      ) : (
        <div className="radar-list">
          {filtered.map(a => {
            const cw = a.cw;
            const tech = cw?.tech;
            const modeScore = tech?.[tradeMode];
            const hasCw = Boolean(cw && (cw.inWatchlist || cw.pattern || cw.foreign5d !== undefined || tech));
            const isActive = a.code === currentCode;
            return (
              <button
                key={a.id}
                type="button"
                className={`radar-card ${a.sentiment}${a.severity === 'high' ? ' is-high' : ''}${isActive ? ' is-current' : ''}`}
                onClick={() => openAlert(a.code)}
                title={`Open ${a.code} chart${autoTf ? ` (${tradeMode === 'scalp' ? '15m' : '1D'})` : ''}`}
              >
                <div className="radar-card-top">
                  <span className="radar-code">{a.code}</span>
                  {modeScore && (
                    <span
                      className={`setup-grade-pill ${gradeClass(modeScore.grade)}`}
                      data-testid="radar-grade"
                      title={`${tradeMode === 'scalp' ? 'Scalp' : 'Swing'} ${modeScore.grade} (${modeScore.score}/100): ${modeScore.verdict}`}
                    >
                      {modeScore.grade} {modeScore.score}
                    </span>
                  )}
                  <span className={`radar-badge ${a.sentiment}`}>{a.label}</span>
                  {a.araBadge && <span className="radar-tag ara">{a.araBadge}</span>}
                  <span className="radar-time">{a.timeStr || fmtWibClock(a.ts)}</span>
                </div>

                {hasCw && cw && (
                  <div className="radar-cw">
                    {tech && (
                      <span className={`cw-pill ${tech.dir === 'up' ? 'up' : tech.dir === 'down' ? 'down' : ''}`}>
                        {trendArrow(tech.dir)} · {tech.zone}
                      </span>
                    )}
                    {tech && tech.rsi !== null && (
                      <span className={`cw-pill ${tech.rsi > 75 ? 'warn' : tech.rsi >= 45 && tech.rsi <= 70 ? 'up' : ''}`}>
                        RSI {tech.rsi.toFixed(0)}
                      </span>
                    )}
                    {tech && (
                      <span className={`cw-pill ${tech.maStack === 'bullish' || tech.maStack === 'above20' ? 'up' : tech.maStack === 'bearish' ? 'down' : ''}`}>
                        {maLabel(tech.maStack)}
                      </span>
                    )}
                    {tech && tech.breakout20 && <span className="cw-pill up">20B Brk</span>}
                    {tech && !tech.breakout20 && tech.resistanceDistPct !== null && (
                      <span className={`cw-pill ${tech.resistanceDistPct <= 1.6 ? 'warn' : ''}`}>
                        Res +{tech.resistanceDistPct.toFixed(1)}%
                      </span>
                    )}
                    {tech && tech.volRatio !== null && tech.volRatio >= 1.5 && (
                      <span className="cw-pill up">Vol {tech.volRatio.toFixed(1)}×</span>
                    )}
                    {tech && tech.aboveVwap !== null && (
                      <span className={`cw-pill ${tech.aboveVwap ? 'up' : 'down'}`}>
                        {tech.aboveVwap ? '>VWAP' : '<VWAP'}
                      </span>
                    )}
                    {cw.inWatchlist && <span className="cw-pill watch">★ Watch</span>}
                    {cw.pattern && (
                      <span
                        className={`cw-pill pat ${cw.pattern.bias}`}
                        title={`${cw.pattern.name} (${cw.pattern.status}, score ${cw.pattern.score.toFixed(2)})`}
                      >
                        {cw.pattern.name}
                      </span>
                    )}
                    {cw.foreign5d !== undefined && (
                      <span className={`cw-pill flow ${cw.foreign5d > 0 ? 'up' : 'down'}`} title="5-day net foreign flow in Chartwizard">
                        F5D {fmtIdrSigned(cw.foreign5d)}
                      </span>
                    )}
                  </div>
                )}

                <div className="radar-meta">
                  <span className="radar-px">
                    {a.price > 0 ? fmtInt(a.price) : '–'}
                    {a.changePct !== null && (
                      <small className={a.changePct > 0 ? 'up' : a.changePct < 0 ? 'down' : ''}>
                        {' '}{a.changePct > 0 ? '+' : ''}{a.changePct.toFixed(2)}%
                      </small>
                    )}
                  </span>
                  {a.value > 0 && <span className="radar-val">Rp {fmtCompact(a.value)}</span>}
                </div>
                {modeScore && <div className="radar-verdict">{modeScore.verdict}</div>}
                {a.summary && <div className="radar-summary">{a.summary}</div>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Whether a feed can fill the scalp panel; without one it shows the "Connect a Local Live Feed" prompt. */
export function orderbookFeedOn(p: { bridgeEnabled: boolean; addonServes: boolean }): boolean {
  return p.bridgeEnabled || p.addonServes;
}

export function OrderbookPanel({
  code,
  tf,
  tradeMode,
  onTradeModeChange,
  setup,
  latestAlert,
  canIntraday,
  onOpenTicker,
  onSelectTf,
  onPrefillOrder,
  onQuickTrade,
  onOpenSettings,
  addonServes = false,
  cryptoLive = false,
}: Props) {
  const view = useLiveBridgeView();
  const activeBooks = useLiveOrderbookList();
  const book = useLiveOrderbook(code);
  const quote = useLiveQuote(code);
  const ticks = useLiveTicks(code);
  const alerts = useLiveRadarAlerts();

  const [tab, setTab] = useState<PanelTab>('book');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 2000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);

  const normCode = bareCode(code).toUpperCase();
  const isIdx = marketOf(code) === 'IDX';
  const isCrypto = marketOf(code) === 'CC';
  const shownTab: PanelTab = isCrypto && tab === 'radar' ? 'book' : tab;
  const bridgeEnabled = Boolean(view?.enabled);
  const bridgeListening = Boolean(view?.listening);
  const bridgeConnected = bridgeListening && view?.lastSeenAt !== null && view?.lastSeenAt !== undefined && nowMs - view.lastSeenAt < LIVE_BRIDGE_ACTIVE_MS;
  const bookFresh = book !== null && nowMs - book.ts < LIVE_ORDERBOOK_STALE_MS;
  // A book from the Arthara add-on's stream shows without the local feed, and is credited to Arthara.
  const fromAddon = book?.source === 'arthara';
  // The add-on fills the panel when it serves: before its first book comes, and with the local feed off.
  const feedOn = orderbookFeedOn({ bridgeEnabled, addonServes }) || fromAddon;
  const addonFeed = fromAddon || (addonServes && !bridgeEnabled);

  const activeEval = setup ? (tradeMode === 'scalp' ? setup.scalp : setup.swing) : null;

  async function enableBridge() {
    setBusy(true);
    setErr(null);
    try {
      await updateLiveBridgeSettings({ enabled: true });
    } catch (e) {
      setErr(errorText(e));
      throw e;
    } finally {
      setBusy(false);
    }
  }

  function copyToken() {
    if (!view?.token) return;
    Promise.resolve().then(() => navigator.clipboard.writeText(view.token)).then(() => setCopied(true), () => {});
  }

  function prefillFromPlan(plan: TradePlan) {
    onPrefillOrder({
      code,
      side: plan.side,
      orderType: 'market',
      price: plan.entry,
      sl: plan.sl,
      tp: plan.tp1,
      qtyMode: 'risk',
      qtyInput: String(plan.riskPctDefault),
      modeLabel: plan.mode === 'scalp' ? 'Scalp Plan' : 'Swing Plan',
    });
  }

  function prefillFromLadder(pickedPrice: number, ladderSide: 'bid' | 'offer') {
    const quotePx = quote && Number.isFinite(quote.lastPrice) && quote.lastPrice > 0 ? quote.lastPrice : null;
    const refPx = isCrypto
      ? quotePx ?? setup?.price ?? pickedPrice
      : book?.lastPrice ?? setup?.price ?? pickedPrice;
    const plan = activeEval?.plan;
    let orderType: OrderType = 'market';
    if (pickedPrice < refPx) orderType = 'limit';
    else if (pickedPrice > refPx) orderType = 'stop';
    onPrefillOrder({
      code,
      side: 'buy',
      orderType,
      price: pickedPrice,
      sl: plan && plan.sl < pickedPrice ? plan.sl : null,
      tp: plan && plan.tp1 > pickedPrice ? plan.tp1 : null,
      qtyMode: plan ? 'risk' : undefined,
      qtyInput: plan ? String(plan.riskPctDefault) : undefined,
      modeLabel: `${tradeMode === 'scalp' ? 'Scalp' : 'Swing'} ${ladderSide === 'bid' ? 'Bid' : 'Offer'}`,
    });
  }

  const statusTone = isCrypto
    ? !cryptoLive ? 'off' : bookFresh ? 'live' : 'idle'
    : addonFeed ? (bookFresh ? 'live' : 'idle')
      : !bridgeEnabled ? 'off' : !bridgeListening ? 'err' : bookFresh || bridgeConnected ? 'live' : 'idle';
  const statusLabel = isCrypto
    ? !cryptoLive ? 'Off' : bookFresh ? 'Live' : 'Waiting'
    : addonFeed ? (bookFresh ? 'Live' : 'Waiting')
      : !bridgeEnabled ? 'Off' : !bridgeListening ? 'Error' : bookFresh ? 'Live' : bridgeConnected ? 'Connected' : 'Waiting';
  const chgCls = book ? (book.change > 0 ? 'up' : book.change < 0 ? 'down' : 'flat') : 'flat';
  const cryptoChgCls = quote && quote.changePct !== null && Number.isFinite(quote.changePct)
    ? quote.changePct > 0 ? 'up' : quote.changePct < 0 ? 'down' : 'flat'
    : 'flat';

  return (
    <aside className="orderbook-panel" data-testid="orderbook-panel" aria-label="Live Trade & Signal Desk">
      <div className="panel-head">
        <strong>{normCode}</strong>
        {isCrypto
          ? quote && Number.isFinite(quote.lastPrice) && quote.lastPrice > 0 && (
            <span className={`ob-head-price ${cryptoChgCls}`}>
              {fmtPrice(quote.lastPrice)}
              {quote.changePct !== null && Number.isFinite(quote.changePct) && (
                <small> {quote.changePct > 0 ? '+' : ''}{quote.changePct.toFixed(2)}%</small>
              )}
            </span>
          )
          : book && (
            <span className={`ob-head-price ${chgCls}`}>
              {fmtInt(book.lastPrice)}
              {book.changePct !== null && (
                <small> {book.changePct > 0 ? '+' : ''}{book.changePct.toFixed(2)}%</small>
              )}
            </span>
          )}
        <div className="seg ob-mode-seg" role="group" aria-label="Trading style" data-testid="trade-mode-toggle">
          <button type="button" aria-pressed={tradeMode === 'scalp'} onClick={() => onTradeModeChange('scalp')}>
            Scalp
          </button>
          <button type="button" aria-pressed={tradeMode === 'swing'} onClick={() => onTradeModeChange('swing')}>
            Swing
          </button>
        </div>
        <span className={`ob-status-pill ${statusTone}`} title={isCrypto ? undefined : view?.error ?? undefined}>
          <i className="ob-dot" />
          {statusLabel}
        </span>
      </div>

      {/* Mode tabs: Book+Tape (Execution), Setup (Trend/Chart/Indicators Check), Radar (Graded Signals) */}
      <div className="ob-tabs">
        <div className="seg" role="tablist" aria-label="Live desk view">
          <button
            type="button"
            role="tab"
            aria-selected={shownTab === 'book'}
            aria-pressed={shownTab === 'book'}
            onClick={() => setTab('book')}
          >
            Book
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={shownTab === 'setup'}
            aria-pressed={shownTab === 'setup'}
            onClick={() => setTab('setup')}
          >
            Setup
            {activeEval && (
              <span className={`ob-tab-grade ${gradeClass(activeEval.grade)}`}>{activeEval.grade}</span>
            )}
          </button>
          {!isCrypto && (
            <button
              type="button"
              role="tab"
              aria-selected={shownTab === 'radar'}
              aria-pressed={shownTab === 'radar'}
              onClick={() => setTab('radar')}
            >
              Radar
              {alerts.length > 0 && <span className="ob-tab-count">{alerts.length}</span>}
            </button>
          )}
        </div>
        {!isCrypto && view && view.ticksReceived > 0 && (
          <span className="ob-tick-counter" title="Running Trade prints received this session">
            {view.ticksReceived.toLocaleString('en-US')} ticks
          </span>
        )}
      </div>

      {shownTab === 'setup' ? (
        <SetupCheckView
          code={normCode}
          tf={tf}
          tradeMode={tradeMode}
          onTradeModeChange={onTradeModeChange}
          setup={setup}
          latestAlert={latestAlert}
          canIntraday={canIntraday}
          onSelectTf={onSelectTf}
          onPrefillPlan={prefillFromPlan}
          onQuickTrade={onQuickTrade}
        />
      ) : isCrypto ? (
        <CryptoDesk
          code={code}
          live={cryptoLive}
          onPickPrice={prefillFromLadder}
          onOpenSettings={onOpenSettings}
        />
      ) : !feedOn ? (
        <div className="ob-empty">
          {setup && (
            <CompactSetupStrip
              setup={setup}
              mode={tradeMode}
              onOpenSetup={() => setTab('setup')}
              onPrefillPlan={prefillFromPlan}
            />
          )}
          <p className="ob-empty-title">Connect a Local Live Feed</p>
          <p className="ob-empty-desc">
            Open Chartwizard&apos;s loopback HTTP listener (<code>127.0.0.1</code>) to display real-time IDX order books, live tape prints, and graded Radar signals.
          </p>
          <div className="ob-empty-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setNoticeOpen(true)}>
              {busy ? 'Starting…' : 'Enable Local Live Feed'}
            </button>
            <button type="button" onClick={onOpenSettings}>Settings</button>
          </div>
          {err && <p className="ob-error">{err}</p>}
        </div>
      ) : shownTab === 'radar' ? (
        <RadarFeed
          alerts={alerts}
          currentCode={normCode}
          tradeMode={tradeMode}
          canIntraday={canIntraday}
          onSelectTicker={onOpenTicker}
        />
      ) : (
        <>
          {/* Compact Live Setup Strip directly above the orderbook ladder */}
          {setup && (
            <CompactSetupStrip
              setup={setup}
              mode={tradeMode}
              onOpenSetup={() => setTab('setup')}
              onPrefillPlan={prefillFromPlan}
            />
          )}

          {/* Quick switcher for all active orderbooks currently streamed over the local feed */}
          {activeBooks.length > 0 && (
            <div className="ob-active-strip">
              <span className="ob-active-lbl">Active books</span>
              <div className="ob-active-chips">
                {activeBooks.map(c => (
                  <button
                    key={c}
                    type="button"
                    className={`ob-chip${c === normCode ? ' is-current' : ''}`}
                    onClick={() => onOpenTicker(c)}
                  >
                    {c}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!isIdx ? (
            <div className="ob-empty">
              <p className="ob-empty-title">IDX tickers only</p>
              <p className="ob-empty-desc">The live order book and tape panel covers Indonesian (IDX) stocks. Use the Setup tab above for US/Crypto technical analysis.</p>
            </div>
          ) : (
            <>
              {book ? (
                <OrderbookLadder book={book} onPickPrice={prefillFromLadder} />
              ) : addonFeed ? (
                <div className="ob-empty ob-empty-compact">
                  <p className="ob-empty-title">
                    {code === INDEX_CODE ? 'IDX stocks only' : `Waiting for Arthara live stream (${normCode})`}
                  </p>
                  <p className="ob-empty-desc">
                    {code === INDEX_CODE
                      ? 'Arthara live data streams individual IDX stocks, not the composite index. Open a stock (e.g. BBCA) to view its live order book and tape.'
                      : `Subscribed to ${normCode} via Arthara live data. Live order book and running trades appear as market frames arrive.`}
                  </p>
                  <div className="ob-empty-actions">
                    <button type="button" onClick={onOpenSettings}>Settings</button>
                  </div>
                </div>
              ) : (
                <div className="ob-empty ob-empty-compact">
                  <p className="ob-empty-title">
                    {bridgeConnected ? `No live order book for ${normCode}` : 'Waiting for local live feed'}
                  </p>
                  {view?.error ? (
                    <p className="ob-error">{view.error}</p>
                  ) : (
                    <p className="ob-empty-desc">
                      {bridgeConnected
                        ? `No active order book snapshot for ${normCode} yet (or pick an active ticker above). Live tape prints still appear below.`
                        : `Listening on 127.0.0.1:${view?.port ?? 17845}. Push JSON to POST /ingest using the bridge token below.`}
                    </p>
                  )}
                  <div className="ob-empty-actions">
                    {!bridgeConnected && view?.token && (
                      <button type="button" className="btn btn-primary" onClick={copyToken}>
                        {copied ? 'Token copied' : 'Copy token'}
                      </button>
                    )}
                    <button type="button" onClick={onOpenSettings}>Feed settings</button>
                  </div>
                </div>
              )}

              {/* Live Running Trade Mini Tape stacked right beneath the Order Book */}
              <MiniTape code={normCode} ticks={ticks} />
            </>
          )}
        </>
      )}
      {fromAddon && <p className="ob-attribution" data-testid="orderbook-attribution">{ADDON_ATTRIBUTION}</p>}
      {noticeOpen && (
        <DataNoticeDialog
          title={LIVE_BRIDGE_NOTICE_TITLE}
          paragraphs={liveBridgeNoticeParagraphs()}
          cancelLabel="Cancel"
          onAgree={async () => {
            await enableBridge();
            setNoticeOpen(false);
          }}
          onCancel={() => setNoticeOpen(false)}
        />
      )}
    </aside>
  );
}
