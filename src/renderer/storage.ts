// Local storage for per-viewer settings. It can throw (blocked or full), so a failure reads as nothing saved.

/** The saved text under `key`, or null when there is none or storage is unavailable. */
export function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Saves `value` under `key`; when storage fails it still applies until the app closes. */
export function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // not saved: it still applies until the app closes
  }
}
