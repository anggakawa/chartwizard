import { describe, expect, it } from 'vitest';
import type { Bar } from '../../src/shared/types';
import { AFTER_BARS, buildTradeSnippet, elliottParams, onEntryBasis, type SnippetTrade } from '../../src/renderer/journal/trade-snippet';

/** Weekday-free daily keys from 1 Jan 2026. */
const key = (i: number) => {
  const d = new Date(Date.UTC(2026, 0, 1 + i));
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
};
/** Bars whose close runs straight between the anchors `[index, price]`. */
function path(anchors: [number, number][]): Bar[] {
  const out: Bar[] = [];
  for (let a = 1; a < anchors.length; a++) {
    const [i0, p0] = anchors[a - 1], [i1, p1] = anchors[a];
    for (let i = i0; i < i1; i++) {
      const c = p0 + ((p1 - p0) * (i - i0)) / (i1 - i0);
      out.push({ t: key(i), o: c, h: c + 4, l: c - 4, c, v: 1000 });
    }
  }
  return out;
}
// 0 at 1000, A at 1300, B at 1120, then up: an A-B-C whose C targets lie above the entry.
const rising = path([[0, 1200], [30, 1000], [60, 1300], [80, 1120], [140, 1720], [180, 1500]]);
const params = elliottParams(null);
const trade = (o: Partial<SnippetTrade> = {}): SnippetTrade =>
  ({ code: 'TEST', side: 'long', avgEntry: 1170, avgExit: 1300, entryTime: key(85), exitTime: key(98), ...o });

describe('buildTradeSnippet', () => {
  it('draws the levels known at the entry: later bars do not change them', () => {
    const s = buildTradeSnippet(trade(), rising, rising, params)!;
    expect(s.targets.length).toBeGreaterThan(0);
    const crash = [...rising.slice(0, 85), ...rising.slice(85).map(b => ({ ...b, o: 500, h: 504, l: 496, c: 500 }))];
    const t = buildTradeSnippet(trade(), crash, crash, params)!;
    expect(t.targets.map(x => [x.label, x.price])).toEqual(s.targets.map(x => [x.label, x.price]));
    expect(t.targets.every(x => x.when === null && x.t === null)).toBe(true);
    expect(t.invalidation?.when).toBe('entryDay');
  });

  it('says whether each target was reached before the exit, after it, or not at all', () => {
    const s = buildTradeSnippet(trade(), rising, rising, params)!;
    for (const x of s.targets) {
      const i = s.bars.findIndex((b, j) => j >= s.entryIdx && b.h >= x.price);
      const when = i < 0 ? null : i === s.entryIdx ? 'entryDay' : i > s.exitIdx! ? 'after' : 'held';
      expect([x.label, x.when, x.t]).toEqual([x.label, when, i < 0 ? null : s.bars[i].t]);
    }
    expect(new Set(s.targets.map(x => x.when)).size).toBeGreaterThan(1);
    expect(s.targets.map(x => x.price)).toEqual(s.targets.map(x => x.price).sort((a, b) => a - b));
  });

  it('shows up to AFTER_BARS after the exit and the move over them', () => {
    const s = buildTradeSnippet(trade(), rising, rising, params)!;
    expect(s.bars.length - 1 - s.exitIdx!).toBe(AFTER_BARS);
    expect(s.after).toEqual({ bars: AFTER_BARS, pct: (rising[98 + AFTER_BARS].c / 1300 - 1) * 100 });
    expect(buildTradeSnippet(trade({ exitTime: rising.at(-1)!.t }), rising, rising, params)!.after).toBeNull();
  });

  it('a short looks for its targets below the entry', () => {
    const falling = rising.map(b => ({ ...b, o: 3000 - b.o, h: 3000 - b.l, l: 3000 - b.h, c: 3000 - b.c }));
    const s = buildTradeSnippet(trade({ side: 'short', avgEntry: 1830, avgExit: 1700 }), falling, falling, params)!;
    expect(s.targets.length).toBeGreaterThan(0);
    expect(s.targets.every(x => x.price < 1830)).toBe(true);
    expect(s.targets.some(x => x.when !== null)).toBe(true);
  });

  it('says when the count pointed against the trade', () => {
    expect(buildTradeSnippet(trade(), rising, rising, params)!.against).toBeNull();
    expect(buildTradeSnippet(trade({ side: 'short' }), rising, rising, params)!.against).toBeGreaterThan(1170);
  });

  it('is null when the history starts after the entry', () => {
    expect(buildTradeSnippet(trade({ entryTime: 20250101 }), rising, rising, params)).toBeNull();
  });
});

it('puts adjusted bars on the prices of the entry day', () => {
  const raw = rising.slice(0, 3), adj = raw.map(b => ({ ...b, o: b.o / 2, h: b.h / 2, l: b.l / 2, c: b.c / 2 }));
  expect(onEntryBasis(adj, raw, 1)[2].c).toBeCloseTo(raw[2].c);
});

it('takes the saved Auto Elliott settings, with the levels always on', () => {
  const saved = JSON.stringify([{ uid: 'a', id: 'autoElliott', params: { ...params, fibScale: 'Linear', showFib: 'Off' }, visible: true }]);
  expect(elliottParams(saved)).toMatchObject({ fibScale: 'Linear', showFib: 'On' });
  expect(elliottParams(null)).toMatchObject({ fibScale: 'Log', showFib: 'On', showAlt: 'Off' });
});
