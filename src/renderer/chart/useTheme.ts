// The current colour theme, candle outline and Clear lines as React state: a component that copies colours out of COLORS lists them as
// dependencies.
import { useSyncExternalStore } from 'react';
import { allThemes, currentClearLines, currentOutline, currentTheme, subscribeTheme, type CandleOutline, type Theme, type ThemeId } from './theme';

export const useThemeId = (): ThemeId => useSyncExternalStore(subscribeTheme, currentTheme);
export const useThemes = (): readonly Theme[] => useSyncExternalStore(subscribeTheme, allThemes);
export const useCandleOutline = (): CandleOutline => useSyncExternalStore(subscribeTheme, currentOutline);
export const useClearLines = (): boolean => useSyncExternalStore(subscribeTheme, currentClearLines);
