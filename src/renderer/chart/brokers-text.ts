// The Brokers panel's words and number formats. Pure: no DOM, no window.idx.
import type { BrokerDesk, BrokerSummaryPayload, BrokerWindow } from '../../shared/arthara';
import { EXTRA_SOURCE_NAMES, extraSourceCredit, type ExtraSource } from '../../shared/invezgo';
import { fmtPrice, ymdToIso } from '../format';

/** Thousand, million, billion, trillion. */
const UNITS = ['K', 'M', 'B', 'T'];
const MINUS = '−';

/** `v` (at least 1) with three significant digits: 620, 45.3, 1.11. */
function threeDigits(v: number): string {
  return v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2);
}

/** A signed compact rupiah amount: '+1.11T', '−2.22T', '+620B', '−45.3M', '+900K', '0'. Three significant digits; the minus is U+2212. */
export function fmtNet(v: number): string {
  if (v === 0) return '0';
  const sign = v > 0 ? '+' : MINUS;
  const abs = Math.abs(v);
  if (abs < 999.5) return `${sign}${Math.round(abs)}`;
  let unit = 0;
  while (unit < UNITS.length - 1 && abs >= 1000 ** (unit + 2)) unit++;
  let text = threeDigits(abs / 1000 ** (unit + 1));
  // Rounding can reach 1000 of the unit: that is 1 of the next one, never '1000B'.
  if (Number(text) >= 1000 && unit < UNITS.length - 1) {
    unit++;
    text = threeDigits(abs / 1000 ** (unit + 1));
  }
  return `${sign}${text}${UNITS[unit]}`;
}

/** The side's average price as `fmtPrice` prints one; '–' for null. */
export function fmtAvg(v: number | null): string {
  return v === null ? '–' : fmtPrice(v);
}

/** How long the panel waits after the stock last changed before it asks: arrowing through a list asks only for where it stops. */
export const BROKERS_DEBOUNCE_MS = 400;

export const WINDOW_LABEL:Record<BrokerWindow, string> = { 1: '1D', 5: '5D', 20: '20D', 60: '60D' };
export const DESK_LABEL: Record<BrokerDesk, string> = { all: 'All', foreign: 'Foreign', local: 'Local' };

/** 'Through 2026-11-13 · 60 sessions'; '… · 12 of 60 sessions stored' when the window is cut short. Arthara's data adds ' · Data: Arthara'. */
export function footerText(through: number, sessions: number, window: BrokerWindow, source?: ExtraSource): string {
  const count = sessions < window ? `${sessions} of ${window} sessions stored` : `${sessions} ${sessions === 1 ? 'session' : 'sessions'}`;
  const credit = extraSourceCredit(source);
  return `Through ${ymdToIso(through)} · ${count}${credit === '' ? '' : ` · ${credit}`}`;
}

const STATE_TEXT: Record<Exclude<BrokerSummaryPayload['state'], 'ok'>, string> = {
  noKey: 'Add your Arthara key in Settings.',
  off: 'Broker summary is off. Turn it on in Settings.',
  notIdx: 'Broker summary is IDX stock data.',
  empty: 'No broker rows for this stock yet.',
};

/** An answer kept with the request it answers. */
export type HeldSummary = { code: string; window: BrokerWindow; desk: BrokerDesk; payload: BrokerSummaryPayload };

/** The held answer when it is for stock `code`, else null: another stock's brokers are never shown under this code. */
export function shownPayload(held: HeldSummary | null, code: string): HeldSummary | null {
  return held !== null && held.code === code ? held : null;
}

/** What the panel shows in place of the table for each state but `ok`. `source`: the active extra-data source, whose key is the one missing. */
export function stateText(state: Exclude<BrokerSummaryPayload['state'], 'ok'>, source: ExtraSource = 'arthara'): string {
  if (state === 'noKey') return source === 'artharaAddon' ? `Activate ${EXTRA_SOURCE_NAMES[source]} in Settings.` : `Add your ${EXTRA_SOURCE_NAMES[source]} key in Settings.`;
  return STATE_TEXT[state];
}
