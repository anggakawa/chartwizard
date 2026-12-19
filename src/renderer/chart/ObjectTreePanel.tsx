// Vela-style Object Tree panel: manage price style, active comparisons, indicators, individual drawings (visibility/lock/delete),
// and pattern overlays from one organized right-hand drawer.
import type { PatternKind } from '../../engine/index';
import { bareCode } from '../../shared/markets';
import { fmtPrice } from '../format';
import { CloseIcon, EyeIcon, EyeOffIcon, GearIcon, LockIcon, PlusIcon, TrashIcon, UnlockIcon } from '../icons';
import type { CompareBarSeries } from './compare';
import { toolDef, type Drawing } from './drawings';
import { indicatorDef, instanceLabel, type IndicatorInstance } from './indicators';
import { buildLayerItems } from './layers';
import type { ChartFilter, PatternMode } from './overlays';
import { CHART_TYPES, type ChartType } from './series-data';

type Props = {
  code: string;
  chartType: ChartType;
  onChartType(t: ChartType): void;
  adjusted: boolean;
  onToggleAdjusted(): void;
  comparisons: readonly CompareBarSeries[];
  onRemoveCompare(code: string): void;
  onClearCompare(): void;
  indicators: readonly IndicatorInstance[];
  onAddIndicator(): void;
  onToggleIndicator(uid: string): void;
  onEditIndicator(uid: string): void;
  onRemoveIndicator(uid: string): void;
  drawings: readonly Drawing[];
  drawingsHidden: boolean;
  onToggleAllDrawings(): void;
  onClearDrawings(): void;
  onToggleDrawingHidden(id: string): void;
  onToggleDrawingLocked(id: string): void;
  onDeleteDrawing(id: string): void;
  patternMode: PatternMode;
  onPatternMode(mode: PatternMode): void;
  filter: ChartFilter;
  onToggleKind(kind: PatternKind): void;
  /** Top-to-bottom background area layer order (`paper:zones`, `ind:<uid>`). */
  layerOrder?: readonly string[];
  onMoveLayer?(id: string, dir: -1 | 1): void;
};

const KINDS: { kind: PatternKind; label: string }[] = [
  { kind: 'classic', label: 'Classic' },
  { kind: 'level', label: 'S/R' },
  { kind: 'candle', label: 'Candles' },
  { kind: 'divergence', label: 'Divergence' },
];

function drawingSummary(d: Drawing): string {
  if (d.points.length === 0) return '';
  if (d.points.length === 1) return fmtPrice(d.points[0].price);
  return `${fmtPrice(d.points[0].price)} → ${fmtPrice(d.points[1].price)}`;
}

