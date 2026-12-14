import type { IdxApi } from '../shared/ipc';

/** The preload bridge. Components import this instead of reaching for `window` themselves. */
export const api: IdxApi = window.idx;
