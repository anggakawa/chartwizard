import { describe, expect, it } from 'vitest';
import type { IPrimitivePaneView, SeriesAttachedParameter, Time } from 'lightweight-charts';
import { FlowPrimitive } from '../../../src/renderer/chart/FlowPrimitive';
import { withAlpha } from '../../../src/renderer/chart/LevelsPrimitive';
import type { FlowProfile } from '../../../src/renderer/chart/orderflow-indicators';
import { COLORS } from '../../../src/renderer/chart/theme';
import type { Bar } from '../../../src/shared/types';

/** A 2D context that records the text and the rectangles painted on it, and ignores the rest. */
function recorder() {
  const texts: string[] = [];
  const rects: { x: number; y: number; w: number; h: number; fill: string }[] = [];
  const state: Record<string, unknown> = { fillStyle: '' };
  const ctx = new Proxy(state, {
    get(t, k) {
      if (k === 'fillText') return (s: string) => texts.push(s);
      if (k === 'fillRect') return (x: number, y: number, w: number, h: number) => rects.push({ x, y, w, h, fill: String(t.fillStyle) });
      if (k === 'measureText') return (s: string) => ({ width: s.length * 6 });
      if (k in t) return t[k as string];
      return () => undefined;
    },
    set(t, k, v) {
      t[k as string] = v;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, texts, rects };
}

function draw(view: IPrimitivePaneView, ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const target = { useMediaCoordinateSpace: (f: (s: { context: CanvasRenderingContext2D; mediaSize: { width: number; height: number } }) => void) => f({ context: ctx, mediaSize: { width, height } }) };
  view.renderer()?.draw(target as never);
}

const bar = (c: number): Bar => ({ t: 20261119, o: c, h: c, l: c, c, v: 1 });
const PROFILE: FlowProfile = {
  rows: [[980, 1, 9], [990, 2, 8], [1000, 5, 5], [1010, 9, 1], [1020, 8, 2]],
  buyers: { low: 1010, high: 1020, net: 14 }, sellers: { low: 980, high: 990, net: -14 }, sessions: 1, through: 20261119,
};

function attached(): FlowPrimitive {
  const p = new FlowPrimitive();
  p.attached({
    series: { priceToCoordinate: (x: number) => 300 - (x - 1000) * 5 },
    chart: { timeScale: () => ({ logicalToCoordinate: () => null }) },
    requestUpdate: () => undefined,
  } as unknown as SeriesAttachedParameter<Time>);
  p.setModel(PROFILE, [], [bar(995), bar(1000)]);
  return p;
}

describe('FlowPrimitive zones', () => {
  it('names each zone by its role against the last close: a sellers’ zone under the price is support', () => {
    const { ctx, texts } = recorder();
    draw(attached().paneViews()[0], ctx, 800, 600);
    expect(texts).toContain('Resistance · buy flow 1,010–1,020');
    expect(texts).toContain('Support · sell flow 980–990');
  });

  it('marks each zone on the price axis with a strip in its colour across the prices it spans', () => {
    const { ctx, rects } = recorder();
    draw(attached().priceAxisPaneViews()[0], ctx, 60, 600);
    const strips = rects.filter(r => r.x === 0 && r.w < 10);
    expect(strips.map(r => r.fill)).toEqual([withAlpha(COLORS.zoneBuy, 0.85), withAlpha(COLORS.zoneSell, 0.85)]);
    // 1,010–1,020 and half a price step (5) past each end.
    const buy = strips[0];
    expect([buy.y, buy.y + buy.h]).toEqual([300 - (1020 + 2.5 - 1000) * 5, 300 - (1010 - 2.5 - 1000) * 5]);
    expect(rects.some(r => r.w === 60 && r.y === buy.y)).toBe(true);
  });

  it('paints nothing on the axis without a profile', () => {
    const p = attached();
    p.setModel(null, [], []);
    const { ctx, rects } = recorder();
    draw(p.priceAxisPaneViews()[0], ctx, 60, 600);
    expect(rects).toEqual([]);
  });
});
