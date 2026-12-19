// Every pattern name a detector can emit, by kind.
import type { PatternKind } from '../shared/types';
import { CANDLE_NAMES } from './candles/detector';
import { deepFreeze } from './util/freeze';

/** Deep-frozen: a stray write throws. */
export const PATTERN_NAMES: Record<PatternKind, readonly string[]> = deepFreeze({
  candle: Object.values(CANDLE_NAMES).flat(),
  classic: [
    'double_top', 'double_bottom', 'head_and_shoulders', 'inverse_head_and_shoulders',
    'rectangle', 'ascending_triangle', 'descending_triangle', 'symmetric_triangle',
    'rising_wedge', 'falling_wedge', 'ascending_channel', 'descending_channel',
    'bull_flag', 'bull_pennant', 'bear_flag', 'bear_pennant',
    'cup_and_handle',
    'elliott_wave3_setup_bull', 'elliott_wave3_setup_bear',
    'elliott_wave5_setup_bull', 'elliott_wave5_setup_bear',
    'elliott_impulse_bull', 'elliott_impulse_bear',
    'elliott_zigzag_bull', 'elliott_zigzag_bear',
  ],
  level: ['support', 'resistance', 'trendline_up', 'trendline_down'],
  divergence: ['regular_bullish_rsi', 'regular_bearish_rsi', 'hidden_bullish_rsi', 'hidden_bearish_rsi'],
});
