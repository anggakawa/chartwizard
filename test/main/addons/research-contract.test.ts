import { describe, expect, it } from 'vitest';
import { isWorkerEngine, RESEARCH_API_VERSION } from '../../../src/main/addons/research-contract';

describe('research contract', () => {
  it('accepts only an apiVersion 2 engine with every function', () => {
    const fn = () => undefined;
    const full = { apiVersion: 2, backtestVersion: 'bt1', buildBacktest: fn, readStats: fn, readOccurrences: fn, readSummary: fn, runStrategy: fn, readStrategyTrades: fn };
    expect(RESEARCH_API_VERSION).toBe(2);
    expect(isWorkerEngine(full)).toBe(true);
    expect(isWorkerEngine({ ...full, apiVersion: 1 })).toBe(false);
    expect(isWorkerEngine({ simulateTrade: fn, aggregateTrades: fn, patternLevels: fn, tradeExcess: fn, aggregate: fn, periodCutoff: fn, summarize: fn })).toBe(false);
    expect(isWorkerEngine({ ...full, readSummary: undefined })).toBe(false);
    expect(isWorkerEngine(null)).toBe(false);
    expect(isWorkerEngine('v2')).toBe(false);
  });
});
