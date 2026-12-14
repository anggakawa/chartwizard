import { describe, expect, it } from 'vitest';
import { BROKER_DESKS, BROKER_WINDOWS } from '../../../src/shared/arthara';
import { DESK_LABEL, WINDOW_LABEL, fmtAvg, fmtNet, footerText, shownPayload, stateText } from '../../../src/renderer/chart/brokers-text';
import { fmtPrice } from '../../../src/renderer/format';

it('formats a net amount', () => {
  expect(fmtNet(1_109_439_526_000)).toBe('+1.11T');
  expect(fmtNet(-2_222_354_432_500)).toBe('−2.22T');
  expect(fmtNet(620_000_000_000)).toBe('+620B');
  expect(fmtNet(-45_300_000)).toBe('−45.3M');
  expect(fmtNet(900_000)).toBe('+900K');
  expect(fmtNet(999)).toBe('+999');
  expect(fmtNet(-999)).toBe('−999');
  expect(fmtNet(0)).toBe('0');
  expect(fmtNet(999_950_000_000)).toBe('+1.00T');   // rounding must not print '+1000B'
  expect(fmtNet(-999_950_000)).toBe('−1.00B');
});

it('formats an average, with a dash for none', () => {
  expect(fmtAvg(5204.39)).toBe(fmtPrice(5204.39));
  expect(fmtAvg(null)).toBe('–');
});

it('words the footer', () => {
  expect(footerText(20261113, 60, 60)).toBe('Through 2026-11-13 · 60 sessions');
  expect(footerText(20261113, 12, 60)).toBe('Through 2026-11-13 · 12 of 60 sessions stored');
  expect(footerText(20261113, 1, 1)).toBe('Through 2026-11-13 · 1 session');
});

it('labels every window and desk', () => {
  expect(BROKER_WINDOWS.map(w => WINDOW_LABEL[w])).toEqual(['1D', '5D', '20D', '60D']);
  expect(BROKER_DESKS.map(d => DESK_LABEL[d])).toEqual(['All', 'Foreign', 'Local']);
});

describe('shownPayload', () => {
  const held = { code: 'BBCA.JK', window: 20 as const, desk: 'all' as const, payload: { state: 'empty' as const, notice: null } };
  it('shows nothing when nothing is held', () => expect(shownPayload(null, 'BBCA.JK')).toBeNull());
  it('shows the held payload of the same stock', () => expect(shownPayload(held, 'BBCA.JK')).toBe(held));
  it("hides another stock's payload", () => expect(shownPayload(held, 'BBRI.JK')).toBeNull());
  it('keeps the same stock with another window shown', () => {
    const other = { ...held, window: 5 as const };
    expect(shownPayload(other, 'BBCA.JK')).toBe(other);
  });
});

it('has a text for every state but ok', () => {
  expect(stateText('noKey')).toBe('Add your Arthara key in Settings.');
  expect(stateText('off')).toBe('Broker summary is off. Turn it on in Settings.');
  expect(stateText('notIdx')).toBe('Broker summary is IDX stock data.');
  expect(stateText('empty')).toBe('No broker rows for this stock yet.');
});
