// Vela-style right-side Order Panel: account snapshot, inline Market/Limit/Stop ticket with
// IDR/Lots/% equity/Risk sizing, SL/TP quick shortcuts, and card-based Positions/Orders/History tabs.
import { useEffect, useMemo, useState } from 'react';
import { validateBrackets } from '../../shared/paper-engine';
import { prefillPendingPrice, snapBracketPrice, unrealizedPnl } from '../../shared/trading/math';
import {
  fmtPaperMoney, fmtPaperQtyLong, fmtSignedPct, paperCurrencyOf, resolveOrderSize, roundQtyForMarket,
} from '../../shared/paper-sizing';
import { accountSummary, MISTAKE_TAG_PRESETS, SETUP_TAG_PRESETS, tradesToCsv } from '../../shared/paper-stats';
import { idxDateOfEpochMs } from '../../shared/trading/calendar';
import { feeQuote, fromMinor } from '../../shared/trading/money';
import { getFeeSchedule } from '../../shared/trading/rulebook';
import type { FeePresetKind } from '../../shared/trading/types';
import type { PaperBookSettingsPatch, TradingBookInfo } from '../../shared/trading/views';
import { barLabel, dayOf } from '../../shared/bar-time';
import { bareCode, marketOf } from '../../shared/markets';
import { snapToIdxTick, type TickSnapMode } from '../../shared/idx-rules';
import {
  DEFAULT_PAPER_BALANCE, IDX_LOT_SIZE, MAX_TRADE_TAG_LEN, MAX_TRADE_TAGS, PAPER_CURRENCIES,
  type OrderSide, type OrderType, type PaperCurrency, type PaperState, type PaperTrade, type PlaceOrderRequest, type ResetAccountRequest,
} from '../../shared/paper';
import type { TradeMode, TradePlan } from '../../shared/signal-check';
import type { OrderDraftRequest } from '../chart/OrderbookPanel';
import { api } from '../api';
import { fmtPrice } from '../format';
import { orderPlanText } from './order-plan';
import { CloseIcon, DownloadIcon, GearIcon, LockIcon } from '../icons';

type PanelTab = 'order' | 'positions' | 'orders' | 'history';
type QtyMode = 'notional' | 'qty' | 'pct' | 'risk';
type BracketMode = 'price' | 'pct';

const FEE_PRESET_OPTIONS: readonly { id: FeePresetKind; label: string }[] = [
  { id: 'idx-online-standard', label: 'IDX Online Standard · 0.15% / 0.25%' },
  { id: 'idx-component', label: 'IDX Component · broker + levies' },
  { id: 'custom-bps', label: 'Custom buy / sell bps' },
  { id: 'none', label: 'No fees' },
];

type Props = {
  code: string;
  currentPrice: number | null;
  barTime: number | null;
  state: PaperState;
  markPrices: ReadonlyMap<string, number>;
  books?: Record<PaperCurrency, TradingBookInfo>;
  archivedCounts?: Record<PaperCurrency, number>;
  isReplay: boolean;
  /** Blind Drill mode: masks ticker codes and dates in the order panel. */
  hideSymbol?: boolean;
  /** Whether the active chart shows split/dividend-adjusted prices (IDX Fraksi snapping safety rule). */
  adjusted?: boolean;
  showChartWidget: boolean;
  showTradeMarkers?: boolean;
  onShowTradeMarkersChange?(on: boolean): void;
  tradeMode?: TradeMode;
  setupPlan?: TradePlan | null;
  draft?: (OrderDraftRequest & { seq: number }) | null;
  onShowChartWidgetChange(on: boolean): void;
  onPlaceOrder(req: PlaceOrderRequest): Promise<void>;
  onOpenTicker(code: string): void;
  onClosePosition(code: string, price: number): void;
  onUpdateBracket(code: string, which: 'sl' | 'tp', value: number | null): void;
  onCancelOrder(id: string): void;
  onResetAccount(req: ResetAccountRequest): void;
  onUpdateTradeJournal?(tradeId: string, patch: { tags?: string[]; note?: string }): Promise<void>;
  onFocusTrade?(trade: PaperTrade): void;
  onUpdateBookSettings(patch: PaperBookSettingsPatch): Promise<void> | void;
  onClosePanel(): void;
};

const pctToBps = (raw: string, fallback: number): number => {
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 ? Math.min(500, Math.round(v * 100)) : fallback;
};

function fmtCommas(raw: string): string {
  const c = raw.replace(/,/g, '').trim();
  if (c === '') return '';
  const parts = c.split('.');
  const i = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return parts.length > 1 ? `${i}.${parts[1]}` : i;
}

