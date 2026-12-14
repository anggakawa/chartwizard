import type { Bar, PatternStatus } from '../../shared/types';
import type { EngineConfig } from '../config';
import type { SeriesContext } from '../context';

/** Clamps to [0, 1]; NaN becomes 0. */
export function clamp01(x: number): number {
  return x > 0 ? (x < 1 ? x : 1) : 0;
}

/** 1 when the bar's volume reaches `cfg.volumeSpike` × a positive average volume, else 0. */
export function volumeSpike(bars: Bar[], ctx: SeriesContext, idx: number): 0 | 1 {
  const avg = ctx.volAvg[idx];
  return avg > 0 && bars[idx].v >= ctx.cfg.volumeSpike * avg ? 1 : 0;
}

/** The volume term of every classic detector: the breakout bar's volume spike, and 0 for any other status. */
export function classicVolume(bars: Bar[], ctx: SeriesContext, status: PatternStatus, endIdx: number): 0 | 1 {
  return status === 'breakout' ? volumeSpike(bars, ctx, endIdx) : 0;
}

/**
 * The `target` field of a classic hit: `{ target: x }` when the projected price `x` is positive and finite, else `{}`,
 * so the hit omits it. A measured move taller than the level it is measured from projects to zero or below.
 */
export function positiveTarget(x: number): { target?: number } {
  return x > 0 && Number.isFinite(x) ? { target: x } : {};
}

/** `score.fit·fit + score.shape·shape + score.volume·vol` with fit and shape clamped to [0, 1], the sum clamped too. */
export function classicScore(cfg: EngineConfig, fit: number, shape: number, vol: 0 | 1): number {
  return clamp01(cfg.score.fit * clamp01(fit) + cfg.score.shape * clamp01(shape) + cfg.score.volume * vol);
}

/** 1 at `lastIdx`, halving every `halfLife` bars before it. */
export function recencyWeight(idx: number, lastIdx: number, halfLife: number): number {
  return 0.5 ** ((lastIdx - idx) / halfLife);
}
