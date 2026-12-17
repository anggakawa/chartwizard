// Sleek, compact quick-order widget matching the Vela/TradingView Paper Trading box.
// Supports formatted number display (e.g. 10,000,000), quick equity-% presets on focus, click-to-toggle unit,
// and Scalp/Swing mode awareness with optional Auto SL/TP brackets from the live Setup Check.
import { useMemo, useState } from 'react';
import {
  fmtPaperMoney, fmtPaperQtyLong, paperCurrencyOf, resolveOrderSize, unitOptionsForMarket,
} from '../../shared/paper-sizing';
import { unrealizedPnl } from '../../shared/trading/math';
import { marketOf } from '../../shared/markets';
import type { OrderSide, PaperPosition, SizeUnit } from '../../shared/paper';
import { snapPriceForMarket, type ModeEvaluation, type TradeMode } from '../../shared/signal-check';
import { ChevronDownIcon } from '../icons';
import { fmtPrice } from '../format';

type Props = {
  code: string;
  price: number | null;
  barTime: number | null;
  equity: number;
  isReplay: boolean;
  amount: string;
  unit: SizeUnit;
  tradeMode?: TradeMode;
  onTradeModeChange?(mode: TradeMode): void;
  autoBracket?: boolean;
  onAutoBracketChange?(on: boolean): void;
  setupEval?: ModeEvaluation | null;
  position?: PaperPosition | null;
  onClosePosition?(): void;
  onAmountChange(amount: string): void;
  onUnitChange(unit: SizeUnit): void;
  onMarketOrder(side: OrderSide, qty: number, brackets?: { sl: number | null; tp: number | null }): void;
};

/** Formats a numeric string with thousands commas while preserving trailing decimals while typing. */
function fmtInputNumber(raw: string): string {
  const cleaned = raw.replace(/,/g, '').trim();
  if (cleaned === '') return '';
  const parts = cleaned.split('.');
  const intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return parts.length > 1 ? `${intPart}.${parts[1]}` : intPart;
}

const PCT_PRESETS = [10, 25, 50, 100] as const;