export function ObjectTreePanel(p: Props) {
  const layerItems = p.layerOrder ? buildLayerItems(p.layerOrder, p.indicators) : [];
  return (
    <aside className="sidebar object-tree" data-testid="object-tree" aria-label="Object tree">
      <div className="panel-head ot-head">
        <span className="panel-title">Object Tree</span>
        <span className="ot-code">{bareCode(p.code)}</span>
      </div>

      <div className="ot-scroll">
        {/* Price Series */}
        <section className="ot-section">
          <div className="ot-sec-head">
            <span>Price Series</span>
            <button type="button" className="ot-pill-btn" aria-pressed={p.adjusted} onClick={p.onToggleAdjusted}>
              {p.adjusted ? 'Adjusted' : 'Raw'}
            </button>
          </div>
          <div className="ot-type-grid" role="group" aria-label="Chart type">
            {CHART_TYPES.map(ct => (
              <button
                key={ct.id}
                type="button"
                className="ot-type-btn"
                aria-pressed={p.chartType === ct.id}
                onClick={() => p.onChartType(ct.id)}
              >
                {ct.short}
              </button>
            ))}
          </div>
        </section>

        {/* Comparisons */}
        {p.comparisons.length > 0 && (
          <section className="ot-section">
            <div className="ot-sec-head">
              <span>Comparisons ({p.comparisons.length})</span>
              <button type="button" className="link-btn" onClick={p.onClearCompare}>Clear</button>
            </div>
            <ul className="ot-list">
              {p.comparisons.map(c => (
                <li key={c.code} className="ot-row">
                  <span className="compare-swatch" style={{ background: c.color }} />
                  <span className="ot-name">{bareCode(c.code)}</span>
                  <span className="ot-meta">{c.loading ? 'Loading…' : '% scale'}</span>
                  <span className="ot-actions">
                    <button type="button" className="icon-btn" title={`Remove ${bareCode(c.code)}`} onClick={() => p.onRemoveCompare(c.code)}>
                      <CloseIcon size={13} />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Background Area Layers (Photoshop-style Z-order: higher overrides lower) */}
        {layerItems.length > 1 && p.onMoveLayer && (
          <section className="ot-section">
            <div className="ot-sec-head">
              <span>Layers (Top → Bottom)</span>
              <span className="ot-meta">Top overrides below</span>
            </div>
            <ul className="ot-list" data-testid="ot-layers">
              {layerItems.map((layer, idx) => (
                <li key={layer.id} className={layer.hidden ? 'ot-row is-dim' : 'ot-row'}>
                  <span className="ot-name">{layer.label}</span>
                  <span className="ot-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={idx === 0}
                      title="Move layer up (higher priority)"
                      aria-label={`Move ${layer.label} up`}
                      onClick={() => p.onMoveLayer!(layer.id, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={idx === layerItems.length - 1}
                      title="Move layer down (lower priority)"
                      aria-label={`Move ${layer.label} down`}
                      onClick={() => p.onMoveLayer!(layer.id, 1)}
                    >
                      ↓
                    </button>
                    {layer.uid && (
                      <button
                        type="button"
                        className="icon-btn"
                        title={layer.hidden ? 'Show' : 'Hide'}
                        onClick={() => p.onToggleIndicator(layer.uid!)}
                      >
                        {layer.hidden ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Indicators */}
        <section className="ot-section">
          <div className="ot-sec-head">
            <span>Indicators ({p.indicators.length})</span>
            <button type="button" className="icon-btn" title="Add indicator (Alt+I)" aria-label="Add indicator" onClick={p.onAddIndicator}>
              <PlusIcon size={14} />
            </button>
          </div>
          {p.indicators.length === 0 ? (
            <p className="ot-empty">No indicators on chart.</p>
          ) : (
            <ul className="ot-list">
              {p.indicators.map(inst => {
                const def = indicatorDef(inst.id);
                if (!def) return null;
                return (
                  <li key={inst.uid} className={inst.hidden ? 'ot-row is-dim' : 'ot-row'}>
                    <span className="ot-name" title={def.name}>{instanceLabel(def, inst.params)}</span>
                    <span className="ot-actions">
                      <button type="button" className="icon-btn" title={inst.hidden ? 'Show' : 'Hide'} onClick={() => p.onToggleIndicator(inst.uid)}>
                        {inst.hidden ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
                      </button>
                      <button type="button" className="icon-btn" title="Settings" onClick={() => p.onEditIndicator(inst.uid)}>
                        <GearIcon size={13} />
                      </button>
                      <button type="button" className="icon-btn" title="Remove" onClick={() => p.onRemoveIndicator(inst.uid)}>
                        <CloseIcon size={13} />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Drawings */}
        <section className="ot-section">
          <div className="ot-sec-head">
            <span>Drawings ({p.drawings.length})</span>
            <span className="ot-sec-btns">
              <button
                type="button"
                className="icon-btn"
                title={p.drawingsHidden ? 'Show all drawings' : 'Hide all drawings'}
                onClick={p.onToggleAllDrawings}
              >
                {p.drawingsHidden ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
              </button>
              <button
                type="button"
                className="icon-btn"
                disabled={p.drawings.length === 0}
                title="Remove all drawings"
                onClick={p.onClearDrawings}
              >
                <TrashIcon size={13} />
              </button>
            </span>
          </div>
          {p.drawings.length === 0 ? (
            <p className="ot-empty">No drawings on {bareCode(p.code)}.</p>
          ) : (
            <ul className="ot-list" data-testid="ot-drawings">
              {p.drawings.map(d => (
                <li key={d.id} className={d.hidden || p.drawingsHidden ? 'ot-row is-dim' : 'ot-row'}>
                  <span className="ot-name">{toolDef(d.tool).name}</span>
                  <span className="ot-meta">{drawingSummary(d)}</span>
                  <span className="ot-actions">
                    <button
                      type="button"
                      className="icon-btn"
                      title={d.hidden ? 'Show drawing' : 'Hide drawing'}
                      aria-label={d.hidden ? 'Show drawing' : 'Hide drawing'}
                      onClick={() => p.onToggleDrawingHidden(d.id)}
                    >
                      {d.hidden ? <EyeOffIcon size={13} /> : <EyeIcon size={13} />}
                    </button>
                    <button
                      type="button"
                      className={d.locked ? 'icon-btn is-locked' : 'icon-btn'}
                      title={d.locked ? 'Unlock drawing' : 'Lock drawing'}
                      aria-label={d.locked ? 'Unlock drawing' : 'Lock drawing'}
                      onClick={() => p.onToggleDrawingLocked(d.id)}
                    >
                      {d.locked ? <LockIcon size={13} /> : <UnlockIcon size={13} />}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={d.locked}
                      title={d.locked ? 'Unlock to delete' : 'Delete drawing'}
                      aria-label="Delete drawing"
                      onClick={() => p.onDeleteDrawing(d.id)}
                    >
                      <CloseIcon size={13} />
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Pattern Overlays */}
        <section className="ot-section">
          <div className="ot-sec-head">
            <span>Pattern Overlays</span>
            <div className="seg" role="group" aria-label="Pattern mode">
              <button type="button" aria-pressed={p.patternMode === 'off'} title="Only the selected pattern (Alt+A)" onClick={() => p.onPatternMode('off')}>Off</button>
              <button type="button" aria-pressed={p.patternMode === 'focus'} onClick={() => p.onPatternMode('focus')}>Focus</button>
              <button type="button" aria-pressed={p.patternMode === 'all'} onClick={() => p.onPatternMode('all')}>All</button>
            </div>
          </div>
          <div className="chips">
            {KINDS.map(k => (
              <button
                key={k.kind}
                type="button"
                className={`chip kind-${k.kind}`}
                aria-pressed={p.filter.kinds[k.kind]}
                onClick={() => p.onToggleKind(k.kind)}
              >
                {k.label}
              </button>
            ))}
          </div>
        </section>
      </div>
    </aside>
  );
}
