import type { IdxApi } from '../shared/ipc';

declare global {
  interface Window {
    /** Exposed by `src/preload/index.ts`. */
    idx: IdxApi;
  }
}
