// One indicator's settings dialog, as on TradingView: an Inputs tab (a box per setting, checked against its range) and
// a Style tab (each line's visibility, colour, thickness and dash). OK applies both.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CloseIcon } from '../icons';
import { useClearLines } from './useTheme';
import {
  BAND_ALPHAS, LINE_DASHES, LINE_WIDTHS, PALETTE, bandStyleKey, bandTemplates, bandVisible, defaultParams, effectiveBandAlpha,
  effectiveBandColor, effectiveColor, lineTemplates, lineVisible, parseParam, type IndicatorDef, type LineDash,
  type LineStyleOverride, type LineStyles, type LineWidth, type ParamValues,
} from './indicators';

type Props = {
  def: IndicatorDef; params: ParamValues; styles: LineStyles;
  /** What Defaults restores the style to: none, or, for a second copy, the colours that keep it apart from the first. */
  defaultStyles: LineStyles;
  onSave(params: ParamValues, styles: LineStyles): void; onClose(): void;
  /** Shows the dialog's values on the chart as they are edited, while every box is valid. */
  onPreview(params: ParamValues, styles: LineStyles): void;
};
type Tab = 'inputs' | 'style';

const asText = (params: ParamValues) => Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)]));
const DASH_LABEL: Record<LineDash, string> = { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted' };

/** A colour swatch that opens the palette, with the system picker for any other colour. */
function ColorPick({ color, label, onPick, disabled = false }: { color: string; label: string; onPick(c: string): void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div className="color-pick" ref={boxRef}>
      <button type="button" className="swatch-btn" aria-label={`${label} colour`} aria-expanded={open} title={color} disabled={disabled}
        onClick={() => setOpen(o => !o)}><span style={{ background: color }} /></button>
      {open && (
        <div className="palette" role="listbox" aria-label={`${label} colour`}>
          {PALETTE.map(c => (
            <button key={c} type="button" role="option" aria-selected={c === color.toLowerCase()} aria-label={c} title={c}
              style={{ background: c }} onClick={() => { onPick(c); setOpen(false); }} />
          ))}
          <label className="palette-custom">
            <input type="color" value={color} onChange={e => onPick(e.target.value.toLowerCase())} />
            Custom…
          </label>
        </div>
      )}
    </div>
  );
}

export function IndicatorSettings({ def, params, styles, defaultStyles, onSave, onClose, onPreview }: Props) {
  const [tab, setTab] = useState<Tab>(def.params.length > 0 ? 'inputs' : 'style');
  // The boxes keep what was typed; OK turns it into values, and refuses while any box is out of range.
  const [text, setText] = useState<Record<string, string>>(() => asText(params));
  const [style, setStyle] = useState<LineStyles>(styles);

  useEffect(() => {
    // In the capture phase, and stopped there: the Indicators dialog may be open underneath, and Escape closes only this one.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [onClose]);

  const parsed: ParamValues = {};
  const invalid = new Set<string>();
  for (const spec of def.params) {
    const t = text[spec.key] ?? '';
    if (spec.kind === 'choice') parsed[spec.key] = spec.options.includes(t) ? t : spec.default;
    else {
      const v = parseParam(spec, t);
      if (v === null) invalid.add(spec.key); else parsed[spec.key] = v;
    }
  }
  // The lines and shaded bands as the settings now stand (an MMA's or VWAP Bands' labels follow its params), while every box is valid.
  const activeParams = invalid.size === 0 ? parsed : params;
  const lines = lineTemplates(def, activeParams);
  const bands = bandTemplates(def, activeParams);
  // Clear lines sets a moving average's colour and thickness itself, so those controls stand aside while it is on.
  const clearLines = useClearLines();
  const setByClearLines = (l: { ma?: unknown }) => clearLines && l.ma !== undefined;

  // With no input box to take it, focus goes to OK, so it leaves the Indicators dialog underneath and Enter confirms. After
  // the event that opened the dialog: focused at once, the same Enter key that added the indicator would also press OK.
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (def.params.length > 0) return;
    const t = setTimeout(() => okRef.current?.focus());
    return () => clearTimeout(t);
  }, [def]);

  // Live on the chart as they change; while a box is invalid the chart keeps the last valid values.
  const previewKey = invalid.size === 0 ? JSON.stringify([parsed, style]) : null;
  const previewRef = useRef(onPreview);
  previewRef.current = onPreview;
  useEffect(() => {
    if (previewKey !== null) previewRef.current(parsed, style);
  }, [previewKey]);

  function setLine(i: number, patch: LineStyleOverride) {
    setStyle(s => ({ ...s, [String(i)]: { ...s[String(i)], ...patch } }));
  }

  function setBand(i: number, patch: LineStyleOverride) {
    const key = bandStyleKey(i);
    setStyle(s => ({ ...s, [key]: { ...s[key], ...patch } }));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (invalid.size === 0) onSave(parsed, style);
  }

  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <form className="modal settings-dialog" role="dialog" aria-modal="true" aria-labelledby="ind-settings-title" onSubmit={submit}>
        <div className="modal-head">
          <h2 id="ind-settings-title">{def.name}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><CloseIcon /></button>
        </div>
        <div className="dialog-tabs" role="tablist">
          {(['inputs', 'style'] as const).map(t => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>{t === 'inputs' ? 'Inputs' : 'Style'}</button>
          ))}
        </div>
        {tab === 'inputs' ? (
          <div className="settings-dialog-body">
            {def.params.length === 0 && <p className="panel-empty">This indicator has no inputs.</p>}
            {def.params.map((spec, i) => (
              <label key={spec.key} className="param-row">
                <span>{spec.label}</span>
                {spec.kind === 'choice' ? (
                  <select value={text[spec.key]} onChange={e => setText(t => ({ ...t, [spec.key]: e.target.value }))}>
                    {spec.options.map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                ) : (
                  <input type="text" inputMode="decimal" autoFocus={i === 0} aria-invalid={invalid.has(spec.key)} value={text[spec.key] ?? ''}
                    title={`${spec.min} to ${spec.max}`} onChange={e => setText(t => ({ ...t, [spec.key]: e.target.value }))} />
                )}
                {invalid.has(spec.key) && spec.kind === 'number' && <span className="field-error">{`${spec.min} to ${spec.max}`}</span>}
              </label>
            ))}
          </div>
        ) : (
          <div className="settings-dialog-body" data-testid="style-tab">
            {lines.some(setByClearLines) && (
              <p className="style-clear-note" data-testid="clear-lines-note">Colour and thickness are set by Clear lines (Settings → Appearance).</p>
            )}
            {lines.map((l, i) => {
              const s = style[String(i)] ?? {};
              const visible = lineVisible(l, style, i);
              return (
                <div key={i} className={`style-row${visible ? '' : ' is-off'}`}>
                  <label className="style-name">
                    <input type="checkbox" checked={visible} onChange={() => setLine(i, { visible: !visible })} />
                    {l.label}
                  </label>
                  <ColorPick color={effectiveColor(l, style, i)} label={l.label} onPick={c => setLine(i, { color: c })} disabled={setByClearLines(l)} />
                  {l.kind !== 'histogram' ? (
                    <>
                      <select aria-label={`${l.label} thickness`} value={s.width ?? l.width ?? 1} disabled={setByClearLines(l)}
                        onChange={e => setLine(i, { width: Number(e.target.value) as LineWidth })}>
                        {LINE_WIDTHS.map(w => <option key={w} value={w}>{`${w}px`}</option>)}
                      </select>
                      <select aria-label={`${l.label} line style`} value={s.dash ?? l.dash ?? 'solid'}
                        onChange={e => setLine(i, { dash: e.target.value as LineDash })}>
                        {LINE_DASHES.map(d => <option key={d} value={d}>{DASH_LABEL[d]}</option>)}
                      </select>
                    </>
                  ) : (
                    <span className="style-note">{l.colors && s.color === undefined ? 'Colour by bar' : 'Histogram'}</span>
                  )}
                </div>
              );
            })}
            {bands.map((b, i) => {
              const visible = bandVisible(style, i);
              const label = b.name ?? `Band ${i + 1}`;
              const alpha = effectiveBandAlpha(b, style, i);
              const alphaOptions = BAND_ALPHAS.includes(alpha) ? BAND_ALPHAS : [...BAND_ALPHAS, alpha].sort((x, y) => x - y);
              return (
                <div key={`b${i}`} className={`style-row${visible ? '' : ' is-off'}`}>
                  <label className="style-name">
                    <input type="checkbox" checked={visible} onChange={() => setBand(i, { visible: !visible })} />
                    {label}
                  </label>
                  <ColorPick color={effectiveBandColor(b, style, i)} label={label} onPick={c => setBand(i, { color: c })} />
                  <select aria-label={`${label} opacity`} value={alpha} onChange={e => setBand(i, { alpha: Number(e.target.value) })}>
                    {alphaOptions.map(a => <option key={a} value={a}>{`${Math.round(a * 100)}%`}</option>)}
                  </select>
                  <span className="style-note">Fill</span>
                </div>
              );
            })}
          </div>
        )}
        <div className="modal-foot">
          <button type="button" className="btn" title="Default inputs and style"
            onClick={() => { setText(asText(defaultParams(def))); setStyle(defaultStyles); }}>Defaults</button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button ref={okRef} type="submit" className="btn btn-primary" disabled={invalid.size > 0}>OK</button>
        </div>
      </form>
    </div>
  );
}
