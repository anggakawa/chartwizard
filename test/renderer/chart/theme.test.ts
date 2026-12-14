import { expect, it } from 'vitest';
import { THEMES, currentClearLines, loadSavedTheme, mute, setClearLines, subscribeTheme } from '../../../src/renderer/chart/theme';

const DARK = ['#ffd54f', '#ff7043', '#ba68c8', '#42a5f5'];
const LIGHT = ['#c98a00', '#e64a19', '#8e24aa', '#1565c0'];
const RAMPS: Record<string, string[]> = {
  midnight: DARK, contrast: DARK, light: LIGHT, washi: LIGHT, sakura: LIGHT, colorblind: ['#f0e442', '#cc79a7', '#009e73', '#d0d0d0'],
};

it('every theme has its moving-average ramp, fast to slow', () => {
  for (const t of THEMES) expect([...t.chart.maRamp], t.id).toEqual(RAMPS[t.id]);
});

it('setClearLines flips the switch and tells the theme listeners once', () => {
  let n = 0;
  const off = subscribeTheme(() => n++);
  setClearLines(true, false);
  expect([currentClearLines(), n]).toEqual([true, 1]);
  setClearLines(false, false);
  expect(currentClearLines()).toBe(false);
  off();
});

it('mute keeps a colour’s hue and lightness and scales its saturation; a grey stays grey', () => {
  expect(mute('#ff0000', 0.5)).toBe('#bf4040');
  expect(mute('#808080', 0.5)).toBe('#808080');
  expect(mute('#22ab94', 1)).toBe('#22ab94');
});

it('every theme colours zones and trend structure by role, apart from the candles', () => {
  for (const t of THEMES) {
    const c = t.chart;
    for (const v of [c.zoneBuy, c.zoneSell, c.structure]) expect(v, t.id).toMatch(/^#[0-9a-f]{6}$/);
    expect(c.zoneBuy, t.id).toBe(mute(c.bull, 0.5));
    expect(c.zoneSell, t.id).toBe(mute(c.bear, 0.5));
    expect(c.structure, t.id).toBe(mute(c.neutral, 0.45));
  }
});

it('Clear lines is on when nothing was saved', () => {
  setClearLines(false, false);
  loadSavedTheme();      // no storage under Node: the defaults
  expect(currentClearLines()).toBe(true);
});
