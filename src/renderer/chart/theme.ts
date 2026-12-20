// The app's colour themes: each sets the chart's colours (COLORS) and the shell's CSS variables. `lightweight-charts` is
// imported as types only, so this file (and everything that reads COLORS) loads under plain Node in Vitest without the library.
import type { ChartOptions, ColorType, CrosshairMode, DeepPartial, LineStyle } from 'lightweight-charts';
import type { AddonThemeContribution } from '../../shared/addon-sdk';
import type { Bias } from '../../engine/index';
import type { MaRamp } from './clear-lines';

export type BuiltinThemeId = 'midnight' | 'contrast' | 'light' | 'washi' | 'sakura' | 'colorblind';
export type ThemeId = BuiltinThemeId | (string & {});

/** The chart's colours. Every colour that gets a hex alpha appended (`${c}80`) is `#rrggbb`. */
export type ChartColors = {
  /** Up and down candles and volume bars. */
  bull: string; bear: string;
  /** Detected patterns: a touch brighter than the candles, so their lines and labels stand out from the bars under them. */
  patternBull: string; patternBear: string; neutral: string;
  muted: string; bg: string; text: string; grid: string; border: string; crosshair: string; crosshairLabel: string; rsi: string;
  /** The volume bars' hex alpha, and the live bar's. */
  volumeAlpha: string; liveVolumeAlpha: string;
  /** Clear lines' moving-average colours, fast to slow. */
  maRamp: MaRamp;
  /**
   * Colour by role, so bull and bear stay for the candles and signed values (volume, flow): the order-flow buyers' and sellers'
   * zones in a quieter tone of the candle colours, and trend structure (auto channel, auto trendlines) in a muted neutral.
   * Derived from the theme's own colours by `withRoles`.
   */
  zoneBuy: string; zoneSell: string; structure: string;
};
type BaseColors = Omit<ChartColors, 'zoneBuy' | 'zoneSell' | 'structure'>;

