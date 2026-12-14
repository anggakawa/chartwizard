// What the app knows about updating itself, shared by the main process and the renderer. Types only: no runtime code, so the preload bundle stays self-contained.
export type UpdateState =
  | { kind: 'unsupported' } // a development build: never checks
  | { kind: 'idle' } // nothing checked yet this run
  | { kind: 'checking' }
  | { kind: 'up-to-date'; checkedAt: number }
  | { kind: 'downloading'; version: string; percent: number }
  | { kind: 'ready'; version: string } // downloaded, waits for Restart now
  | { kind: 'error'; message: string; checkedAt: number };
/** `checkedAt` is Unix milliseconds; `percent` is 0-100. */
export type UpdateStatus = { auto: boolean; current: string; state: UpdateState };
export type InstallResult = 'restarting' | 'busy' | 'not-ready';
