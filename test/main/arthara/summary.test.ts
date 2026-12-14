import { beforeEach, describe, expect, it } from 'vitest';
import { brokerSummary } from '../../../src/main/arthara/summary';
import { openArtharaDb, replaceBrokerNames, storeBrokerPage, type StoredBrokerRow } from '../../../src/main/db/arthara';
import type { Db } from '../../../src/main/db/open';

const sessions = Array.from({ length: 25 }, (_, i) => 20261001 + i);
const last = sessions[24];

const r = (date: number, broker: string, desk: 0 | 1, buyVal: number, sellVal: number, buyVol = buyVal / 100, sellVol = sellVal / 100): StoredBrokerRow => ({
  date, broker, desk, buyVal, sellVal, buyVol, sellVol,
});

let ax: Db;
const seed = (rows: StoredBrokerRow[], first = sessions[0], through = last): void =>
  storeBrokerPage(ax, rows.map((x) => ({ code: 'BBCA', ...x })), [{ code: 'BBCA', first, through }]);

beforeEach(() => {
  ax = openArtharaDb(':memory:');
});

describe('brokerSummary', () => {
  it('ranks the ten largest net buyers and sellers of the window', () => {
    const rows: StoredBrokerRow[] = [];
    for (let i = 1; i <= 12; i++) rows.push(r(last, `B${String(i).padStart(2, '0')}`, 0, i * 1000, 0));
    for (let i = 1; i <= 11; i++) rows.push(r(last, `S${String(i).padStart(2, '0')}`, 0, 0, i * 1000));
    rows.push(r(last, 'ZERO', 0, 500, 500));
    seed(rows);
    const s = brokerSummary(ax, 'BBCA', sessions, 1, 'all')!;
    expect(s.through).toBe(last);
    expect(s.buyers.map((b) => b.broker)).toEqual(['B12', 'B11', 'B10', 'B09', 'B08', 'B07', 'B06', 'B05', 'B04', 'B03']);
    expect(s.sellers.map((b) => b.broker)).toEqual(['S11', 'S10', 'S09', 'S08', 'S07', 'S06', 'S05', 'S04', 'S03', 'S02']);
    expect(s.sellers[0].net).toBe(-11000);
    expect([...s.buyers, ...s.sellers].some((b) => b.broker === 'ZERO')).toBe(false);
  });

  it('gives a buyer its buy average and a seller its sell average', () => {
    seed([r(last, 'A', 0, 1000, 200, 4, 1), r(last, 'W', 0, 0, 900, 0, 3)]);
    const s = brokerSummary(ax, 'BBCA', sessions, 1, 'all')!;
    expect(s.buyers[0]).toMatchObject({ broker: 'A', net: 800, avg: 250 });
    expect(s.sellers[0]).toMatchObject({ broker: 'W', net: -900, avg: 300 });
  });

  it('has no average for a side without volume', () => {
    seed([r(last, 'A', 0, 1000, 0, 0, 0)]);
    expect(brokerSummary(ax, 'BBCA', sessions, 1, 'all')!.buyers[0].avg).toBeNull();
  });

  it('reads one desk when asked', () => {
    seed([r(last, 'A', 0, 900, 0), r(last, 'A', 1, 100, 0), r(last, 'B', 1, 0, 400)]);
    const foreign = brokerSummary(ax, 'BBCA', sessions, 1, 'foreign')!;
    expect(foreign.buyers).toMatchObject([{ broker: 'A', net: 100 }]);
    expect(foreign.sellers).toMatchObject([{ broker: 'B', net: -400 }]);
    const local = brokerSummary(ax, 'BBCA', sessions, 1, 'local')!;
    expect(local.buyers).toMatchObject([{ broker: 'A', net: 900 }]);
    expect(local.sellers).toEqual([]);
    expect(brokerSummary(ax, 'BBCA', sessions, 1, 'all')!.buyers).toMatchObject([{ broker: 'A', net: 1000 }]);
  });

  it('names a broker, or shows its code when the name is unknown', () => {
    replaceBrokerNames(ax, [{ code: 'AK', name: 'UBS Sekuritas Indonesia', shortName: 'UBS', active: true }]);
    seed([r(last, 'AK', 0, 100, 0), r(last, 'QQ', 0, 0, 50)]);
    const s = brokerSummary(ax, 'BBCA', sessions, 1, 'all')!;
    expect(s.buyers[0]).toMatchObject({ broker: 'AK', name: 'UBS' });
    expect(s.sellers[0]).toMatchObject({ broker: 'QQ', name: 'QQ' });
  });

  it('sums the whole window', () => {
    seed([20, 21, 22, 23, 24].map((i) => r(sessions[i], 'A', 0, 100, 0)));
    expect(brokerSummary(ax, 'BBCA', sessions, 5, 'all')!.buyers[0].net).toBe(500);
    expect(brokerSummary(ax, 'BBCA', sessions, 1, 'all')!.buyers[0].net).toBe(100);
  });

  it('shows fewer sessions when fewer are covered', () => {
    const covered = sessions.slice(22);
    seed(covered.map((s) => r(s, 'A', 0, 100, 0)), covered[0], last);
    const s = brokerSummary(ax, 'BBCA', sessions, 20, 'all')!;
    expect(s.sessions).toBe(3);
    expect(s.buyers[0].net).toBe(300);
  });

  it("ends at the stock's through, not at the newest session", () => {
    seed([r(sessions[22], 'A', 0, 100, 0)], sessions[20], sessions[22]);
    const s = brokerSummary(ax, 'BBCA', sessions, 5, 'all')!;
    expect(s.through).toBe(sessions[22]);
    expect(s.sessions).toBe(3);
  });

  it('sums exactly the window when the through is newer than every stored session', () => {
    const newer = 20261030;
    seed([...[20, 21, 22, 23, 24].map((i) => r(sessions[i], 'A', 0, 100, 0)), r(newer, 'A', 0, 100, 0)], sessions[0], newer);
    const s = brokerSummary(ax, 'BBCA', sessions, 5, 'all')!;
    expect(s).toMatchObject({ through: newer, sessions: 5 });
    expect(s.buyers[0].net).toBe(500);
  });

  it('is null without coverage and without rows in the window', () => {
    expect(brokerSummary(ax, 'BBCA', sessions, 5, 'all')).toBeNull();
    seed([r(sessions[0], 'A', 0, 100, 0)]);
    expect(brokerSummary(ax, 'BBCA', sessions, 1, 'all')).toBeNull();
  });
});
