// Renderer-side reactive store for active SDK v3 add-on contributions (themes, indicators, screener presets,
// panels, commands). Hydrates once from `api.getAddonContributions()` and stays live via `api.onAddonsChanged()`.
import { useSyncExternalStore } from 'react';
import type { ActiveAddonContributions } from '../shared/addon-sdk';
import { api } from './api';
import { setAddonIndicators } from './chart/indicators';
import { setAddonThemes } from './chart/theme';
import { setAddonScreenerMetrics } from './screener/metrics-meta';
import { setAddonScreenerPresets } from './screener/presets';

const EMPTY: ActiveAddonContributions = {
  themes: [],
  indicators: [],
  detectors: [],
  screenerMetrics: [],
  screenerPresets: [],
  panels: [],
  commands: [],
  mcpTools: [],
};

let current: ActiveAddonContributions = EMPTY;
const listeners = new Set<() => void>();
let initialized = false;

function applyContributions(next: ActiveAddonContributions): void {
  current = next;
  setAddonThemes(next.themes);
  setAddonIndicators(next.indicators);
  setAddonScreenerMetrics(next.screenerMetrics);
  setAddonScreenerPresets(next.screenerPresets);
  for (const fn of listeners) fn();
}

/** Starts syncing add-on contributions from Main; safe to call multiple times (idempotent). */
export function initAddonContributions(): void {
  if (initialized) return;
  initialized = true;
  if (typeof api.getAddonContributions === 'function') {
    void api.getAddonContributions().then(applyContributions, () => {});
  }
  if (typeof api.onAddonsChanged === 'function') {
    api.onAddonsChanged(applyContributions);
  }
}

export function subscribeAddonContributions(fn: () => void): () => void {
  initAddonContributions();
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export const getAddonContributions = (): ActiveAddonContributions => current;

export function useAddonContributions(): ActiveAddonContributions {
  return useSyncExternalStore(subscribeAddonContributions, getAddonContributions);
}
