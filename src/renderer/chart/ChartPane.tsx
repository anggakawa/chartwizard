// One cell of the chart grid: a pane's chart, with its own patterns drawn through the shared filter and scope.
import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PatternHit } from '../../engine/index';
import type { ChartPayload, ChartTf } from '../../shared/ipc';
import type { OrderSide, PaperOrder, PaperPosition, PaperTrade, PendingOrderType, SizeUnit } from '../../shared/paper';
import { ChartView } from './ChartView';
import type { CompareBarSeries } from './compare';
import type { CrosshairBus, RangeBus } from './crosshair-sync';
import type { Drawing, ToolId } from './drawings';
import type { IndicatorInstance } from './indicators';
import { hitCard } from './hit-card';
import { hitKey, paneView, type ChartFilter, type PatternMode, type RecordOf, type Scope } from './overlays';
import { paneNotice } from './pane-notice';
import type { ChartType } from './series-data';
import { biasColor } from './theme';
import { useThemeId } from './useTheme';

type Props = {
  /** The pane's slot, whether it is the one being worked on, whether its outline shows (with more than one pane), and whether it is drawn small. */
  pane: number; active: boolean; outlined: boolean; compact: boolean;
  /** The pane's ticker, and why its load failed (null if it did not): a pane that is not active says either in place of its chart. */
  code: string; error: string | null;
  /** The requested `chartKey` and explicit open/recenter sequence for this pane. */
  expectedKey?: string; resetSeq?: number;
  /** What to say over the chart while the one asked for is on its way (`Loading BBCA 15m…`), or null. */
  loading: string | null;
  payload: ChartPayload | null; filter: ChartFilter; scope: Scope; selectedKey: string | null;
  /** Focus or Show all; the sidebar row under the mouse (the active pane only); and selecting a hit by its dot. */
  patternMode: PatternMode; rowHover: string | null; onSelectHit(key: string): void;
  /** A hit's backtest record on a stock and timeframe, for the card of a pattern hovered on the chart. */
  recordFor?(h: PatternHit, code: string, tf: ChartTf): ReturnType<RecordOf>;
  indicators: IndicatorInstance[]; onToggleIndicator(uid: string): void; onRemoveIndicator(uid: string): void; onEditIndicator(uid: string): void;
  /** Moves an indicator to index `to` of the list, from a dragged legend row. */
  onMoveIndicator(uid: string, to: number): void;
  /** This pane's ticker's drawings; the tool is null on every pane but the active one. */
  drawings: Drawing[]; onDrawingsChange(list: Drawing[]): void; tool: ToolId | null; onToolDone(): void; magnet: boolean; drawingsHidden: boolean;
  volumeSignals: boolean; sync: CrosshairBus; syncCrosshair?: boolean; rangeSync?: RangeBus; syncRange?: boolean; chartType?: ChartType;
  layerOrder?: readonly string[];
  /** Makes this pane the active one. */
  onActivate(pane: number): void;
  comparisons?: readonly CompareBarSeries[];
  onRemoveCompare?(code: string): void;
  /** Optional Paper Trading and Bar Replay overlays on this pane. */
  paperEnabled?: boolean;
  paperPosition?: PaperPosition | null;
  paperOrders?: readonly PaperOrder[];
  paperAmount?: string;
  paperUnit?: SizeUnit;
  quickOrder?: ReactNode;
  replayPicking?: boolean;
  onPickReplayBar?(logical: number): void;
  onPaperUpdateBrackets?(sl: number | null, tp: number | null): void;
  onPaperClosePosition?(): void;
  onPaperModifyOrder?(id: string, price: number): void;
  onPaperCancelOrder?(id: string): void;
  onPaperQuickPending?(side: OrderSide, orderType: PendingOrderType, qty: number, price: number): void;
  paperTrades?: readonly PaperTrade[];
  showTradeMarkers?: boolean;
  hideSymbol?: boolean;
  focusTrade?: PaperTrade | null;
  focusTradeSeq?: number;
};

