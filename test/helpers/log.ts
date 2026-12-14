import type { Log } from '../../src/main/log';

/** A `Log` that records each call as `` `${level} ${msg}` `` (level in lowercase, any `err` argument ignored). */
export function captureLog(): { log: Log & { setSecrets(s: readonly string[]): void }; lines: string[] } {
  const lines: string[] = [];
  const at = (level: 'info' | 'warn' | 'error') => (msg: string): void => {
    lines.push(`${level} ${msg}`);
  };
  return { log: { info: at('info'), warn: at('warn'), error: at('error'), setSecrets: () => {} }, lines };
}
