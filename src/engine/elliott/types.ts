// Shared data types for the causal Elliott Wave engine and Auto-Fibonacci price projection layer.

export type WaveKind = 'impulse' | 'zigzag';
export type WaveDirection = 1 | -1; // 1 = bullish impulse / upward zigzag, -1 = bearish impulse / downward zigzag

export type WaveStage =
  | 'forming_w2'
  | 'forming_w3'
  | 'forming_w4'
  | 'forming_w5'
  | 'complete_impulse'
  | 'forming_b'
  | 'forming_c'
  | 'complete_zigzag';

export type WavePoint = {
  idx: number;
  price: number;
  label: string;       // '0' | '1' | '2' | '3' | '4' | '5' | 'A' | 'B' | 'C'
  confirmed: boolean;
  confirmedAt: number; // bar index that confirmed the pivot, or -1 if live candidate
};

export type WaveScoreBreakdown = {
  total: number;
  fib: number;
  ewo: number;
  fractal: number;
  geom: number;
};

export type WaveCount = {
  kind: WaveKind;
  dir: WaveDirection;
  degree: number;        // ATR zigzag deviation scale k
  degreeLabel: string;   // 'Minor' | 'Intermediate' | 'Primary' | custom
  stage: WaveStage;
  points: WavePoint[];
  score: number;         // 0..1
  breakdown: WaveScoreBreakdown;
  invalidation: number;
  invalidated: boolean;
  invalidatedAt?: number;
};

export type FibLevelTarget = {
  ratio: number;
  price: number;
  label: string;
  inZone: boolean;
  kind: 'retrace' | 'extension' | 'invalidation';
};

export type ElliottProjection = {
  stage: WaveStage;
  mode: 'retracement' | 'extension';
  summary: string;
  anchorIdx: number;
  targetLow: number;
  targetHigh: number;
  primaryTarget: number;
  invalidation: number;
  invalidationLabel: string;
  levels: FibLevelTarget[];
};

export type ElliottAnalysis = {
  primary: WaveCount | null;
  alternate: WaveCount | null;
  projection: ElliottProjection | null;
  ewo: number[];
};

export type ElliottConfig = {
  minWave1Atr: number;
  minLegBars: number;
  maxSkip: number;
  wickOverlapTolAtr: number;
  minW5Ratio: number;
  maxZigzagBRetrace: number;
  ewoFast: number;
  ewoSlow: number;
  minScore: number;
  wickTolAtr: number;
};