export const ChartPane = memo(function ChartPane({
  pane, active, outlined, compact, code, error, loading, payload, filter, scope, selectedKey, patternMode, rowHover, onActivate, recordFor, ...rest
}: Props) {
  /** The hit whose dot is under the mouse on this chart. */
  const [dotHover, setDotHover] = useState<string | null>(null);
  const hoverKey = rowHover ?? dotHover;
  // The overlay model copies the theme's pattern colours, so a new theme rebuilds it.
  const themeId = useThemeId();
  const view = useMemo(() => paneView(payload, filter, scope, selectedKey, { mode: patternMode, hoverKey }),
    [payload, filter, scope, selectedKey, patternMode, hoverKey, themeId]);
  // The active pane's problems are in the messages bar above the charts; any other pane says its own.
  // While another chart is on its way, the one still on screen has nothing to say for itself.
  const notice = active || loading ? null : paneNotice(code, payload, error);
  // The card of the pattern under the mouse on this chart (not of a sidebar row, which says it itself, nor while drawing). It opens
  // where the mouse was when the pattern came under it, and stays there while the mouse is over the same pattern.
  const boxRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const mouse = useRef({ x: 0, y: 0 });
  const cardHit = dotHover === null || rest.tool !== null ? null : view.visible.find(h => hitKey(h) === dotHover) ?? null;
  const card = useMemo(() => (cardHit === null || payload === null ? null
    : hitCard(cardHit, payload.bars, recordFor?.(cardHit, payload.code, payload.tf) ?? null)), [cardHit, payload, recordFor]);
  useLayoutEffect(() => {
    const el = cardRef.current, box = boxRef.current;
    if (!el || !box) return;
    const { x, y } = mouse.current;
    const [w, h, bw, bh] = [el.offsetWidth, el.offsetHeight, box.clientWidth, box.clientHeight];
    el.style.left = `${x + 16 + w <= bw - 8 ? x + 16 : Math.max(8, x - w - 16)}px`;
    el.style.top = `${y + 16 + h <= bh - 8 ? y + 16 : Math.max(8, y - h - 16)}px`;
  }, [card]);
  // In the capture phase, so the first click on an inactive pane both activates it and reaches the chart.
  return (
    <div ref={boxRef} className="chart-pane" data-testid="chart-pane" data-active={active} data-outlined={outlined} onMouseDownCapture={() => onActivate(pane)}
      onMouseMove={e => { const r = e.currentTarget.getBoundingClientRect(); mouse.current = { x: e.clientX - r.left, y: e.clientY - r.top }; }}>
      <ChartView payload={payload} model={view.model} selected={view.selected} pane={pane} active={active} compact={compact}
        onHoverHit={setDotHover} hoverKey={hoverKey} {...rest} />
      {card !== null && (
        <div ref={cardRef} className="hit-card" data-testid="hit-card" role="tooltip">
          <div className="hit-card-head">
            <span className="hit-card-bias" style={{ background: biasColor(card.bias) }} />
            <span className="hit-card-title">{card.title}</span>
            <span className={`badge status-${card.status}`}>{card.statusText}</span>
          </div>
          <div className="hit-card-when">{rest.hideSymbol ? '••••-••-••' : card.when}</div>
          {card.rows.length > 0 && (
            <dl className="hit-card-rows">
              {card.rows.map(r => (
                <Fragment key={r.label}>
                  <dt>{r.label}</dt>
                  <dd>{r.value}{r.note !== undefined && <span className={`hit-card-note tone-${r.tone ?? 'flat'}`}>{r.note}</span>}</dd>
                </Fragment>
              ))}
            </dl>
          )}
          {dotHover !== selectedKey && <div className="hit-card-hint">Click to select</div>}
        </div>
      )}
      {notice && <div className="pane-notice" data-testid="pane-notice">{notice}</div>}
      {loading && <div className="pane-loading" data-testid="pane-loading" role="status"><span>{loading}</span></div>}
    </div>
  );
});
