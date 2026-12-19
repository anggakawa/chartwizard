import { describe, expect, it } from 'vitest';
import { createIncrementalScanner, scanSeries, type Bar } from '../../src/engine';

function makeBars(n: number): Bar[] {
  const out: Bar[] = [];
  let price = 1000;
  for (let i = 0; i < n; i++) {
    // Multi-frequency wave + deterministic pseudo-noise to trigger pivots, doubles, H&S, triangles, flags, cups, divergences, candles
    const wave = Math.sin(i / 7) * 45 + Math.cos(i / 19) * 80 + Math.sin(i / 41) * 120;
    const step = ((i * 37) % 19 - 9) * 3.5;
    const o = Math.max(50, price);
    const c = Math.max(50, 1000 + wave + step);
    const h = Math.max(o, c) + 5 + ((i * 17) % 15);
    const l = Math.max(10, Math.min(o, c) - 5 - ((i * 13) % 15));
    const v = 100_000 + ((i * 29) % 250_000) * (i % 11 === 0 ? 3 : 1);
    out.push({ t: 20200101 + i, o, h, l, c, v });
    price = c;
  }
  return out;
}

describe('createIncrementalScanner', () => {
  it('matches scanSeries bit-for-bit on every day for classic+divergence and full confluence', () => {
    const bars = makeBars(260);
    const scanner = createIncrementalScanner(bars);
    const liveWithin = 15;

    for (let i = 0; i < bars.length; i++) {
      scanner.step(i);
      const incFirst = scanner.scanClassicAndDivergence(liveWithin);
      const refFirst = scanSeries(bars.slice(0, i + 1), { kinds: ['classic', 'divergence'], liveWithin });
      expect(incFirst).toEqual(refFirst);

      if (incFirst.some(h => h.status === 'confirmed' || h.status === 'breakout')) {
        const incEvery = scanner.scanEveryForClassicDiv(liveWithin);
        const refEvery = scanSeries(bars.slice(0, i + 1), { liveWithin })
          .filter(h => h.kind === 'classic' || h.kind === 'divergence');
        expect(incEvery).toEqual(refEvery);
      }
    }

    expect(scanner.allCandles()).toEqual(scanSeries([...bars], { kinds: ['candle'] }));
  });
});