export function QuickOrderCard({
  code, price, barTime, equity, isReplay, amount, unit,
  tradeMode = 'scalp', onTradeModeChange, autoBracket = false, onAutoBracketChange, setupEval = null,
  position = null, onClosePosition,
  onAmountChange, onUnitChange, onMarketOrder,
}: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [focused, setFocused] = useState(false);
  const market = marketOf(code);
  const currency = paperCurrencyOf(code);
  const units = unitOptionsForMarket(market);
  const parsedAmount = Number(amount.replace(/,/g, ''));
  const currentUnit = units.find(u => u.id === unit) ?? units[0];

  const resolved = useMemo(
    () => (price !== null && price > 0 ? resolveOrderSize(code, parsedAmount, unit, price) : null),
    [code, parsedAmount, unit, price],
  );
  const canTrade = price !== null && barTime !== null && resolved !== null && resolved.ok;

  function resolveBracketsFor(side: OrderSide): { sl: number | null; tp: number | null } | undefined {
    if (!autoBracket || !setupEval?.plan || price === null || price <= 0) return undefined;
    const plan = setupEval.plan;
    if (plan.side === side) {
      const sl = snapPriceForMarket(plan.sl, code, side === 'buy' ? 'floor' : 'ceil');
      const tp = snapPriceForMarket(plan.tp1, code, side === 'buy' ? 'ceil' : 'floor');
      return side === 'buy'
        ? { sl: sl < price ? sl : null, tp: tp > price ? tp : null }
        : { sl: sl > price ? sl : null, tp: tp < price ? tp : null };
    }
    // Mirror the mode's risk/reward distance cleanly when taking the opposite side.
    const risk = Math.abs(plan.entry - plan.sl);
    const reward = Math.abs(plan.tp1 - plan.entry);
    if (side === 'buy') {
      const sl = snapPriceForMarket(Math.max(1, price - risk), code, 'floor');
      const tp = snapPriceForMarket(price + reward, code, 'ceil');
      return { sl: sl < price ? sl : null, tp: tp > price ? tp : null };
    }
    const sl = snapPriceForMarket(price + risk, code, 'ceil');
    const tp = snapPriceForMarket(Math.max(1, price - reward), code, 'floor');
    return { sl: sl > price ? sl : null, tp: tp < price ? tp : null };
  }

  function submit(side: OrderSide) {
    if (!canTrade || !resolved || !resolved.ok) return;
    onMarketOrder(side, resolved.qty, resolveBracketsFor(side));
  }

  function cycleUnit() {
    const idx = units.findIndex(u => u.id === unit);
    const next = units[(idx + 1) % units.length];
    onUnitChange(next.id);
  }

  function applyEquityPct(pct: number) {
    if (equity <= 0 || price === null || price <= 0) return;
    const notional = (equity * pct) / 100;
    if (unit === 'notional') {
      onAmountChange(currency === 'IDR' ? String(Math.floor(notional)) : notional.toFixed(2));
    } else if (unit === 'lots') {
      const lots = Math.max(1, Math.floor(notional / (price * 100)));
      onAmountChange(String(lots));
    } else {
      const qty = market === 'CC' ? Number((notional / price).toFixed(4)) : Math.max(1, Math.floor(notional / price));
      onAmountChange(String(qty));
    }
  }

  function handleAmountInput(val: string) {
    // Allow digits, commas, and a single decimal point.
    const raw = val.replace(/,/g, '');
    if (raw === '' || /^\d*\.?\d*$/.test(raw)) onAmountChange(raw);
  }

  const showError = price !== null && resolved !== null && !resolved.ok;
  const plan = setupEval?.plan ?? null;
  const gradeTone = setupEval
    ? setupEval.grade === 'A' ? 'is-a' : setupEval.grade === 'B' ? 'is-b' : setupEval.grade === 'C' ? 'is-c' : 'is-d'
    : '';
  const livePnl = position !== null && price !== null ? unrealizedPnl(position, price) : null;
  const livePriceText = price !== null ? fmtPrice(price) : 'Market';

  return (
    <div
      className={`paper-quick-card${collapsed ? ' is-collapsed' : ''}`}
      data-testid="paper-quick-card"
      onMouseDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
    >
      <div className="paper-quick-head">
        <span className="paper-quick-title">Paper Trading</span>
        <span className={`paper-status-dot${isReplay ? ' is-replay' : ''}`}>
          {isReplay ? 'Replay' : 'Simulated'}
        </span>
        {collapsed && price !== null && <span className="paper-collapsed-px">{livePriceText}</span>}
        {!collapsed && onTradeModeChange && (
          <button
            type="button"
            className="paper-mode-pill"
            data-testid="paper-quick-mode"
            title={`Switch between Scalp and Swing setup mode${setupEval ? ` (${setupEval.verdict})` : ''}`}
            onClick={() => onTradeModeChange(tradeMode === 'scalp' ? 'swing' : 'scalp')}
          >
            <span>{tradeMode === 'scalp' ? 'Scalp' : 'Swing'}</span>
            {setupEval && <b className={`paper-grade-dot ${gradeTone}`}>{setupEval.grade}</b>}
          </button>
        )}
        <button
          type="button"
          className="paper-quick-collapse"
          aria-label={collapsed ? 'Expand paper trading box' : 'Collapse paper trading box'}
          title={collapsed ? 'Expand' : 'Collapse'}
          onClick={() => setCollapsed(c => !c)}
        >
          <ChevronDownIcon size={12} />
        </button>
      </div>
      {!collapsed && (
        <>
          <div className="paper-quick-body">
            <button
              type="button"
              className="paper-btn-sell"
              data-testid="paper-sell-market"
              disabled={!canTrade}
              title={
                price !== null
                  ? `Sell Market @ ${livePriceText}${market === 'IDX' ? ' (Simulated — real IDX does not support shorting)' : ''}`
                  : 'Sell Market'
              }
              onClick={() => submit('sell')}
            >
              <span className="paper-btn-main">Sell</span>
              <span className="paper-btn-sub">{livePriceText}</span>
            </button>

            <div className={`paper-size-center${focused ? ' is-focused' : ''}`}>
              <input
                type="text"
                inputMode="decimal"
                spellCheck={false}
                aria-label="Order amount"
                data-testid="paper-size-input"
                className={fmtInputNumber(amount).length > 7 ? 'is-compact' : undefined}
                value={focused ? amount : fmtInputNumber(amount)}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onChange={e => handleAmountInput(e.target.value)}
              />
              <button
                type="button"
                className="paper-unit-toggle"
                data-testid="paper-size-unit"
                title={`Switch sizing unit (${units.map(u => u.label).join(' / ')})`}
                onMouseDown={e => e.preventDefault()}
                onClick={cycleUnit}
              >
                <span>{currentUnit.label}</span>
                <ChevronDownIcon size={10} />
              </button>
            </div>

            <button
              type="button"
              className="paper-btn-buy"
              data-testid="paper-buy-market"
              disabled={!canTrade}
              title={price !== null ? `Buy Market @ ${livePriceText}` : 'Buy Market'}
              onClick={() => submit('buy')}
            >
              <span className="paper-btn-main">Buy</span>
              <span className="paper-btn-sub">{livePriceText}</span>
            </button>
          </div>

          {focused && (
            <div className="paper-quick-presets" onMouseDown={e => e.preventDefault()}>
              {PCT_PRESETS.map(p => (
                <button key={p} type="button" onClick={() => applyEquityPct(p)}>{p === 100 ? 'Max' : `${p}%`}</button>
              ))}
              {resolved && resolved.ok && (
                <span className="paper-quick-preset-info">{fmtPaperQtyLong(resolved.qty, code)}</span>
              )}
            </div>
          )}

          {!focused && (showError || (resolved && resolved.ok)) && (
            <div className="paper-quick-foot">
              {showError ? (
                <span className="paper-quick-err">{resolved?.error}</span>
              ) : resolved && resolved.ok ? (
                <span className="paper-quick-preview" data-testid="paper-size-preview">
                  {fmtPaperQtyLong(resolved.qty, code)} · {fmtPaperMoney(resolved.notional, currency)}
                </span>
              ) : null}
            </div>
          )}

          {position && livePnl !== null && (
            <div className="paper-quick-pos">
              <span className={`paper-side-tag ${position.side === 'long' ? 'is-long' : 'is-short'}`}>
                {position.side === 'long' ? 'LONG' : 'SHORT'}
              </span>
              <span className={`paper-quick-pos-pnl ${livePnl.pnl >= 0 ? 'up' : 'down'}`}>
                {livePnl.pnl >= 0 ? '+' : ''}{fmtPaperMoney(livePnl.pnl, currency)}
              </span>
              {onClosePosition && (
                <button type="button" className="paper-quick-pos-close" title="Close open position at market" onClick={onClosePosition}>
                  Close
                </button>
              )}
            </div>
          )}

          {onAutoBracketChange && plan && (
            <div className="paper-quick-bracket-row">
              <label className="paper-auto-bracket-toggle" title={`Auto-attach ${tradeMode} SL (${plan.slBasis}) & TP1 on market orders`}>
                <input
                  type="checkbox"
                  checked={autoBracket}
                  onChange={e => onAutoBracketChange(e.target.checked)}
                />
                <span>Auto SL/TP</span>
                <span className={`paper-bracket-pill${autoBracket ? ' is-on' : ''}`}>{autoBracket ? 'ON' : 'OFF'}</span>
              </label>
              <span className={`paper-quick-bracket-meta${autoBracket ? ' is-active' : ''}`}>
                SL {fmtPrice(plan.sl)} · TP {fmtPrice(plan.tp1)} (1:{plan.rr1.toFixed(1)})
              </span>
            </div>
          )}
        </>
      )}
    </div>
  );
}
