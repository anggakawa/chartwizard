import { describe, expect, it } from 'vitest';
import type { Computed } from '../../../src/renderer/chart/ChartLegend';
import {
  applyClearLines, lastFinite, maKey, maTags, maWidth, rampColor, spotlightStyle, withAlpha, type MaRamp,
} from '../../../src/renderer/chart/clear-lines';
import { applyStyles, defaultParams, indicatorDef, type LineStyles, type ParamValues } from '../../../src/renderer/chart/indicators';
import { randomWalk } from '../../helpers/synth';

const R: MaRamp = ['#ff0000', '#00ff00', '#0000ff', '#ffffff'];
const bars = randomWalk(3, 60);

let uid = 0;
function row(id: string, over: ParamValues = {}, opts: { hidden?: boolean; styles?: LineStyles } = {}): Computed {
  const def = indicatorDef(id)!;
  const params = { ...defaultParams(def), ...over };
  const styles = opts.styles ?? {};
  const inst = { uid: `u${uid++}`, id, params, hidden: opts.hidden ?? false, styles };
  return { inst, def, hidden: inst.hidden, out: applyStyles(def.compute(bars, params), styles) };
}
const SLOW = { len1: 20, len2: 50, len3: 100, len4: 200 };
const FAST = { len1: 3, len2: 5, len3: 10, len4: 20 };

describe('rampColor', () => {
  it('runs from the first stop at 3 to the last at 200, clamped outside', () => {
    expect(rampColor(3, R)).toBe(R[0]);
    expect(rampColor(200, R)).toBe(R[3]);
    expect(rampColor(1, R)).toBe(R[0]);
    expect(rampColor(500, R)).toBe(R[3]);
  });
  it('hits the second stop a third of the way along the log scale', () => {
    expect(rampColor(Math.exp(Math.log(3) + (Math.log(200) - Math.log(3)) / 3), R)).toBe(R[1]);
  });
});

it('maWidth steps up at 10, 50 and 150', () => {
  expect([3, 9, 10, 49, 50, 149, 150, 200].map(maWidth)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
});

it('withAlpha appends a two-digit alpha, lowercased', () => {
  expect(withAlpha('#AABBCC', 0x40)).toBe('#aabbcc40');
  expect(withAlpha('#aabbcc', 5)).toBe('#aabbcc05');
});

it('maKey joins the uid and line index', () => {
  expect(maKey('abc', 2)).toBe('abc:2');
});

describe('applyClearLines', () => {
  it('styles by period, drops a repeated period, and tags with the period alone', () => {
    const [slow, fast] = applyClearLines([row('mma', SLOW), row('mma', FAST)], R);
    expect(slow.out!.lines.map(l => [l.color, l.width, l.tag])).toEqual(
      [20, 50, 100, 200].map(p => [rampColor(p, R), maWidth(p), String(p)]),
    );
    expect(fast.out!.lines.map(l => l.tag)).toEqual(['3', '5', '10']);
  });

  it('mixed types tag with type, and SMA 20 and EMA 20 are not duplicates', () => {
    const [mma, ema] = applyClearLines([row('mma', SLOW), row('ema')], R);
    expect(mma.out!.lines.map(l => l.tag)).toEqual(['SMA 20', 'SMA 50', 'SMA 100', 'SMA 200']);
    expect(ema.out!.lines.map(l => l.tag)).toEqual(['EMA 20']);
  });

  it('keeps dash but replaces a saved colour and width', () => {
    const [r] = applyClearLines([row('mma', SLOW, { styles: { 0: { dash: 'dotted', width: 4, color: '#123456' } } })], R);
    const l = r.out!.lines[0];
    expect([l.dash, l.width, l.color]).toEqual(['dotted', 2, rampColor(20, R)]);
  });

  it('hidden rows do not claim a period', () => {
    const [hidden, shown] = applyClearLines([row('sma', {}, { hidden: true }), row('sma')], R);
    expect(shown.out!.lines.map(l => l.tag)).toEqual(['20']);
    expect(hidden.out!.lines[0].color).toBe(rampColor(20, R));
  });

  it('a type only in a hidden row does not make the tags mixed', () => {
    const [, sma] = applyClearLines([row('ema', {}, { hidden: true }), row('sma')], R);
    expect(sma.out!.lines[0].tag).toBe('20');
  });

  it('leaves non-MA rows and rows without bars as they are', () => {
    const rsi = row('rsi');
    const empty = { ...row('sma'), out: null };
    const [a, b] = applyClearLines([rsi, empty], R);
    expect(a).toBe(rsi);
    expect(b).toBe(empty);
  });

  it('off is applyStyles: the input rows are not changed', () => {
    const input = row('mma', SLOW, { styles: { 1: { color: '#123456' } } });
    const before = JSON.stringify(input);
    applyClearLines([input], R);
    expect(JSON.stringify(input)).toBe(before);
    expect(input.out!.lines[1].color).toBe('#123456');
  });
});

describe('spotlightStyle', () => {
  it('renders moving averages at 40% opacity and sleek width at rest so candles stay the hero', () => {
    expect(spotlightStyle('#112233', 2, 'a:0', null)).toEqual({ color: '#11223366', lineWidth: 2 });
    expect(spotlightStyle('#112233', 4, 'a:0', null)).toEqual({ color: '#11223366', lineWidth: 2 });
  });
  it('elevates the spotlit line to 100% opacity and thickens it, capped at 3', () => {
    expect(spotlightStyle('#112233', 1, 'a:0', 'a:0')).toEqual({ color: '#112233', lineWidth: 2 });
    expect(spotlightStyle('#112233', 2, 'a:0', 'a:0')).toEqual({ color: '#112233', lineWidth: 3 });
    expect(spotlightStyle('#112233', 4, 'a:0', 'a:0')).toEqual({ color: '#112233', lineWidth: 3 });
  });
  it('dims sibling moving averages while one line is spotlit', () => {
    expect(spotlightStyle('#112233', 2, 'a:1', 'a:0')).toEqual({ color: '#1122332e', lineWidth: 2 });
  });
});

describe('tags', () => {
  it('lastFinite finds the last bar with a value', () => {
    expect(lastFinite([1, 2, NaN])).toBe(1);
  });
  it('lastFinite returns -1 for an all-NaN line', () => {
    expect(lastFinite([NaN, NaN])).toBe(-1);
    expect(lastFinite([])).toBe(-1);
  });
  it('maTags lists the tagged lines of visible rows, keyed by uid and line', () => {
    const rows = applyClearLines([row('mma', SLOW), row('sma', {}, { hidden: true }), row('rsi')], R);
    const tags = maTags(rows);
    expect(tags.map(t => t.text)).toEqual(['20', '50', '100', '200']);
    expect(tags[1].key).toBe(maKey(rows[0].inst.uid, 1));
    expect(tags[1].color).toBe(rampColor(50, R));
    expect(tags[1].values).toBe(rows[0].out!.lines[1].values);
    expect(tags.map(t => t.period)).toEqual([20, 50, 100, 200]);
  });
});
