/** Types for the plain-Node synthetic-bar generator: the test imports generateBars, the CLI uses the rest. */
export const TICKERS: Record<string, number>;
/** Deterministic rows `[t, o, h, l, c, v]`, 1,500 weekday bars from 20180102. */
export function generateBars(seed: number): number[][];
/** Throws unless every CDL function found at least five non-zero signals. */
export function assertCoverage(signals: Record<string, [number, number][]>): void;
