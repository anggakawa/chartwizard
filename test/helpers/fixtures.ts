import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import type { Bar } from '../../src/shared/types';

const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** Parses the JSON file `rel` (relative to test/fixtures/). */
export function readFixture<T>(rel: string): T {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, rel), 'utf8')) as T;
}

/** Converts fixture rows [t, o, h, l, c, v] to bars. */
export function toBars(rows: number[][]): Bar[] {
  return rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
}

/** Equal lengths, null in `expected` <=> NaN in `actual`, otherwise |actual - expected| <= tol. */
export function expectSeriesClose(actual: number[], expected: (number | null)[], tol = 1e-9): void {
  expect(actual.length, 'series length').toBe(expected.length);
  actual.forEach((a, i) => {
    const e = expected[i];
    if (e === null) {
      expect(a, `index ${i} should be NaN`).toBeNaN();
    } else {
      expect(Number.isNaN(a), `index ${i} is NaN, expected ${e}`).toBe(false);
      expect(Math.abs(a - e), `index ${i}: ${a} vs ${e}`).toBeLessThanOrEqual(tol);
    }
  });
}
