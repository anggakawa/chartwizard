import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { generateBars } from '../../scripts/fixtures/synth-bars.mjs';

type TalibFx = { ticker: string; source: string; bars: number[][]; signals: Record<string, [number, number][]> };
const DIR = fileURLToPath(new URL('../fixtures/talib/', import.meta.url));
const FIXTURES: [string, number][] = [['SYN1', 1], ['SYN2', 2]];

describe('synthetic TA-Lib fixtures', () => {
  it.each(FIXTURES)('%s: generateBars is deterministic', (_, seed) => {
    expect(generateBars(seed)).toEqual(generateBars(seed));
  });
  it.each(FIXTURES)('%s: the committed bars are generateBars(seed)', (ticker, seed) => {
    const text = readFileSync(join(DIR, `${ticker}.json`), 'utf8').replace(/\r\n/g, '\n');
    const fx = JSON.parse(text) as TalibFx;
    expect(Object.keys(fx)).toEqual(['ticker', 'source', 'bars', 'signals']);
    expect(fx.ticker).toBe(ticker);
    expect(fx.source).toBe('TA-Lib 0.4.0 via talib-wasm@3.0.1');
    expect(fx.bars).toEqual(generateBars(seed));
    expect(text).toBe(`${JSON.stringify(fx, null, 2)}\n`);
  });
  it('the walk is 1,500 weekday bars from 20180102', () => {
    const bars = generateBars(1);
    expect(bars).toHaveLength(1500);
    expect(bars[0][0]).toBe(20180102);
    for (const [t, o, h, l, c, v] of bars) {
      const d = new Date(Date.UTC(Math.floor(t / 10000), (Math.floor(t / 100) % 100) - 1, t % 100));
      expect(d.getUTCDay(), `${t} is a weekday`).toBeGreaterThan(0);
      expect(d.getUTCDay(), `${t} is a weekday`).toBeLessThan(6);
      expect(h, `${t} high`).toBeGreaterThanOrEqual(Math.max(o, c));
      expect(l, `${t} low`).toBeLessThanOrEqual(Math.min(o, c));
      expect(h, `${t} range`).toBeGreaterThan(l);
      expect(v, `${t} volume`).toBeGreaterThan(0);
    }
  });
});
