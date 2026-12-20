// Crypto's daily volume by side, for the Delta of daily and weekly charts: read from the exchange when a chart asks, kept an hour.
import type { DataProvider, TakerBar } from '../providers/types';

/** The days, oldest first; `none`: the exchange serving the coin does not report it; `failed`: it could not be read this time. */
export type TakerDays = { state: 'ok'; days: TakerBar[] } | { state: 'none' } | { state: 'failed' };

const KEEP_MS = 3_600_000;
const RETRY_MS = 60_000;
/** A chart waits this long at most: one slower answer is kept for its next load. */
const WAIT_MS = 4000;
const MAX_KEPT = 50;

export function createTakerDays(d: {
  provider: () => DataProvider | string; now: () => number; warn: (m: string) => void; waitMs?: number;
}): (code: string) => Promise<TakerDays> {
  const kept = new Map<string, { at: number; answer: TakerDays }>();
  const running = new Map<string, Promise<TakerDays>>();

  async function fetchOne(code: string, provider: DataProvider): Promise<TakerDays> {
    let answer: TakerDays;
    try {
      const days = await provider.takerDays?.(code);
      answer = days ? { state: 'ok', days } : { state: 'none' };
    } catch (e) {
      d.warn(`${code}: reading its daily volume by side failed: ${e instanceof Error ? e.message : String(e)}`);
      answer = { state: 'failed' };
    }
    kept.delete(code);
    kept.set(code, { at: d.now(), answer });
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
    return answer;
  }

  return (code) => {
    const provider = d.provider();
    if (typeof provider === 'string') return Promise.resolve({ state: 'none' });
    const hit = kept.get(code);
    if (hit !== undefined && d.now() - hit.at < (hit.answer.state === 'failed' ? RETRY_MS : KEEP_MS)) return Promise.resolve(hit.answer);
    let attempt = running.get(code);
    if (attempt === undefined) {
      attempt = fetchOne(code, provider).finally(() => running.delete(code));
      running.set(code, attempt);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<TakerDays>((resolve) => { timer = setTimeout(() => resolve({ state: 'failed' }), d.waitMs ?? WAIT_MS); });
    return Promise.race([attempt, late]).finally(() => clearTimeout(timer));
  };
}