/** `hex` (`#rrggbb`) with its HSL saturation scaled by `k`, its hue and lightness kept. */
export function mute(hex: string, k: number): string {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d === 0) return hex.toLowerCase();
  const sat = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  const c = (1 - Math.abs(2 * l - 1)) * sat * k, x = c * (1 - Math.abs((h % 2) - 1)), m = l - c / 2;
  const [r1, g1, b1] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return `#${[r1, g1, b1].map(v => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** A theme's chart colours with its role colours worked out from its candle and neutral colours. */
const withRoles = (c: BaseColors): ChartColors => ({ ...c, zoneBuy: mute(c.bull, 0.5), zoneSell: mute(c.bear, 0.5), structure: mute(c.neutral, 0.45) });

/** Warm to cool, bright for a dark background and deeper for a light one. */
const DARK_RAMP: MaRamp = ['#ffd54f', '#ff7043', '#ba68c8', '#42a5f5'];
const LIGHT_RAMP: MaRamp = ['#c98a00', '#e64a19', '#8e24aa', '#1565c0'];
/** Okabe-Ito hues. */
const COLORBLIND_RAMP: MaRamp = ['#f0e442', '#cc79a7', '#009e73', '#d0d0d0'];

/** The shell's CSS variables, without the `--`. */
type UiVars = Record<
  | 'bg' | 'canvas' | 'surface' | 'glass' | 'pill-bg' | 'panel' | 'panel-2' | 'hover' | 'border' | 'border-soft'
  | 'text' | 'text-strong' | 'muted' | 'disabled'
  | 'accent' | 'accent-hover' | 'accent-text' | 'on-accent' | 'bull' | 'bear' | 'warn' | 'bull-text' | 'bear-text' | 'warn-text'
  | 'scrollbar' | 'scrollbar-hover' | 'overlay' | 'shadow' | 'shadow-sm' | 'backdrop' | 'stripe',
  string
>;

export type Theme = { id: ThemeId; label: string; hint: string; dark: boolean; chart: ChartColors; ui: UiVars };

const MIDNIGHT: Theme = {
  id: 'midnight', label: 'Midnight', hint: 'The classic dark look, sharper', dark: true,
  chart: withRoles({
    bull: '#22ab94', bear: '#f23645', patternBull: '#3dd9b4', patternBear: '#ff6470', neutral: '#5b8cff',
    muted: '#8a8f9c', bg: '#131722', text: '#c3c6ce', grid: 'rgba(255, 255, 255, 0.04)', border: 'rgba(255, 255, 255, 0.08)', crosshair: '#8a94a6', crosshairLabel: '#3a3f4c',
    rsi: '#a77bf3', volumeAlpha: '38', liveVolumeAlpha: '22',
    maRamp: DARK_RAMP,
  }),
  ui: {
    bg: '#131722', canvas: '#0d1018', surface: '#151925', glass: 'rgba(24, 28, 40, 0.78)', 'pill-bg': '#252a38',
    panel: '#1e222d', 'panel-2': '#181c27', hover: '#2a2e39', border: 'rgba(255, 255, 255, 0.09)', 'border-soft': 'rgba(255, 255, 255, 0.06)',
    text: '#d1d4dc', 'text-strong': '#f0f3fa', muted: '#8a8f9c', disabled: '#50535e',
    accent: '#2962ff', 'accent-hover': '#1e53e5', 'accent-text': '#8fb1ff', 'on-accent': '#ffffff',
    bull: '#22ab94', bear: '#f23645', warn: '#f7a600', 'bull-text': '#4fd1c1', 'bear-text': '#ff8a87', 'warn-text': '#f7b733',
    scrollbar: '#363a45', 'scrollbar-hover': '#4a4f5c', overlay: 'rgba(24, 28, 39, 0.88)', shadow: 'rgba(0, 0, 0, 0.45)',
    'shadow-sm': '0 1px 3px rgba(0, 0, 0, 0.32), 0 1px 2px rgba(0, 0, 0, 0.22)',
    backdrop: 'rgba(0, 0, 0, 0.55)', stripe: 'rgba(255, 255, 255, 0.015)',
  },
};

export const THEMES: readonly Theme[] = [
  MIDNIGHT,
  {
    id: 'contrast', label: 'High contrast', hint: 'Near-black, vivid candles, bright text', dark: true,
    chart: withRoles({
      bull: '#1ed49a', bear: '#ff4060', patternBull: '#6ff5d0', patternBear: '#ff8a9a', neutral: '#6d9bff',
      muted: '#a0a6b3', bg: '#07090d', text: '#e6e9ef', grid: '#171b24', border: '#2c313c', crosshair: '#b4bdcc', crosshairLabel: '#3f4554',
      rsi: '#c39bff', volumeAlpha: '3d', liveVolumeAlpha: '24',
      maRamp: DARK_RAMP,
    }),
    ui: {
      bg: '#07090d', canvas: '#030407', surface: '#0b0e15', glass: 'rgba(14, 18, 26, 0.82)', 'pill-bg': '#1f2533',
      panel: '#141821', 'panel-2': '#0d1016', hover: '#232836', border: '#2c313c', 'border-soft': '#1a1e27',
      text: '#e6e9ef', 'text-strong': '#ffffff', muted: '#a0a6b3', disabled: '#5a5f6b',
      accent: '#3d74ff', 'accent-hover': '#2f63eb', 'accent-text': '#a9c3ff', 'on-accent': '#ffffff',
      bull: '#1ed49a', bear: '#ff4060', warn: '#ffb020', 'bull-text': '#6ff5d0', 'bear-text': '#ff99a6', 'warn-text': '#ffc94d',
      scrollbar: '#3a404d', 'scrollbar-hover': '#555c6b', overlay: 'rgba(20, 24, 33, 0.92)', shadow: 'rgba(0, 0, 0, 0.6)',
      'shadow-sm': '0 1px 4px rgba(0, 0, 0, 0.45)',
      backdrop: 'rgba(0, 0, 0, 0.65)', stripe: 'rgba(255, 255, 255, 0.02)',
    },
  },
  {
    id: 'light', label: 'Daylight', hint: 'Clean Apple-inspired light workspace', dark: false,
    chart: withRoles({
      bull: '#00a86b', bear: '#e53935', patternBull: '#008f5b', patternBear: '#c62828', neutral: '#0071e3',
      muted: '#64748b', bg: '#ffffff', text: '#334155', grid: 'rgba(15, 23, 42, 0.05)', border: 'rgba(15, 23, 42, 0.08)', crosshair: '#94a3b8', crosshairLabel: '#0f172a',
      rsi: '#7c5cdb', volumeAlpha: '38', liveVolumeAlpha: '24',
      maRamp: LIGHT_RAMP,
    }),
    ui: {
      bg: '#ffffff', canvas: '#f8f9fb', surface: '#ffffff', glass: 'rgba(255, 255, 255, 0.84)', 'pill-bg': '#ffffff',
      panel: '#f1f3f7', 'panel-2': '#f8f9fb', hover: '#edf0f5', border: 'rgba(15, 23, 42, 0.08)', 'border-soft': 'rgba(15, 23, 42, 0.05)',
      text: '#1d1d1f', 'text-strong': '#0f172a', muted: '#64748b', disabled: '#b4b8c2',
      accent: '#0071e3', 'accent-hover': '#0062c4', 'accent-text': '#0066cc', 'on-accent': '#ffffff',
      bull: '#00a86b', bear: '#e53935', warn: '#d97706', 'bull-text': '#047857', 'bear-text': '#c62828', 'warn-text': '#b45309',
      scrollbar: '#cfd3dc', 'scrollbar-hover': '#aeb4c0', overlay: 'rgba(255, 255, 255, 0.94)', shadow: 'rgba(15, 23, 42, 0.1)',
      'shadow-sm': '0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 1px rgba(15, 23, 42, 0.02)',
      backdrop: 'rgba(15, 23, 42, 0.24)', stripe: 'rgba(15, 23, 42, 0.016)',
    },
  },
  {
    // Soft colours from the traditional Japanese palette on warm washi paper: wakatake (young bamboo) green for up, a muted
    // kōbai (plum) red for down, gunjō (ultramarine) blue as the accent, fuji (wisteria) for RSI.
    id: 'washi', label: 'Washi', hint: 'Soft Japanese colours on warm paper', dark: false,
    chart: withRoles({
      bull: '#5ba582', bear: '#e0675f', patternBull: '#3f8a6a', patternBear: '#c24f48', neutral: '#4c6cb3',
      muted: '#86827a', bg: '#fbf9f4', text: '#4a4741', grid: '#f1ede4', border: '#e3ddd1', crosshair: '#a9a399', crosshairLabel: '#5d5850',
      rsi: '#8b7bb8', volumeAlpha: '3d', liveVolumeAlpha: '24',
      maRamp: LIGHT_RAMP,
    }),
    ui: {
      bg: '#fbf9f4', canvas: '#f2ede3', surface: '#fdfbf7', glass: 'rgba(253, 251, 247, 0.84)', 'pill-bg': '#ffffff',
      panel: '#f2eee6', 'panel-2': '#f7f4ee', hover: '#ebe6db', border: '#e1dbcf', 'border-soft': '#ede9e0',
      text: '#3d3a35', 'text-strong': '#24221f', muted: '#86827a', disabled: '#bfb9ae',
      accent: '#4c6cb3', 'accent-hover': '#3e5c9e', 'accent-text': '#3e5c9e', 'on-accent': '#ffffff',
      bull: '#5ba582', bear: '#e0675f', warn: '#c9962e', 'bull-text': '#3f8a6a', 'bear-text': '#bb4a43', 'warn-text': '#8f6a1c',
      scrollbar: '#d6d0c4', 'scrollbar-hover': '#bdb6a8', overlay: 'rgba(251, 249, 244, 0.94)', shadow: 'rgba(60, 50, 35, 0.12)',
      'shadow-sm': '0 1px 3px rgba(60, 50, 35, 0.06), 0 1px 2px rgba(60, 50, 35, 0.04)',
      backdrop: 'rgba(60, 50, 35, 0.28)', stripe: 'rgba(90, 70, 40, 0.025)',
    },
  },
  {
    // Pastels on a blush background: mint up, cherry-blossom pink down, lavender accent. The candles are just deep enough
    // to read on the light page; the pattern colours a step deeper again.
    id: 'sakura', label: 'Sakura', hint: 'Pastel mint, pink and lavender', dark: false,
    chart: withRoles({
      bull: '#6cc5a0', bear: '#f28b9b', patternBull: '#3e9c78', patternBear: '#d65f78', neutral: '#8e7cd0',
      muted: '#988c94', bg: '#fdf8fa', text: '#5a4d56', grid: '#f6ecf0', border: '#efdfe6', crosshair: '#c3aeb9', crosshairLabel: '#7a6a74',
      rsi: '#a48ee0', volumeAlpha: '3d', liveVolumeAlpha: '24',
      maRamp: LIGHT_RAMP,
    }),
    ui: {
      bg: '#fdf8fa', canvas: '#f7ebf0', surface: '#fffbfd', glass: 'rgba(255, 251, 253, 0.84)', 'pill-bg': '#ffffff',
      panel: '#f8edf2', 'panel-2': '#fbf3f6', hover: '#f2e2e9', border: '#ecdbe3', 'border-soft': '#f4e8ed',
      text: '#4a3f48', 'text-strong': '#2e252c', muted: '#988c94', disabled: '#cfc2c9',
      accent: '#9b87d6', 'accent-hover': '#8672c7', 'accent-text': '#7560b8', 'on-accent': '#ffffff',
      bull: '#6cc5a0', bear: '#f28b9b', warn: '#f2b56b', 'bull-text': '#2f8a66', 'bear-text': '#c94d68', 'warn-text': '#a8681c',
      scrollbar: '#e6d3dc', 'scrollbar-hover': '#d6bfca', overlay: 'rgba(253, 248, 250, 0.94)', shadow: 'rgba(110, 60, 90, 0.12)',
      'shadow-sm': '0 1px 3px rgba(110, 60, 90, 0.06), 0 1px 2px rgba(110, 60, 90, 0.04)',
      backdrop: 'rgba(80, 45, 65, 0.28)', stripe: 'rgba(200, 120, 160, 0.03)',
    },
  },
  {
    id: 'colorblind', label: 'Colorblind', hint: 'Blue up, orange down: no red/green', dark: true,
    chart: withRoles({
      ...MIDNIGHT.chart,
      bull: '#2f8cff', bear: '#ff9d1c', patternBull: '#74b4ff', patternBear: '#ffbd66', neutral: '#d0d4dc', rsi: '#c58cff',
      // No blue or orange: those are this theme's candles.
      maRamp: COLORBLIND_RAMP,
    }),
    ui: { ...MIDNIGHT.ui, bull: '#2f8cff', bear: '#ff9d1c', 'bull-text': '#86bdff', 'bear-text': '#ffbb5c' },
  },
];

export const DEFAULT_THEME: ThemeId = 'midnight';
const THEME_KEY = 'idx-chart.theme';

let communityThemes: Theme[] = [];
let mergedThemes: readonly Theme[] = THEMES;

/** All available themes: built-in themes followed by active community add-on themes. */
export const allThemes = (): readonly Theme[] => mergedThemes;

/** Registers themes contributed by active community add-ons and notifies subscribers. */
export function setAddonThemes(items: readonly (AddonThemeContribution & { readonly addonId: string })[]): void {
  const lightBase = THEMES.find(t => t.id === 'light') ?? MIDNIGHT;
  communityThemes = items.map(item => {
    const base = item.dark ? MIDNIGHT : lightBase;
    const chartPatch = item.chart as Partial<BaseColors>;
    const chart = withRoles({
      ...base.chart,
      ...(typeof chartPatch.bull === 'string' ? { bull: chartPatch.bull } : {}),
      ...(typeof chartPatch.bear === 'string' ? { bear: chartPatch.bear } : {}),
      ...(typeof chartPatch.patternBull === 'string' ? { patternBull: chartPatch.patternBull } : {}),
      ...(typeof chartPatch.patternBear === 'string' ? { patternBear: chartPatch.patternBear } : {}),
      ...(typeof chartPatch.neutral === 'string' ? { neutral: chartPatch.neutral } : {}),
      ...(typeof chartPatch.muted === 'string' ? { muted: chartPatch.muted } : {}),
      ...(typeof chartPatch.bg === 'string' ? { bg: chartPatch.bg } : {}),
      ...(typeof chartPatch.text === 'string' ? { text: chartPatch.text } : {}),
      ...(typeof chartPatch.grid === 'string' ? { grid: chartPatch.grid } : {}),
      ...(typeof chartPatch.border === 'string' ? { border: chartPatch.border } : {}),
      ...(typeof chartPatch.crosshair === 'string' ? { crosshair: chartPatch.crosshair } : {}),
      ...(typeof chartPatch.crosshairLabel === 'string' ? { crosshairLabel: chartPatch.crosshairLabel } : {}),
      ...(typeof chartPatch.rsi === 'string' ? { rsi: chartPatch.rsi } : {}),
    });
    const ui: UiVars = { ...base.ui };
    for (const [k, v] of Object.entries(item.ui)) {
      if (k in ui && typeof v === 'string') (ui as Record<string, string>)[k] = v;
    }
    return {
      id: `${item.addonId}:${item.id}`,
      label: item.label,
      hint: item.hint || `From ${item.addonId}`,
      dark: item.dark,
      chart,
      ui,
    };
  });
  mergedThemes = [...THEMES, ...communityThemes];
  // If the user's saved theme just loaded from an add-on, re-apply it now!
  let saved: string | null = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch { /* ignore */ }
  if (saved && communityThemes.some(t => t.id === saved) && current !== saved) {
    setTheme(saved, false);
    return;
  }
  for (const fn of listeners) fn();
}

export const themeById = (id: string | null): Theme => mergedThemes.find(t => t.id === id) ?? MIDNIGHT;

/**
 * The current theme's chart colours. Changed in place by `setTheme`, so the primitives, which read it as they paint, follow
 * the theme; whatever copies a colour out (series options, overlay models) is rebuilt when the theme changes (`useThemeId`).
 */
export const COLORS: ChartColors = { ...MIDNIGHT.chart };

/**
 * The chart's font: each platform's own UI face. The first two exist only on macOS, so Windows takes Segoe UI Variable (Windows 11)
 * or Segoe UI, whose digits are tabular, rather than falling through to Trebuchet MS. Keep it in step with --font in styles.css.
 */
export const CHART_FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', Inter, 'Segoe UI Variable Text', 'Segoe UI', Roboto, sans-serif";

export function biasColor(b: Bias): string {
  switch (b) {
    case 'bullish': return COLORS.patternBull;
    case 'bearish': return COLORS.patternBear;
    case 'neutral': return COLORS.neutral;
  }
}

/**
 * Only the chart's colours in the current theme: what a theme change applies. The rest of `chartOptions` stays out, since
 * applying the time scale's bar spacing again would undo the user's zoom.
 */
export function chartColorOptions() {
  const crosshairLine = { color: COLORS.crosshair, labelBackgroundColor: COLORS.crosshairLabel };
  return {
    layout: {
      // ColorType is a real string enum in 5.2.1, so a bare 'solid' does not typecheck.
      background: { type: 'solid' as ColorType.Solid, color: COLORS.bg },
      textColor: COLORS.text,
      panes: { separatorColor: COLORS.border },
    },
    grid: { vertLines: { visible: false, color: COLORS.grid }, horzLines: { color: COLORS.grid } },
    crosshair: { vertLine: crosshairLine, horzLine: crosshairLine },
    rightPriceScale: { borderColor: COLORS.border },
    timeScale: { borderColor: COLORS.border },
  } satisfies DeepPartial<ChartOptions>;
}

/** The chart's options in the current theme. */
export function chartOptions(): DeepPartial<ChartOptions> {
  const colors = chartColorOptions();
  // The enums are real in 5.2.1 but imported as types here, so their members are spelled as typed literals.
  const crosshairLine = { width: 1, style: 3 as LineStyle.LargeDashed } as const;
  return {
    layout: {
      ...colors.layout,
      fontSize: 12,
      fontFamily: CHART_FONT,
      // The Apache-2.0 NOTICE requires the TradingView attribution; keep it on.
      attributionLogo: true,
      panes: { ...colors.layout.panes, separatorHoverColor: 'rgba(41, 98, 255, 0.25)', enableResize: true },
    },
    grid: colors.grid,
    // Normal, not magnet: the horizontal line follows the mouse, as on TradingView.
    crosshair: {
      mode: 0 as CrosshairMode.Normal, vertLine: { ...crosshairLine, ...colors.crosshair.vertLine }, horzLine: { ...crosshairLine, ...colors.crosshair.horzLine },
    },
    rightPriceScale: { ...colors.rightPriceScale, scaleMargins: { top: 0.08, bottom: 0.17 } },
    timeScale: { ...colors.timeScale, rightOffset: 12, barSpacing: 8, minBarSpacing: 0.5 },
  };
}

/** A dark outline around each candle: none, the library's 1 px border, or that border thickened by `OutlinePrimitive`. */
export type CandleOutline = 'none' | 'thin' | 'bold';
export const CANDLE_OUTLINES: readonly { id: CandleOutline; label: string }[] = [
  { id: 'none', label: 'None' }, { id: 'thin', label: 'Thin' }, { id: 'bold', label: 'Bold' },
];
/** The outline's colour in every theme. */
export const OUTLINE_COLOR = '#131313';

/**
 * The candle series' colours. Without an outline the borders are in the body colour, which looks the same as none and lets
 * the live bar's hollow candle draw its outline. With one, a light theme draws the wicks dark too; a dark theme keeps them
 * in the body colour, where a dark wick would vanish into the background.
 */
export function candleColors() {
  const border = outline === 'none' ? null : OUTLINE_COLOR;
  const wick = border !== null && !themeById(current).dark ? border : null;
  return {
    upColor: COLORS.bull, downColor: COLORS.bear, wickUpColor: wick ?? COLORS.bull, wickDownColor: wick ?? COLORS.bear,
    borderVisible: true, borderUpColor: border ?? COLORS.bull, borderDownColor: border ?? COLORS.bear,
  };
}

let current: ThemeId = DEFAULT_THEME;
let outline: CandleOutline = 'none';
const OUTLINE_KEY = 'idx-chart.candle-outline';

export const currentOutline = (): CandleOutline => outline;

/** Sets the candle outline and keeps it for the next start. */
export function setCandleOutline(o: CandleOutline, save = true): void {
  outline = CANDLE_OUTLINES.some(c => c.id === o) ? o : 'none';
  if (save) {
    try {
      localStorage.setItem(OUTLINE_KEY, outline);
    } catch {
      // not saved: it still applies until the app closes
    }
  }
  for (const fn of listeners) fn();
}
let clearLines = true;
const CLEAR_LINES_KEY = 'idx-chart.clear-lines';

export const currentClearLines = (): boolean => clearLines;

/** Turns Clear lines on or off (see `clear-lines.ts`) and keeps it for the next start. */
export function setClearLines(on: boolean, save = true): void {
  clearLines = on;
  if (save) {
    try {
      localStorage.setItem(CLEAR_LINES_KEY, on ? '1' : '0');
    } catch {
      // not saved: it still applies until the app closes
    }
  }
  for (const fn of listeners) fn();
}
const listeners = new Set<() => void>();

export const currentTheme = (): ThemeId => current;

export function subscribeTheme(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Switches to theme `id`: the chart colours, the page's CSS variables, and (with `save`) the choice for the next start. */
export function setTheme(id: ThemeId, save = true): void {
  const theme = themeById(id);
  current = theme.id;
  Object.assign(COLORS, theme.chart);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(theme.ui)) root.style.setProperty(`--${k}`, v);
    root.style.colorScheme = theme.dark ? 'dark' : 'light';
    root.dataset.theme = theme.id;
  }
  if (save) {
    try {
      localStorage.setItem(THEME_KEY, theme.id);
    } catch {
      // not saved: it still applies until the app closes
    }
  }
  for (const fn of listeners) fn();
}

/** Applies the theme, candle outline and Clear lines saved last, before the first render. */
export function loadSavedTheme(): void {
  let saved: string | null = null, savedOutline: string | null = null, savedClear: string | null = null;
  try {
    saved = localStorage.getItem(THEME_KEY);
    savedOutline = localStorage.getItem(OUTLINE_KEY);
    savedClear = localStorage.getItem(CLEAR_LINES_KEY);
  } catch {
    // no storage: the defaults
  }
  setCandleOutline(savedOutline as CandleOutline, false);
  // On unless turned off: moving averages coloured by period is the chart's default look.
  setClearLines(savedClear !== '0', false);
  setTheme(themeById(saved).id, false);
}
