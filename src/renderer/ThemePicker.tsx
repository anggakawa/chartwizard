// Picking the colour theme: a menu in the header, and the same list in Settings → Appearance.
import { useEffect, useRef, useState } from 'react';
import { CANDLE_OUTLINES, setCandleOutline, setClearLines, setTheme, type Theme } from './chart/theme';
import { useCandleOutline, useClearLines, useThemeId, useThemes } from './chart/useTheme';
import { PaletteIcon } from './icons';

/** A tiny chart in the theme's colours: its background, two up candles and a down one. */
function ThemeSwatch({ theme }: { theme: Theme }) {
  const { bg, bull, bear, grid } = theme.chart;
  return (
    <svg className="theme-swatch" width="44" height="28" viewBox="0 0 44 28" aria-hidden="true">
      <rect width="44" height="28" rx="4" fill={bg} stroke={theme.ui.border} />
      <path d="M0 9.5h44M0 18.5h44" stroke={grid} />
      <path d="M10 6v16M22 4v14M34 9v15" stroke={bull} strokeWidth="1.2" />
      <rect x="7.5" y="10" width="5" height="8" rx="0.8" fill={bull} />
      <rect x="19.5" y="7" width="5" height="8" rx="0.8" fill={bear} />
      <rect x="31.5" y="12" width="5" height="9" rx="0.8" fill={bull} />
      <path d="M22 4v3M22 15v3" stroke={bear} strokeWidth="1.2" />
    </svg>
  );
}

/** Every theme as a choice; picking one applies it at once and keeps it for the next start. */
export function ThemeChoices({ onPick }: { onPick?(): void }) {
  const current = useThemeId();
  const themes = useThemes();
  return (
    <div className="theme-choices" role="radiogroup" aria-label="Colour theme">
      {themes.map(t => (
        <button key={t.id} type="button" role="radio" aria-checked={t.id === current} className="theme-choice" data-testid={`theme-${t.id}`}
          onClick={() => { setTheme(t.id); onPick?.(); }}>
          <ThemeSwatch theme={t} />
          <span className="theme-text"><span className="theme-label">{t.label}</span><span className="theme-hint">{t.hint}</span></span>
        </button>
      ))}
    </div>
  );
}

/** None, Thin or Bold: a dark outline around each candle. */
export function CandleOutlineChoice() {
  const current = useCandleOutline();
  return (
    <div className="outline-choice">
      <span className="outline-label">Candle outline</span>
      <div className="seg" role="radiogroup" aria-label="Candle outline">
        {CANDLE_OUTLINES.map(o => (
          <button key={o.id} type="button" role="radio" aria-checked={o.id === current} data-testid={`outline-${o.id}`}
            onClick={() => setCandleOutline(o.id)}>{o.label}</button>
        ))}
      </div>
    </div>
  );
}

/** Clear lines on or off: moving averages styled and tagged by period (see `clear-lines.ts`). */
export function ClearLinesChoice() {
  const on = useClearLines();
  return (
    <label className="settings-row clear-lines-choice">
      <input type="checkbox" data-testid="clear-lines" checked={on} onChange={e => setClearLines(e.target.checked)} />
      <span className="theme-text">
        <span className="theme-label">Clear lines</span>
        <span className="theme-hint">Colour and thickness follow each moving average's period, with its label (MA 20) on the price axis.</span>
      </span>
    </label>
  );
}

/** The header's theme button and its menu. */
export function ThemeMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);
  return (
    <div className="theme-menu" ref={ref}>
      <button type="button" className="theme-button" data-testid="theme-menu" title="Colour theme" aria-label="Colour theme"
        aria-expanded={open} onClick={() => setOpen(o => !o)}><PaletteIcon /></button>
      {open && (
        <div className="theme-popover">
          <div className="theme-popover-title">Theme</div>
          <ThemeChoices onPick={() => setOpen(false)} />
          <CandleOutlineChoice />
        </div>
      )}
    </div>
  );
}