export function OrderPanel({
  code, currentPrice, barTime, state, markPrices, books, archivedCounts, isReplay, hideSymbol = false,
  showChartWidget, showTradeMarkers = true, onShowTradeMarkersChange, tradeMode = 'scalp', setupPlan = null, draft = null,
  onShowChartWidgetChange, onPlaceOrder, onOpenTicker,
  onClosePosition, onUpdateBracket, onCancelOrder, onResetAccount, onUpdateTradeJournal, onFocusTrade, onUpdateBookSettings, onClosePanel,
}: Props) {
  const market = marketOf(code);
  const tickerCurrency = paperCurrencyOf(code);

  const [tab, setTab] = useState<PanelTab>('order');
  const [currency, setCurrency] = useState<PaperCurrency>(tickerCurrency);
  const [side, setSide] = useState<OrderSide>('buy');
  const [orderType, setOrderType] = useState<OrderType>('market');
  const [limitPriceStr, setLimitPriceStr] = useState('');
  const [qtyMode, setQtyMode] = useState<QtyMode>('notional');
  const [qtyInput, setQtyInput] = useState(() => (tickerCurrency === 'IDR' ? '10000000' : '1000'));
  const [qtyFocused, setQtyFocused] = useState(false);
  const [bracketMode, setBracketMode] = useState<BracketMode>('price');
  const [slInput, setSlInput] = useState('');
  const [tpInput, setTpInput] = useState('');
  const [draftTag, setDraftTag] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Journal tags / note attached to a new order.
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [noteInput, setNoteInput] = useState('');
  const [tagsOpen, setTagsOpen] = useState(true);
  const [customTag, setCustomTag] = useState('');

  // Account settings popover (v2 book settings + archive/new-book reset)
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [startBalStr, setStartBalStr] = useState('');
  const [feePreset, setFeePreset] = useState<FeePresetKind>('idx-online-standard');
  const [buyBpsStr, setBuyBpsStr] = useState('15');
  const [sellBpsStr, setSellBpsStr] = useState('25');
  const [dayTrade, setDayTrade] = useState(false);

  // Inline SL/TP editing in Positions tab
  const [editingBracket, setEditingBracket] = useState<{ code: string; which: 'sl' | 'tp'; value: string } | null>(null);
  // Inline journal editing on closed trades in History.
  const [editingTrade, setEditingTrade] = useState<{ id: string; tags: string[]; note: string; custom: string } | null>(null);

  function snapBracket(raw: number, which: 'sl' | 'tp', s: OrderSide, entry: number): number {
    if (market !== 'IDX') return Number(raw.toPrecision(6));
    const side = s === 'buy' ? 'long' : 'short';
    const mode: TickSnapMode = which === 'sl' ? (s === 'buy' ? 'floor' : 'ceil') : (s === 'buy' ? 'ceil' : 'floor');
    const check = (v: number): boolean => {
      try {
        validateBrackets(side, entry, which === 'sl' ? v : null, which === 'tp' ? v : null);
        return true;
      } catch {
        return false;
      }
    };
    const snapped = snapToIdxTick(raw, mode);
    if (check(snapped)) return snapped;
    const nearest = snapToIdxTick(raw, 'nearest');
    if (check(nearest)) return nearest;
    return Number(raw.toPrecision(6));
  }

  // Sync displayed currency and sensible default notional when switching market (e.g. IDX <-> US/Crypto).
  useEffect(() => {
    setCurrency(tickerCurrency);
    if (qtyMode === 'notional') {
      setQtyInput(tickerCurrency === 'IDR' ? '10000000' : market === 'CC' ? '100' : '1000');
    }
    setSlInput('');
    setTpInput('');
    setDraftTag(null);
    setSelectedTags([]);
    setNoteInput('');
    setCustomTag('');
    setEditingTrade(null);
    if (currentPrice !== null) {
      setLimitPriceStr(String(prefillPendingPrice(
        code, side, orderType === 'market' ? 'limit' : orderType, currentPrice,
        barTime !== null ? dayOf(barTime) : idxDateOfEpochMs(Date.now()),
      )));
    }
  }, [code]);

  // Apply an external order draft (e.g. from Setup Check "Load in Order Panel" or clicking a Bid/Offer price).
  useEffect(() => {
    if (!draft || draft.code.toUpperCase() !== code.toUpperCase()) return;
    setTab('order');
    setSide(draft.side);
    setOrderType(draft.orderType);
    if (draft.price !== undefined && draft.price > 0) {
      setLimitPriceStr(String(draft.price));
    }
    setBracketMode('price');
    setSlInput(draft.sl != null && Number.isFinite(draft.sl) ? String(draft.sl) : '');
    setTpInput(draft.tp != null && Number.isFinite(draft.tp) ? String(draft.tp) : '');
    if (draft.qtyMode) setQtyMode(draft.qtyMode);
    if (draft.qtyInput) setQtyInput(draft.qtyInput);
    setDraftTag(draft.modeLabel ?? null);
  }, [draft?.seq, code]);

  const account = state.accounts[currency];
  const book = books?.[currency];
  const archivedCount = archivedCounts?.[currency];
  const feeSchedule = useMemo(
    () => book?.feeSchedule ?? (currency === 'IDR' ? getFeeSchedule('idx-online-standard') : getFeeSchedule('none')),
    [book?.feeSchedule, currency],
  );
  // Orders execute in the ticker's currency book regardless of which wallet tab is being viewed.
  const ticketFeeSchedule = useMemo(
    () => books?.[tickerCurrency]?.feeSchedule
      ?? (tickerCurrency === 'IDR' ? getFeeSchedule('idx-online-standard') : getFeeSchedule('none')),
    [books, tickerCurrency],
  );
  const summary = useMemo(() => accountSummary(state, currency, markPrices), [state, currency, markPrices]);
  const positions = useMemo(() => state.positions.filter(p => p.currency === currency), [state.positions, currency]);
  const orders = useMemo(() => state.orders.filter(o => o.currency === currency), [state.orders, currency]);
  const trades = useMemo(() => state.trades.filter(t => t.currency === currency), [state.trades, currency]);

  const tickerAccount = state.accounts[tickerCurrency];
  const idxLongOnlyOn = market === 'IDX' && (tickerAccount.idxLongOnly ?? tickerCurrency === 'IDR');
  const codePos = state.positions.find(p => p.currency === tickerCurrency && p.code.toUpperCase() === code.toUpperCase()) ?? null;
  const heldLongQty = codePos?.side === 'long' ? codePos.qty : 0;
  const sellLocked = idxLongOnlyOn && side === 'sell' && heldLongQty <= 0;
  const displaySym = (c: string): string => (hideSymbol ? '••••' : bareCode(c));
  const displayDate = (t: number): string => (hideSymbol ? '••••-••-••' : barLabel(t));

  function toggleTag(tag: string) {
    setSelectedTags(prev => (prev.includes(tag)
      ? prev.filter(t => t !== tag)
      : prev.length >= MAX_TRADE_TAGS ? prev : [...prev, tag]));
  }

  function addCustomTag() {
    const tag = customTag.trim().slice(0, MAX_TRADE_TAG_LEN);
    if (tag === '') return;
    if (!selectedTags.includes(tag) && selectedTags.length < MAX_TRADE_TAGS) setSelectedTags(prev => [...prev, tag]);
    setCustomTag('');
  }

  // Total open notional exposure for the wallet.
  const marginUsed = useMemo(
    () => positions.reduce((sum, p) => sum + p.qty * (markPrices.get(p.code) ?? p.avgEntry), 0),
    [positions, markPrices],
  );

  const execPrice = orderType === 'market' ? (currentPrice ?? 0) : Number(limitPriceStr.replace(/,/g, ''));
  const dir = side === 'buy' ? 1 : -1;
  const ruleDate = barTime !== null ? dayOf(barTime) : idxDateOfEpochMs(Date.now());
  const bracketSide = side === 'buy' ? 'long' : 'short';

  // Resolve SL and TP prices from either direct price or % offset, snapped to the IDX tick grid.
  const slPrice = useMemo(() => {
    const raw = slInput.trim().replace(/,/g, '');
    if (raw === '') return null;
    const v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) return NaN;
    if (bracketMode === 'price') return snapBracketPrice(code, bracketSide, 'sl', v, execPrice > 0 ? execPrice : v, ruleDate);
    if (execPrice <= 0) return NaN;
    const pct = Number((execPrice * (1 - dir * (v / 100))).toPrecision(6));
    return snapBracketPrice(code, bracketSide, 'sl', pct, execPrice, ruleDate);
  }, [slInput, bracketMode, execPrice, dir, code, bracketSide, ruleDate]);

  const tpPrice = useMemo(() => {
    const raw = tpInput.trim().replace(/,/g, '');
    if (raw === '') return null;
    const v = Number(raw);
    if (!Number.isFinite(v) || v <= 0) return NaN;
    if (bracketMode === 'price') return snapBracketPrice(code, bracketSide, 'tp', v, execPrice > 0 ? execPrice : v, ruleDate);
    if (execPrice <= 0) return NaN;
    const pct = Number((execPrice * (1 + dir * (v / 100))).toPrecision(6));
    return snapBracketPrice(code, bracketSide, 'tp', pct, execPrice, ruleDate);
  }, [tpInput, bracketMode, execPrice, dir, code, bracketSide, ruleDate]);

  // Resolve quantity from the 4 sizing modes (`notional`, `qty`, `pct`, `risk`).
  const walletEquity = accountSummary(state, tickerCurrency, markPrices).equity;
  const resolved = useMemo(() => {
    if (!Number.isFinite(execPrice) || execPrice <= 0) return { ok: false as const, error: 'No valid market price' };
    const val = Number(qtyInput.replace(/,/g, ''));
    if (!Number.isFinite(val) || val <= 0) return { ok: false as const, error: 'Enter a positive amount' };

    if (qtyMode === 'notional') return resolveOrderSize(code, val, 'notional', execPrice);
    if (qtyMode === 'qty') return resolveOrderSize(code, val, market === 'IDX' ? 'lots' : 'units', execPrice);
    if (qtyMode === 'pct') {
      const notional = (Math.max(0, walletEquity) * val) / 100;
      return resolveOrderSize(code, notional, 'notional', execPrice);
    }
    // Risk mode: risk `val`% of equity using distance from entry to Stop Loss.
    if (slPrice === null || !Number.isFinite(slPrice)) {
      return { ok: false as const, error: 'Set a Stop Loss below to size by Risk %' };
    }
    const riskPerUnit = Math.abs(execPrice - slPrice);
    if (riskPerUnit <= 0) return { ok: false as const, error: 'Stop Loss must differ from entry price' };
    const riskMoney = (Math.max(0, walletEquity) * val) / 100;
    const rawUnits = riskMoney / riskPerUnit;
    if (market === 'IDX') {
      const lots = Math.floor(rawUnits / IDX_LOT_SIZE);
      if (lots < 1) return { ok: false as const, error: 'Risk amount is smaller than 1 lot' };
      const qty = lots * IDX_LOT_SIZE;
      return { ok: true as const, qty, notional: qty * execPrice };
    }
    const qty = roundQtyForMarket(rawUnits, market);
    if (qty <= 0) return { ok: false as const, error: 'Risk amount is too small' };
    return { ok: true as const, qty, notional: qty * execPrice };
  }, [code, market, execPrice, qtyInput, qtyMode, walletEquity, slPrice]);

  const validationError = useMemo(() => {
    if (currentPrice === null || barTime === null) return 'No bars loaded on active chart';
    if (!Number.isFinite(execPrice) || execPrice <= 0) return 'Enter a valid order price';
    if (idxLongOnlyOn && side === 'sell') {
      if (heldLongQty <= 0) return 'IDX long-only mode is enabled (no short selling)';
      if (resolved.ok && resolved.qty > heldLongQty + 1e-9) return 'IDX long-only mode is enabled (no short selling)';
    }
    if (orderType === 'limit') {
      if (side === 'buy' && execPrice >= currentPrice) return `Buy Limit must be below ${fmtPrice(currentPrice)}`;
      if (side === 'sell' && execPrice <= currentPrice) return `Sell Limit must be above ${fmtPrice(currentPrice)}`;
    } else if (orderType === 'stop') {
      if (side === 'buy' && execPrice <= currentPrice) return `Buy Stop must be above ${fmtPrice(currentPrice)}`;
      if (side === 'sell' && execPrice >= currentPrice) return `Sell Stop must be below ${fmtPrice(currentPrice)}`;
    }
    if (slPrice !== null) {
      if (!Number.isFinite(slPrice) || slPrice <= 0) return 'Invalid Stop Loss';
      if (side === 'buy' && slPrice >= execPrice) return 'Long Stop Loss must be below entry';
      if (side === 'sell' && slPrice <= execPrice) return 'Short Stop Loss must be above entry';
    }
    if (tpPrice !== null) {
      if (!Number.isFinite(tpPrice) || tpPrice <= 0) return 'Invalid Take Profit';
      if (side === 'buy' && tpPrice <= execPrice) return 'Long Take Profit must be above entry';
      if (side === 'sell' && tpPrice >= execPrice) return 'Short Take Profit must be below entry';
    }
    if (!resolved.ok) return resolved.error;
    return null;
  }, [currentPrice, barTime, execPrice, orderType, side, slPrice, tpPrice, resolved, idxLongOnlyOn, heldLongQty]);

  function switchOrderType(t: OrderType) {
    setOrderType(t);
    if (currentPrice !== null && t !== 'market') {
      setLimitPriceStr(String(prefillPendingPrice(
        code, side, t, currentPrice, barTime !== null ? dayOf(barTime) : idxDateOfEpochMs(Date.now()),
      )));
    }
  }

  function switchSide(s: OrderSide) {
    if (s === 'sell' && idxLongOnlyOn && heldLongQty <= 0) return;
    setSide(s);
    if (currentPrice !== null && orderType !== 'market') {
      setLimitPriceStr(String(prefillPendingPrice(
        code, s, orderType, currentPrice, barTime !== null ? dayOf(barTime) : idxDateOfEpochMs(Date.now()),
      )));
    }
  }

  function switchQtyMode(m: QtyMode) {
    setQtyMode(m);
    if (m === 'notional') setQtyInput(tickerCurrency === 'IDR' ? '10000000' : market === 'CC' ? '100' : '1000');
    else if (m === 'qty') setQtyInput(market === 'IDX' ? '10' : market === 'US' ? '10' : '1');
    else if (m === 'pct') setQtyInput('10');
    else setQtyInput('1');
  }

  function applyQuickBracket(which: 'sl' | 'tp', pct: number) {
    if (bracketMode === 'pct') {
      if (which === 'sl') setSlInput(String(pct));
      else setTpInput(String(pct));
      return;
    }
    if (execPrice <= 0) return;
    const raw = which === 'sl'
      ? Number((execPrice * (1 - dir * (pct / 100))).toPrecision(6))
      : Number((execPrice * (1 + dir * (pct / 100))).toPrecision(6));
    const px = snapBracketPrice(code, bracketSide, which, raw, execPrice, ruleDate);
    if (which === 'sl') setSlInput(String(px));
    else setTpInput(String(px));
  }

  function applyPlanBrackets() {
    if (!setupPlan) return;
    const refPrice = execPrice > 0 ? execPrice : (currentPrice ?? setupPlan.entry);
    setBracketMode('price');
    setSide(setupPlan.side);
    setSlInput(String(snapBracket(setupPlan.sl, 'sl', setupPlan.side, refPrice)));
    setTpInput(String(snapBracket(setupPlan.tp1, 'tp', setupPlan.side, refPrice)));
    setDraftTag(setupPlan.mode === 'scalp' ? 'Scalp Plan' : 'Swing Plan');
  }

  async function submitOrder(e: React.FormEvent) {
    e.preventDefault();
    if (validationError || !resolved.ok || currentPrice === null || barTime === null || submitting) return;
    setSubmitting(true);
    try {
      await onPlaceOrder({
        code,
        side,
        orderType,
        qty: resolved.qty,
        price: execPrice,
        currentPrice,
        barTime,
        sl: slPrice,
        tp: tpPrice,
        ...(selectedTags.length > 0 ? { tags: selectedTags } : {}),
        ...(noteInput.trim() !== '' ? { note: noteInput.trim() } : {}),
      });
    } finally {
      setSubmitting(false);
    }
  }

  function openSettings() {
    setStartBalStr(String(account.startingBalance));
    setFeePreset(feeSchedule.id);
    setBuyBpsStr(String(feeSchedule.buyBps));
    setSellBpsStr(String(feeSchedule.sellBps));
    setDayTrade(book?.settlementPolicy === 'day-trade');
    setSettingsOpen(s => !s);
  }

  const customBuyBps = Number(buyBpsStr);
  const customSellBps = Number(sellBpsStr);
  const settingsInvalid = feePreset === 'custom-bps' && (
    !Number.isFinite(customBuyBps) || !Number.isFinite(customSellBps) || customBuyBps < 0 || customSellBps < 0
    || customBuyBps > 500 || customSellBps > 500
  );

  function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (settingsInvalid) return;
    void onUpdateBookSettings({
      currency,
      feePreset,
      ...(feePreset === 'custom-bps' || feePreset === 'legacy-bps' ? { buyBps: customBuyBps, sellBps: customSellBps } : {}),
      ...(currency === 'IDR' ? { dayTrade } : {}),
    });
    setSettingsOpen(false);
  }

  function applyReset(e: React.FormEvent) {
    e.preventDefault();
    if (settingsInvalid) return;
    const bal = Number(startBalStr.replace(/,/g, ''));
    const startingBalance = Number.isFinite(bal) && bal > 0 ? bal : DEFAULT_PAPER_BALANCE[currency];
    onResetAccount({
      currency,
      startingBalance,
      feePreset,
      ...(feePreset === 'custom-bps' || feePreset === 'legacy-bps' ? { buyBps: customBuyBps, sellBps: customSellBps } : {}),
      ...(currency === 'IDR' ? { dayTrade } : {}),
    });
    setSettingsOpen(false);
  }

  function commitBracketEdit() {
    if (!editingBracket) return;
    const raw = editingBracket.value.trim();
    const num = raw === '' ? null : Number(raw);
    if (raw === '' || (Number.isFinite(num) && (num as number) > 0)) {
      onUpdateBracket(editingBracket.code, editingBracket.which, num);
    }
    setEditingBracket(null);
  }

  function exportHistory() {
    if (trades.length === 0) return;
    api.exportCsv(tradesToCsv(trades), `paper-trades-${currency.toLowerCase()}${isReplay ? '-replay' : ''}.csv`).catch(() => {});
  }

  function toggleEditTradeTag(tag: string) {
    setEditingTrade(prev => {
      if (!prev) return prev;
      if (prev.tags.includes(tag)) return { ...prev, tags: prev.tags.filter(t => t !== tag) };
      if (prev.tags.length >= MAX_TRADE_TAGS) return prev;
      return { ...prev, tags: [...prev.tags, tag] };
    });
  }

  function addEditTradeCustomTag() {
    setEditingTrade(prev => {
      if (!prev) return prev;
      const tag = prev.custom.trim().slice(0, MAX_TRADE_TAG_LEN);
      if (tag === '') return prev;
      const tags = prev.tags.includes(tag) || prev.tags.length >= MAX_TRADE_TAGS ? prev.tags : [...prev.tags, tag];
      return { ...prev, tags, custom: '' };
    });
  }

  const presets: { label: string; value: string }[] = qtyMode === 'notional'
    ? (tickerCurrency === 'IDR'
      ? [{ label: 'Rp5M', value: '5000000' }, { label: 'Rp10M', value: '10000000' }, { label: 'Rp25M', value: '25000000' }, { label: 'Rp50M', value: '50000000' }]
      : [{ label: '$100', value: '100' }, { label: '$500', value: '500' }, { label: '$1K', value: '1000' }, { label: '$5K', value: '5000' }])
    : qtyMode === 'qty'
      ? (market === 'IDX'
        ? [{ label: '5L', value: '5' }, { label: '10L', value: '10' }, { label: '25L', value: '25' }, { label: '50L', value: '50' }]
        : [{ label: '1', value: '1' }, { label: '5', value: '5' }, { label: '10', value: '10' }, { label: '50', value: '50' }])
      : qtyMode === 'pct'
        ? [{ label: '5%', value: '5' }, { label: '10%', value: '10' }, { label: '25%', value: '25' }, { label: '50%', value: '50' }]
        : [{ label: '0.5%', value: '0.5' }, { label: '1%', value: '1' }, { label: '2%', value: '2' }, { label: '3%', value: '3' }];

  const eqPct = resolved.ok && walletEquity > 0 ? (resolved.notional / walletEquity) * 100 : 0;
  const estimatedFee = useMemo(() => {
    if (!resolved.ok || execPrice <= 0) return null;
    const quote = feeQuote({ code, side, qty: resolved.qty, price: execPrice, feeSchedule: ticketFeeSchedule, currency: tickerCurrency });
    return { ...quote, totalMajor: fromMinor(quote.total, tickerCurrency) };
  }, [resolved, execPrice, ticketFeeSchedule, side, code, tickerCurrency]);
  const riskMoney = resolved.ok && slPrice !== null && Number.isFinite(slPrice)
    ? Math.abs(execPrice - slPrice) * resolved.qty : null;
  const rewardMoney = resolved.ok && tpPrice !== null && Number.isFinite(tpPrice)
    ? Math.abs(tpPrice - execPrice) * resolved.qty : null;
  const rrRatio = riskMoney && rewardMoney && riskMoney > 0 ? rewardMoney / riskMoney : null;

  const qtyUnitLabel = market === 'IDX' ? 'Lots' : market === 'US' ? 'Shares' : bareCode(code).split('-')[0];
  const ctaLabel = resolved.ok
    ? `${side === 'buy' ? 'Buy' : 'Sell'} ${fmtPaperQtyLong(resolved.qty, code)} ${displaySym(code)} ${orderType === 'market' ? 'at market' : `${orderType} @ ${fmtPrice(execPrice)}`}`
    : `${side === 'buy' ? 'Buy' : 'Sell'} ${displaySym(code)}`;

  const unrealClass = summary.unrealizedPnl > 0 ? 'up' : summary.unrealizedPnl < 0 ? 'down' : '';
  const realClass = summary.realizedPnl > 0 ? 'up' : summary.realizedPnl < 0 ? 'down' : '';

  return (
    <aside className="order-panel" data-testid="paper-order-panel" aria-label="Paper trading order panel">
      {/* Top header */}
      <div className="op-head">
        <span className="op-title">Order panel</span>
        <div className="seg op-cur-seg" role="group" aria-label="Wallet currency">
          {PAPER_CURRENCIES.map(c => (
            <button key={c} type="button" aria-pressed={currency === c} onClick={() => setCurrency(c)}>{c}</button>
          ))}
        </div>
        <div className="op-head-actions">
          <div className="paper-settings-wrap">
            <button type="button" className="icon-btn" data-testid="paper-account-settings" title="Account settings & reset"
              aria-label="Account settings and reset" onClick={openSettings}>
              <GearIcon size={14} />
            </button>
            {settingsOpen && (
              <form className="op-settings-pop" data-testid="paper-settings-pop" onSubmit={saveSettings}>
                <div className="paper-settings-title">{book?.name ?? `${currency} Paper Book`}</div>
                <label>
                  <span>Fee schedule</span>
                  <select
                    data-testid="paper-fee-preset"
                    value={feePreset}
                    onChange={e => setFeePreset(e.target.value as FeePresetKind)}
                  >
                    {FEE_PRESET_OPTIONS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                    {feePreset === 'legacy-bps' && <option value="legacy-bps">Legacy commission</option>}
                  </select>
                </label>
                {feePreset === 'custom-bps' && (
                  <div className="op-settings-grid">
                    <label>
                      <span>Buy (bps)</span>
                      <input type="number" step="0.01" min="0" max="500" value={buyBpsStr} onChange={e => setBuyBpsStr(e.target.value)} />
                    </label>
                    <label>
                      <span>Sell (bps)</span>
                      <input type="number" step="0.01" min="0" max="500" value={sellBpsStr} onChange={e => setSellBpsStr(e.target.value)} />
                    </label>
                  </div>
                )}
                {currency === 'IDR' && (
                  <label className="op-toggle-row">
                    <input
                      type="checkbox"
                      data-testid="paper-day-trade"
                      checked={dayTrade}
                      onChange={e => setDayTrade(e.target.checked)}
                    />
                    <span>
                      <b>Day trade</b>
                      <small>{dayTrade ? 'Same-day exits and unsettled proceeds allowed.' : 'Strict cash T+2: same-day sell disabled.'}</small>
                    </span>
                  </label>
                )}
                {book !== undefined && (
                  <div className="op-settings-meta">
                    {book.name} · rulebook {book.rulebookVersion}
                    {(archivedCount !== undefined && archivedCount > 0) ? ` · ${archivedCount} archived` : ''}
                  </div>
                )}
                {settingsInvalid && <div className="paper-settings-warn">Fees must be between 0 and 500 bps.</div>}
                <div className="paper-settings-btns">
                  <button type="button" onClick={() => setSettingsOpen(false)}>Cancel</button>
                  <button type="submit" className="btn-primary" data-testid="paper-save-settings" disabled={settingsInvalid}>Save settings</button>
                </div>
                <div className="op-settings-divider" />
                <label>
                  <span>Starting balance for a new book ({currency})</span>
                  <input type="number" step="any" min="1" value={startBalStr} onChange={e => setStartBalStr(e.target.value)} />
                </label>
                <div className="paper-settings-warn">
                  Starts a new {currency} book with the fee and day-trade settings above. The current book is archived; its history is kept.
                </div>
                <div className="paper-settings-btns">
                  <button type="button" className="btn-primary" data-testid="paper-reset-confirm" onClick={applyReset}>
                    Archive &amp; new {currency} book
                  </button>
                </div>
              </form>
            )}
          </div>
          <button type="button" className="icon-btn" title="Close order panel" aria-label="Close order panel" onClick={onClosePanel}>
            <CloseIcon size={14} />
          </button>
        </div>
      </div>

      {/* Account snapshot card (matching Vela's 2x2 account summary) */}
      <div className="op-account" data-testid="paper-metrics">
        <div className="op-account-badge-row">
          <span className={`op-mode-tag${isReplay ? ' is-replay' : ''}`}>{isReplay ? 'Replay' : 'Paper'}</span>
          <span className="op-mode-sub">{isReplay ? 'Sandboxed replay wallet' : 'Simulated, not real money'}</span>
        </div>
        {!isReplay && book !== undefined && (
          <div className="op-policy-line" data-testid="paper-book-policy">
            {book.settlementPolicy === 'day-trade'
              ? 'Day trade · same-day exits enabled'
              : book.settlementPolicy === 'cash-t2'
                ? 'IDX Cash T+2 · strict settlement'
                : 'Instant settlement'}
            {' · '}{book.feeSchedule.label}
          </div>
        )}
        <div className="op-account-grid">
          <div className="op-stat">
            <span>Balance</span>
            <b>{fmtPaperMoney(summary.balance, currency)}</b>
          </div>
          <div className="op-stat">
            <span>Equity</span>
            <b data-testid="paper-equity">{fmtPaperMoney(summary.equity, currency)}</b>
          </div>
          <div className="op-stat">
            <span>Open P&amp;L</span>
            <b className={unrealClass}>{fmtPaperMoney(summary.unrealizedPnl, currency, true)}</b>
          </div>
          <div className="op-stat">
            <span>Realized</span>
            <b className={realClass}>{fmtPaperMoney(summary.realizedPnl, currency, true)}</b>
          </div>
        </div>
        <div className="op-margin-line">
          Exposure {fmtPaperMoney(marginUsed, currency)} of {fmtPaperMoney(summary.equity, currency)}
        </div>
        {!isReplay && book !== undefined && (
          <div className="op-margin-line" data-testid="paper-cash-line">
            Settled {fmtPaperMoney(book.summary.settledBalance, currency)} · Available {fmtPaperMoney(book.summary.availableCash, currency)}
          </div>
        )}
      </div>

      {/* Inner navigation tabs */}
      <div className="op-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'order'} onClick={() => setTab('order')}>Order</button>
        <button type="button" role="tab" aria-selected={tab === 'positions'} onClick={() => setTab('positions')}>
          Positions <span className="op-tab-cnt">{positions.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'orders'} onClick={() => setTab('orders')}>
          Orders <span className="op-tab-cnt">{orders.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'history'} onClick={() => setTab('history')}>
          History <span className="op-tab-cnt">{trades.length}</span>
        </button>
      </div>

      {/* Scrollable body */}
      <div className="op-body">
        {tab === 'order' && (
          <form className="op-form" onSubmit={submitOrder}>
            <div className="op-symbol-row">
              <span className="op-symbol">{displaySym(code)}</span>
              {draftTag && <span className="op-draft-pill">{draftTag}</span>}
              <span className="op-price">{currentPrice !== null ? fmtPrice(currentPrice) : '—'}</span>
            </div>

            <div className="op-sides">
              <button
                type="button"
                className={`op-side-btn is-sell${side === 'sell' ? ' is-selected' : ''}`}
                data-testid="op-side-sell"
                disabled={sellLocked}
                title={sellLocked ? 'IDX long-only mode is enabled (no short selling)' : undefined}
                onClick={() => switchSide('sell')}
              >
                {sellLocked && <LockIcon size={11} />}Sell
              </button>
              <button type="button" className={`op-side-btn is-buy${side === 'buy' ? ' is-selected' : ''}`}
                onClick={() => switchSide('buy')}>Buy</button>
            </div>
            {market === 'IDX' && idxLongOnlyOn && (
              <div className="op-longonly-hint" data-testid="op-idx-longonly-hint">
                <LockIcon size={11} />
                <span>
                  IDX long-only
                  {heldLongQty > 0 ? ` · sell up to ${fmtPaperQtyLong(heldLongQty, code)} to close` : ' · no short selling'}
                </span>
              </div>
            )}

            <div className="op-types" role="group" aria-label="Order type">
              {(['market', 'limit', 'stop'] as const).map(t => (
                <button key={t} type="button" aria-pressed={orderType === t} onClick={() => switchOrderType(t)}>
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </button>
              ))}
            </div>

            {orderType !== 'market' && (
              <div className="op-field">
                <div className="op-field-head">
                  <span>{orderType === 'limit' ? 'Limit price' : 'Stop price'}</span>
                  <span className="op-field-hint">Last {currentPrice !== null ? fmtPrice(currentPrice) : '—'}</span>
                </div>
                <input
                  type="text"
                  inputMode="decimal"
                  className="op-big-input"
                  value={limitPriceStr}
                  onChange={e => setLimitPriceStr(e.target.value)}
                />
              </div>
            )}

            <div className="op-field">
              <div className="op-field-head">
                <span>Quantity</span>
                <span className="op-field-hint">
                  {qtyMode === 'notional' ? tickerCurrency : qtyMode === 'qty' ? qtyUnitLabel : qtyMode === 'pct' ? '% equity' : '% risk'}
                </span>
              </div>
              <div className="op-mode-pills">
                <button type="button" aria-pressed={qtyMode === 'notional'} onClick={() => switchQtyMode('notional')}>{tickerCurrency}</button>
                <button type="button" aria-pressed={qtyMode === 'qty'} onClick={() => switchQtyMode('qty')}>{qtyUnitLabel}</button>
                <button type="button" aria-pressed={qtyMode === 'pct'} onClick={() => switchQtyMode('pct')}>% equity</button>
                <button type="button" aria-pressed={qtyMode === 'risk'} onClick={() => switchQtyMode('risk')}>Risk</button>
              </div>
              <input
                type="text"
                inputMode="decimal"
                className="op-big-input"
                data-testid="op-qty-input"
                value={qtyFocused ? qtyInput : fmtCommas(qtyInput)}
                onFocus={() => setQtyFocused(true)}
                onBlur={() => setQtyFocused(false)}
                onChange={e => {
                  const raw = e.target.value.replace(/,/g, '');
                  if (raw === '' || /^\d*\.?\d*$/.test(raw)) setQtyInput(raw);
                }}
              />
              <div className="op-preset-chips">
                {presets.map(p => (
                  <button key={p.label} type="button" onClick={() => setQtyInput(p.value)}>{p.label}</button>
                ))}
              </div>
              {resolved.ok && (
                <div className="op-calc-line">
                  Order value ≈ {fmtPaperMoney(resolved.notional, tickerCurrency)} · {eqPct.toFixed(1)}% of equity · {fmtPaperQtyLong(resolved.qty, code)}
                </div>
              )}
              {estimatedFee !== null && (
                <div className="op-fee-line" data-testid="paper-fee-estimate">
                  Est. fee {fmtPaperMoney(estimatedFee.totalMajor, tickerCurrency)} · {ticketFeeSchedule.label}
                  {ticketFeeSchedule.statutory && (
                    <span className="op-fee-breakdown">
                      {' '}(broker {fmtPaperMoney(fromMinor(estimatedFee.broker, tickerCurrency), tickerCurrency)}
                      {' + '}levy/tax {fmtPaperMoney(fromMinor(estimatedFee.total - estimatedFee.broker, tickerCurrency), tickerCurrency)})
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="op-field">
              <div className="op-mode-pills op-bracket-modes">
                <button type="button" aria-pressed={bracketMode === 'price'} onClick={() => setBracketMode('price')}>Price</button>
                <button type="button" aria-pressed={bracketMode === 'pct'} onClick={() => setBracketMode('pct')}>%</button>
                {setupPlan && (
                  <button
                    type="button"
                    className="op-auto-plan-btn"
                    title={`Apply ${tradeMode === 'scalp' ? 'Scalp' : 'Swing'} SL (${setupPlan.slBasis}) & TP1`}
                    onClick={applyPlanBrackets}
                  >
                    Use {tradeMode === 'scalp' ? 'Scalp' : 'Swing'}
                  </button>
                )}
              </div>
              <div className="op-brackets-grid">
                <div className="op-bracket-box">
                  <span className="op-bracket-lbl">Stop loss</span>
                  <div className="op-bracket-input-wrap">
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="Optional"
                      value={slInput}
                      onChange={e => setSlInput(e.target.value)}
                    />
                    <button type="button" className="op-use-btn" onClick={() => applyQuickBracket('sl', 2)}>Use 2%</button>
                  </div>
                </div>
                <div className="op-bracket-box">
                  <span className="op-bracket-lbl">Take profit</span>
                  <div className="op-bracket-input-wrap">
                    <input
                      type="text"
                      inputMode="decimal"
                      placeholder="Optional"
                      value={tpInput}
                      onChange={e => setTpInput(e.target.value)}
                    />
                    <button type="button" className="op-use-btn" onClick={() => applyQuickBracket('tp', 5)}>Use 5%</button>
                  </div>
                </div>
              </div>
              {(riskMoney !== null || rewardMoney !== null) && (
                <div className="op-rr-line">
                  {riskMoney !== null && <span className="down">Risk −{fmtPaperMoney(riskMoney, tickerCurrency)}</span>}
                  {rewardMoney !== null && <span className="up">Target +{fmtPaperMoney(rewardMoney, tickerCurrency)}</span>}
                  {rrRatio !== null && <span className="op-rr-badge">R:R 1:{rrRatio.toFixed(1)}</span>}
                </div>
              )}
            </div>

            <div className="op-tags-section">
              <button
                type="button"
                className="op-tags-toggle"
                data-testid="op-tags-toggle"
                aria-expanded={tagsOpen}
                onClick={() => setTagsOpen(o => !o)}
              >
                <span>Setup / mistake tags</span>
                {selectedTags.length > 0 && <span className="op-tags-count">{selectedTags.length}</span>}
              </button>
              {tagsOpen && (
                <div className="op-tags-body">
                  <div className="op-tag-group">
                    <span className="op-tag-lbl">Setups</span>
                    <div className="op-tag-chips">
                      {SETUP_TAG_PRESETS.map(tag => (
                        <button
                          key={tag}
                          type="button"
                          className={`op-tag-chip${selectedTags.includes(tag) ? ' is-on' : ''}`}
                          aria-pressed={selectedTags.includes(tag)}
                          onClick={() => toggleTag(tag)}
                        >
                          {tag}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="op-tag-group">
                    <span className="op-tag-lbl">Mistakes</span>
                    <div className="op-tag-chips">
                      {MISTAKE_TAG_PRESETS.map(tag => (
                        <button
                          key={tag}
                          type="button"
                          className={`op-tag-chip is-mistake${selectedTags.includes(tag) ? ' is-on' : ''}`}
                          aria-pressed={selectedTags.includes(tag)}
                          onClick={() => toggleTag(tag)}
                        >
                          {tag}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="op-tag-custom">
                    <input
                      type="text"
                      className="paper-inline-input"
                      placeholder="Add custom tag"
                      aria-label="Add custom tag"
                      maxLength={MAX_TRADE_TAG_LEN}
                      value={customTag}
                      onChange={e => setCustomTag(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addCustomTag(); }
                      }}
                    />
                    <button type="button" className="paper-drawer-btn" onClick={addCustomTag}>Add</button>
                  </div>
                  <input
                    type="text"
                    className="op-note-input"
                    data-testid="op-trade-note"
                    placeholder="Trade note (optional)"
                    aria-label="Trade note"
                    maxLength={500}
                    value={noteInput}
                    onChange={e => setNoteInput(e.target.value)}
                  />
                </div>
              )}
            </div>

            {validationError && <div className="op-error">{validationError}</div>}

            <button
              type="submit"
              className={`op-cta ${side === 'buy' ? 'is-buy' : 'is-sell'}`}
              data-testid="op-submit-order"
              disabled={validationError !== null || submitting}
            >
              {ctaLabel}
            </button>

            <div className="op-footnote">
              Paper — fills are simulated.
              {market === 'IDX' && side === 'sell' && (idxLongOnlyOn
                ? ' IDX long-only: selling reduces or closes your long position.'
                : ' IDX does not offer short selling in practice.')}
            </div>
          </form>
        )}

        {tab === 'positions' && (
          <div className="op-list" data-testid="paper-positions-table">
            {positions.length === 0 ? (
              <div className="op-empty">
                No open {currency} positions yet. Place a trade from the Order tab or the chart&apos;s quick box.
              </div>
            ) : positions.map(p => {
              const mark = markPrices.get(p.code) ?? p.avgEntry;
              const { pnl, pct } = unrealizedPnl(p, mark);
              const cls = pnl > 0 ? 'up' : pnl < 0 ? 'down' : '';
              const renderEdit = (which: 'sl' | 'tp', val: number | null) => {
                const isEdit = editingBracket?.code === p.code && editingBracket.which === which;
                if (isEdit) {
                  return (
                    <input
                      type="number"
                      step="any"
                      className="paper-inline-input"
                      autoFocus
                      value={editingBracket.value}
                      onChange={e => setEditingBracket({ ...editingBracket, value: e.target.value })}
                      onBlur={commitBracketEdit}
                      onKeyDown={e => {
                        if (e.key === 'Enter') commitBracketEdit();
                        if (e.key === 'Escape') setEditingBracket(null);
                      }}
                    />
                  );
                }
                return (
                  <span className="paper-bracket-cell">
                    <button
                      type="button"
                      className="op-bracket-chip"
                      onClick={() => setEditingBracket({ code: p.code, which, value: val !== null ? String(val) : '' })}
                    >
                      {which.toUpperCase()} {val !== null ? fmtPrice(val) : '+'}
                    </button>
                    {val !== null && (
                      <button type="button" className="paper-mini-x" title={`Clear ${which.toUpperCase()}`}
                        onClick={() => onUpdateBracket(p.code, which, null)}>×</button>
                    )}
                  </span>
                );
              };
              return (
                <div key={p.id} className="op-card">
                  <div className="op-card-top">
                    <button type="button" className="link-btn op-card-sym" onClick={() => onOpenTicker(p.code)}>
                      {displaySym(p.code)}
                    </button>
                    <span className={`paper-side-tag ${p.side === 'long' ? 'is-long' : 'is-short'}`}>
                      {p.side === 'long' ? 'Long' : 'Short'}
                    </span>
                    <span className={`op-card-pnl ${cls}`}>
                      {fmtPaperMoney(pnl, currency, true)} ({fmtSignedPct(pct)})
                    </span>
                  </div>
                  <div className="op-card-meta">
                    <span>{fmtPaperQtyLong(p.qty, p.code)}</span>
                    <span>Avg {fmtPrice(p.avgEntry)}</span>
                    <span>Mark {fmtPrice(mark)}</span>
                  </div>
                  <div className="op-card-actions">
                    <div className="op-card-brackets">
                      {renderEdit('sl', p.sl)}
                      {renderEdit('tp', p.tp)}
                    </div>
                    <button type="button" className="paper-close-btn" onClick={() => onClosePosition(p.code, mark)}>Close</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {tab === 'orders' && (
          <div className="op-list" data-testid="paper-orders-table">
            {orders.length === 0 ? (
              <div className="op-empty">
                No pending {currency} orders. Choose Limit or Stop in the Order tab, or click + on the chart&apos;s price axis.
              </div>
            ) : orders.map(o => (
              <div key={o.id} className="op-card">
                <div className="op-card-top">
                  <button type="button" className="link-btn op-card-sym" onClick={() => onOpenTicker(o.code)}>
                    {displaySym(o.code)}
                  </button>
                  <span className={`paper-side-tag ${o.side === 'buy' ? 'is-long' : 'is-short'}`}>
                    {o.side === 'buy' ? 'Buy' : 'Sell'} {o.orderType === 'limit' ? 'Limit' : 'Stop'}
                  </span>
                  <span className="op-card-price">@ {fmtPrice(o.price)}</span>
                </div>
                <div className="op-card-meta">
                  <span>{fmtPaperQtyLong(o.qty, o.code)}</span>
                  {o.sl !== null && <span>SL {fmtPrice(o.sl)}</span>}
                  {o.targets !== undefined
                    ? <span>TP {o.targets.map(t => fmtPrice(t.price)).join(' / ')}</span>
                    : o.tp !== null && <span>TP {fmtPrice(o.tp)}</span>}
                  <span>{displayDate(o.createdAt)}</span>
                  {o.origin === 'agent' && <span>AI agent</span>}
                </div>
                {orderPlanText(o, displayDate) !== '' && <div className="op-card-meta"><span>{orderPlanText(o, displayDate)}</span></div>}
                <div className="op-card-actions">
                  <span />
                  <button type="button" className="paper-close-btn" onClick={() => onCancelOrder(o.id)}>Cancel</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'history' && (
          <div className="op-list" data-testid="paper-history-table">
            {trades.length > 0 && (
              <div className="op-history-bar">
                <span>
                  Win {summary.winRate !== null ? `${summary.winRate.toFixed(0)}%` : '—'}
                  {summary.profitFactor !== null && ` · PF ${summary.profitFactor === Infinity ? '∞' : summary.profitFactor.toFixed(2)}`}
                </span>
                <button type="button" className="paper-drawer-btn" onClick={exportHistory}>
                  <DownloadIcon size={12} />CSV
                </button>
              </div>
            )}
            {trades.length === 0 ? (
              <div className="op-empty">No closed {currency} trades yet.</div>
            ) : trades.map(t => {
              const cls = t.netPnl > 0 ? 'up' : t.netPnl < 0 ? 'down' : '';
              const editing = editingTrade?.id === t.id;
              return (
                <div
                  key={t.id}
                  className={`op-card op-history-card${editing ? ' is-editing' : ''}`}
                  data-testid={`paper-history-trade-${t.id}`}
                  title="Click to focus this trade on the chart"
                  onClick={() => onFocusTrade?.(t)}
                >
                  <div className="op-card-top">
                    <button
                      type="button"
                      className="link-btn op-card-sym"
                      onClick={e => { e.stopPropagation(); onOpenTicker(t.code); }}
                    >
                      {displaySym(t.code)}
                    </button>
                    <span className={`paper-side-tag ${t.side === 'long' ? 'is-long' : 'is-short'}`}>
                      {t.side === 'long' ? 'Long' : 'Short'}
                    </span>
                    <span className={`op-card-pnl ${cls}`}>
                      {fmtPaperMoney(t.netPnl, currency, true)} ({fmtSignedPct(t.returnPct)})
                    </span>
                  </div>
                  <div className="op-card-meta">
                    <span>{fmtPaperQtyLong(t.qty, t.code)}</span>
                    <span>{fmtPrice(t.entryPrice)} → {fmtPrice(t.exitPrice)}</span>
                    <span className={`paper-reason-tag is-${t.exitReason}`}>{t.exitReason.toUpperCase()}</span>
                  </div>
                  <div className="op-card-date op-card-date-row">
                    <span>{displayDate(t.exitTime)}</span>
                    {onUpdateTradeJournal && !editing && (
                      <button
                        type="button"
                        className="paper-drawer-btn op-tag-edit-btn"
                        data-testid={`op-edit-trade-${t.id}`}
                        onClick={e => {
                          e.stopPropagation();
                          setEditingTrade({ id: t.id, tags: [...(t.tags ?? [])], note: t.note ?? '', custom: '' });
                        }}
                      >
                        Tags
                      </button>
                    )}
                  </div>
                  {t.tags && t.tags.length > 0 && (
                    <div className="op-card-tags">
                      {t.tags.map(tag => <span key={tag} className="op-tag-pill">{tag}</span>)}
                    </div>
                  )}
                  {t.note && <div className="op-card-note">{t.note}</div>}
                  {editing && editingTrade && (
                    <div className="op-trade-editor" onClick={e => e.stopPropagation()}>
                      <div className="op-tag-chips">
                        {[...SETUP_TAG_PRESETS, ...MISTAKE_TAG_PRESETS].map(tag => (
                          <button
                            key={tag}
                            type="button"
                            className={`op-tag-chip${editingTrade.tags.includes(tag) ? ' is-on' : ''}`}
                            aria-pressed={editingTrade.tags.includes(tag)}
                            onClick={() => toggleEditTradeTag(tag)}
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
                          value={editingTrade.custom}
                          onChange={e => setEditingTrade(prev => (prev ? { ...prev, custom: e.target.value } : prev))}
                          onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addEditTradeCustomTag(); }
                          }}
                        />
                        <button type="button" className="paper-drawer-btn" onClick={addEditTradeCustomTag}>Add</button>
                      </div>
                      <input
                        type="text"
                        className="op-note-input"
                        data-testid="op-edit-note"
                        placeholder="Trade note"
                        maxLength={500}
                        value={editingTrade.note}
                        onChange={e => setEditingTrade(prev => (prev ? { ...prev, note: e.target.value } : prev))}
                      />
                      <div className="op-trade-editor-actions">
                        <button type="button" onClick={() => setEditingTrade(null)}>Cancel</button>
                        <button
                          type="button"
                          className="btn-primary"
                          data-testid="op-save-trade-tags"
                          onClick={() => {
                            void onUpdateTradeJournal?.(t.id, { tags: editingTrade.tags, note: editingTrade.note });
                            setEditingTrade(null);
                          }}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Subtle footer preference matching Vela's bottom toggles */}
      <div className="op-footer">
        <label className="op-toggle-row">
          <span>Show quick-order box on chart</span>
          <input
            type="checkbox"
            checked={showChartWidget}
            onChange={e => onShowChartWidgetChange(e.target.checked)}
          />
        </label>
        {onShowTradeMarkersChange && (
          <label className="op-toggle-row">
            <span>Show trade markers on chart</span>
            <input
              type="checkbox"
              data-testid="paper-show-trade-markers"
              checked={showTradeMarkers}
              onChange={e => onShowTradeMarkersChange(e.target.checked)}
            />
          </label>
        )}
      </div>
    </aside>
  );
}
