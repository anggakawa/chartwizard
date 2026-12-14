export type Bar = { t: number /* yyyymmdd */; o: number; h: number; l: number; c: number; v: number };
export type Pt = { idx: number; price: number };
export type PatternKind = 'classic' | 'candle' | 'level' | 'divergence';
export type Bias = 'bullish' | 'bearish' | 'neutral';
export type PatternStatus = 'forming' | 'confirmed' | 'breakout' | 'failed';
export type Timeframe = 'D' | 'W' | 'M';
export type PatternHit = {
  kind: PatternKind; name: string; bias: Bias; status: PatternStatus;
  startIdx: number; endIdx: number;
  points: (Pt & { role: string })[];
  lines?: { from: Pt; to: Pt; role: string }[];
  target?: number; invalidation?: number;
  score: number;                                    // 0..1
  confluence?: { name: string; kind: PatternKind }[];
};
