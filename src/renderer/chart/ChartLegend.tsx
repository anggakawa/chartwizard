// The chart's top-left legend: the symbol, the bar under the crosshair (or the last bar) and each indicator's values there,
// with its Hide, Settings and Remove buttons. It reads the hovered bar from the hover store, so a mouse move re-renders it
// alone, not the chart.
import { Fragment, memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { ADDON_ATTRIBUTION } from '../../shared/arthara-addon';
import { VENUE_NAME } from '../../shared/crypto-live';
import { isIntradayTf } from '../../shared/intraday';
import { TF_LABEL, type ChartPayload } from '../../shared/ipc';
import { wibHhMm } from '../../shared/live';
import { bareCode, MARKET_LABEL, marketOf } from '../../shared/markets';
import { INTRADAY_LIVE_DELAY, INTRADAY_LIVE_TITLE } from '../copy';
import { ChevronDownIcon, CloseIcon, EyeIcon, EyeOffIcon, GearIcon, GripIcon } from '../icons';
import { readStorage, writeStorage } from '../storage';
import { maKey } from './clear-lines';
import type { AlignedCompare } from './compare';
import type { HoverStore } from './hover-store';
import { fmtPrice } from '../format';
import { fmtIndicatorValue, instanceLabel, legendApprox, legendLines, type IndicatorDef, type IndicatorInstance, type IndicatorOutput } from './indicators';
import { groupMoveTo, headerCredits, historyCredit, indicatorSummary, legendAt, legendIndex, rowText, splitLegendRows } from './legend';
import { dropSlot, slotToIndex } from './reorder';
import type { SpotlightStore } from './spotlight-store';
import { SIGNAL_COLORS, signalText, type VolumeSignal } from './volume-signals';

/** An added indicator with its catalogue entry, its lines on the current bars (null without bars), and whether it is hidden. */
export type Computed = { inst: IndicatorInstance; def: IndicatorDef; out: IndicatorOutput | null; hidden: boolean };

type Props = {
  payload: ChartPayload; rows: Computed[]; signals: readonly VolumeSignal[]; hover: HoverStore; spotlight: SpotlightStore;
  onToggle(uid: string): void; onRemove(uid: string): void; onEdit(uid: string): void;
  /** Moves an indicator to index `to`, from its row's grip dragged or moved with ↑ / ↓. */
  onMove(uid: string, to: number): void;
  /** Refreshes and recenters the chart view when the user clicks the ticker code in the legend. */
  onResetView?(): void;
  /** Optional overlaid comparison symbols shown on % scale. */
  comparisons?: readonly AlignedCompare[];
  onRemoveCompare?(code: string): void;
  /** Optional quick-order box (Paper Trading) rendered right below the OHLC row and above the indicators. */
  quickOrder?: ReactNode;
  /**
   * The top (px from the chart's top) of each measured indicator pane, by indicator uid: that indicator's row shows there,
   * at its own pane, rather than over the candles. An indicator not in it shows top-left.
   */
  paneTops?: ReadonlyMap<string, number>;
  /** Sub-pane indicator uids currently collapsed to a compact header bar. */
  collapsedPanes?: ReadonlySet<string>;
  onToggleCollapsePane?(uid: string): void;
  /** Blind Drill mode: hides date labels alongside the masked ticker. */
  hideSymbol?: boolean;
};

/** Where a row shows: in the top-left legend, or at the top of its own pane. A drag reorders rows within one of them. */
type Group = 'main' | 'pane';
/** A row being dragged by its grip: its group, the position it started at in that group, and the gap it would drop into. */
type Drag = { uid: string; group: Group; from: number; slot: number };

/** Saved per viewer: whether the top-left legend's indicator rows are folded away. */
const FOLD_KEY = 'chart.legendFolded';
const NO_PANES: ReadonlyMap<string, number> = new Map();
const NO_COLLAPSED: ReadonlySet<string> = new Set();

export const ChartLegend = memo(function ChartLegend({
  payload, rows, signals, hover, spotlight, onToggle, onRemove, onEdit, onMove, onResetView, comparisons, onRemoveCompare, quickOrder,
  paneTops = NO_PANES, collapsedPanes = NO_COLLAPSED, onToggleCollapsePane, hideSymbol = false,
}: Props) {
  const hoverIdx = useSyncExternalStore(hover.subscribe, hover.get);
  // Subscribe only to `pinned` (a primitive string | null) so Clear-lines hover changes never re-render the legend.
  const pinned = useSyncExternalStore(spotlight.subscribe, () => spotlight.get().pinned);
  const signalByIdx = useMemo(() => new Map(signals.map(s => [s.idx, s])), [signals]);
  const boxRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  // Collapsed by default into a compact pill ("Indicators: MA (5), Channel ▾") for high data-ink ratio; opens on click or hover.
  const [folded, setFolded] = useState(() => readStorage(FOLD_KEY) !== '0');
  const [pillHovered, setPillHovered] = useState(false);
  const toggleFold = () => setFolded(f => {
    writeStorage(FOLD_KEY, f ? '0' : '1');
    return !f;
  });
  const split = useMemo(() => splitLegendRows(rows, paneTops), [rows, paneTops]);
  const allUids = rows.map(r => r.inst.uid);
  const groupUids: Record<Group, string[]> = { main: split.main.map(p => p.row.inst.uid), pane: split.panes.map(p => p.row.inst.uid) };
  /** The row whose grip moved it with the keyboard: its grip gets the focus back once the list re-renders. */
  const refocus = useRef<string | null>(null);
  useEffect(() => {
    if (refocus.current === null) return;
    boxRef.current?.querySelector<HTMLButtonElement>(`[data-grip="${refocus.current}"]`)?.focus();
    refocus.current = null;
  });
  // Esc drops nothing.
  useEffect(() => {
    if (!drag) return;
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setDrag(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drag !== null]);
  /** The vertical middles of a group's rows on screen, top to bottom: the pane rows sit in their panes, apart from the rest. */
  const mids = (group: Group) => [...(boxRef.current?.querySelectorAll(`.legend-ind[data-group="${group}"]`) ?? [])].map(el => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2;
  });
  const grip = (uid: string, group: Group, i: number, name: string) => ({
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      setDrag({ uid, group, from: i, slot: i });
    },
    onPointerMove(e: PointerEvent<HTMLButtonElement>) {
      if (drag?.uid === uid) setDrag({ ...drag, slot: dropSlot(mids(group), e.clientY) });
    },
    onPointerUp() {
      if (drag?.uid !== uid) return;
      const to = groupMoveTo(groupUids[group], allUids, drag.from, drag.slot);
      setDrag(null);
      if (to !== null) onMove(uid, to);
    },
    onLostPointerCapture() {
      setDrag(d => (d?.uid === uid ? null : d));
    },
    onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
      // Gap i is before row i: up one is gap i - 1, down one is the gap after the next row.
      const slot = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 2 : null;
      if (slot === null) return;
      e.preventDefault();
      const to = groupMoveTo(groupUids[group], allUids, i, slot);
      if (to === null) return;
      refocus.current = uid;
      onMove(uid, to);
    },
    'aria-label': `Move ${name}`,
    title: 'Drag to reorder (or ↑ / ↓)',
    'data-grip': uid,
  });
  /** The drop line before row `i` of `group` (or after its last), while a drag would move the row there. */
  const dropLine = (group: Group, i: number) => (drag && drag.group === group && drag.slot === i && slotToIndex(drag.from, i) !== drag.from
    ? <div className="legend-drop" data-testid="legend-drop" /> : null);
  const legend = legendAt(payload.bars, hoverIdx);
  const barTone = legend?.barUp ? 'up' : 'down';
  const at = legendIndex(payload.bars.length, hoverIdx);
  const signal = signalByIdx.get(at);
  const credited = headerCredits(payload);
  const live = payload.live;
  /** An indicator's row: its grip, label, values or note, and its Hide, Settings and Remove buttons. */
  const indicatorRow = ({ inst, def, out }: Computed, group: Group, i: number, collapsed = false) => (
    <div className={`legend-ind${inst.hidden ? ' is-hidden' : ''}${collapsed ? ' is-collapsed' : ''}${drag?.uid === inst.uid ? ' is-dragging' : ''}`} data-testid="legend-indicator" data-group={group}>
      <button type="button" className="ind-grip" {...grip(inst.uid, group, i, def.name)}><GripIcon size={14} /></button>
      {group === 'pane' && onToggleCollapsePane && (
        <button type="button" className="pane-collapse-btn" data-testid="pane-collapse" aria-expanded={!collapsed}
          title={collapsed ? `Expand ${def.name} pane` : `Collapse ${def.name} pane`}
          aria-label={collapsed ? `Expand ${def.name} pane` : `Collapse ${def.name} pane`}
          onClick={() => onToggleCollapsePane(inst.uid)}>
          <ChevronDownIcon size={12} />
        </button>
      )}
      <span className="ind-label" title="Double-click for settings" onDoubleClick={() => onEdit(inst.uid)}>{instanceLabel(def, inst.params)}</span>
      {!collapsed && out?.note && !inst.hidden && <IndNote text={rowText(out.note, credited)} testId="legend-indicator-note" />}
      {!collapsed && out && !out.note && !inst.hidden && legendLines(out.lines, at).map(l => {
        const value = legendApprox(l, at) + fmtIndicatorValue(l.values[at], def.format);
        if (l.tag === undefined) return <b key={l.label} style={{ color: l.colors?.[at] ?? l.color }} title={l.label}>{value}</b>;
        // A Clear-lines moving average: its tag names it, and pointing at it or clicking it spotlights its line.
        const key = maKey(inst.uid, out.lines.indexOf(l));
        return (
          <button key={l.label} type="button" className="ma-value" style={{ color: l.color }} aria-pressed={pinned === key}
            title={`${l.label}: click to keep it highlighted`} onPointerEnter={() => spotlight.setLegendHover(key)}
            onPointerLeave={() => spotlight.setLegendHover(null)} onClick={() => spotlight.togglePin(key)}>
            <span className="ma-tag">{l.tag}</span> · {value}
          </button>
        );
      })}
      {!collapsed && out?.info && !out.note && !inst.hidden && <IndNote text={rowText(out.info, credited)} testId="legend-indicator-info" />}
      <span className="ind-actions">
        <button type="button" title={inst.hidden ? 'Show' : 'Hide'} aria-label={`${inst.hidden ? 'Show' : 'Hide'} ${def.name}`}
          onClick={() => onToggle(inst.uid)}>{inst.hidden ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}</button>
        <button type="button" title="Settings" aria-label={`${def.name} settings`} onClick={() => onEdit(inst.uid)}><GearIcon size={14} /></button>
        <button type="button" title="Remove" aria-label={`Remove ${def.name}`} onClick={() => onRemove(inst.uid)}><CloseIcon size={14} /></button>
      </span>
    </div>
  );
  /** What folding hides: the comparisons and the indicator rows of the top-left legend (pane rows stay in their panes). */
  const foldable = split.main.length + (comparisons?.length ?? 0);
  const indicatorsExpanded = !folded || pillHovered || drag?.group === 'main';
  const summaryText = useMemo(
    () => indicatorSummary(split.main.map(p => p.row), comparisons?.length ?? 0),
    [split.main, comparisons?.length],
  );
  return (
    <div className="legends" ref={boxRef}>
    <div className="legend" data-testid="legend">
      <div className="legend-row legend-hud-row">
        {onResetView ? (
          <button
            type="button"
            className="legend-symbol legend-symbol-btn"
            title="Refresh & recenter chart (Alt+R)"
            onClick={onResetView}
          >
            {bareCode(payload.code)}
          </button>
        ) : (
          <span className="legend-symbol">{bareCode(payload.code)}</span>
        )}
        <span className="legend-tf">{TF_LABEL[payload.tf]}</span>
        {payload.name && <span className="legend-name" title={`${payload.name} · ${MARKET_LABEL[marketOf(payload.code)]}`}>{payload.name}</span>}
        {payload.adjusted && <span className="legend-tag" title="Prices adjusted for splits and dividends">ADJ</span>}
        {live !== null && live !== undefined && live.venue !== undefined ? (
          <span className="legend-live legend-live-rt" data-testid="legend-live" title={`The bar still forming, live from ${VENUE_NAME[live.venue]}`}>
            Live {wibHhMm(live.asOf)} WIB · {VENUE_NAME[live.venue]}
          </span>
        ) : live !== null && live !== undefined ? (live.source === 'realtime' && live.vendor === 'arthara' ? (
          <span className="legend-live legend-live-rt" data-testid="legend-live" title="Real-time candle updated from the Arthara live data add-on">
            Live {wibHhMm(live.asOf)} WIB · <span data-testid="legend-attribution">{ADDON_ATTRIBUTION}</span>
          </span>
        ) : live.source === 'realtime' ? (
          <span className="legend-live legend-live-rt" data-testid="legend-live" title="Real-time candle updated from your local HTTP live feed">
            Live {wibHhMm(live.asOf)} WIB · Local feed
          </span>
        ) : isIntradayTf(payload.tf) ? (
          <span className="legend-live" data-testid="legend-live" title={INTRADAY_LIVE_TITLE}>
            Live {wibHhMm(live.asOf)} WIB · {INTRADAY_LIVE_DELAY}
          </span>
        ) : (
          <span className="legend-live" data-testid="legend-live" title="Today's bar from the data provider's delayed quotes; the end-of-day sync replaces it">
            Live {wibHhMm(live.asOf)} WIB · 15-min delay
          </span>
        )) : payload.venue !== undefined && isIntradayTf(payload.tf) ? (
          <span className="legend-live" data-testid="legend-live" title={`Intraday bars from ${VENUE_NAME[payload.venue]}`}>
            {VENUE_NAME[payload.venue]}
          </span>
        ) : null}
        {historyCredit(payload) !== null && (
          <span className="legend-live legend-live-rt" data-testid="legend-history-attribution" title="Intraday bars from the Arthara live data add-on">
            {historyCredit(payload)}
          </span>
        )}
        {legend && (
          <span className="legend-ohlc">
            <span>O<b className={barTone}>{legend.o}</b></span>
            <span>H<b className={barTone}>{legend.h}</b></span>
            <span>L<b className={barTone}>{legend.l}</b></span>
            <span>C<b className={barTone}>{legend.c}</b></span>
            <b className={`legend-delta ${legend.changeUp ? 'up' : 'down'}`}>{legend.change}</b>
            <span className="legend-vol">Vol<b className={barTone}>{legend.vol}</b></span>
            {signal && <span data-testid="legend-volume-signal" style={{ color: SIGNAL_COLORS[signal.kind] }}>{signalText(signal)}</span>}
            <span className="legend-date" data-testid="legend-date">{hideSymbol ? '••••-••-••' : legend.date}</span>
          </span>
        )}
      </div>
      {(quickOrder || foldable > 0) && (
        <div className="legend-pills">
          {quickOrder}
          {foldable > 0 && (
            <div
              className={`legend-ind-pill-wrap${indicatorsExpanded ? ' is-open' : ''}`}
              onMouseEnter={() => setPillHovered(true)}
              onMouseLeave={() => setPillHovered(false)}
            >
              <button type="button" className="legend-fold" data-testid="legend-fold" aria-expanded={!folded}
                title={folded ? 'Click to pin indicators open (or hover to preview)' : 'Collapse indicators'} onClick={toggleFold}>
                <span className="legend-fold-label">Indicators:</span>
                <span className="legend-fold-summary">{summaryText}</span>
                <ChevronDownIcon size={13} />
              </button>
              {indicatorsExpanded && (
                <div className="legend-ind-panel" data-testid="legend-ind-panel">
                  {comparisons && comparisons.length > 0 && (
                    <div className="legend-compares" data-testid="legend-compares">
                      {comparisons.map(c => {
                        const val = at >= 0 ? c.values[at] : NaN;
                        return (
                          <div key={c.code} className="legend-compare">
                            <span className="compare-swatch" style={{ background: c.color }} />
                            <span className="compare-code">{bareCode(c.code)}</span>
                            {c.loading ? <span className="ind-note">Loading…</span>
                              : c.error ? <span className="ind-note">{c.error}</span>
                              : <b style={{ color: c.color }}>{Number.isFinite(val) ? fmtPrice(val) : '—'}</b>}
                            {onRemoveCompare && (
                              <button type="button" className="compare-remove" title={`Remove ${bareCode(c.code)} comparison`}
                                aria-label={`Remove ${bareCode(c.code)} comparison`} onClick={() => onRemoveCompare(c.code)}>
                                <CloseIcon size={12} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {split.main.map(({ row }, i) => (
                    <Fragment key={row.inst.uid}>
                      {dropLine('main', i)}
                      {indicatorRow(row, 'main', i)}
                    </Fragment>
                  ))}
                  {dropLine('main', split.main.length)}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
    {split.panes.map(({ row, top }, i) => {
      const collapsed = collapsedPanes.has(row.inst.uid);
      return (
        <div key={row.inst.uid} className={`legend legend-pane${collapsed ? ' is-collapsed' : ''}`} data-testid="legend-pane" style={{ top: top + 4 }}>
          {dropLine('pane', i)}
          {indicatorRow(row, 'pane', i, collapsed)}
          {i === split.panes.length - 1 && dropLine('pane', split.panes.length)}
        </div>
      );
    })}
    </div>
  );
});

/** An indicator row's note or info on one line, cut with an ellipsis when long; the whole text shows on hover. */
function IndNote({ text, testId }: { text: string; testId: string }) {
  if (text === '') return null;
  return <span className="ind-note" data-testid={testId} title={text}>{text}</span>;
}
