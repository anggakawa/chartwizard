import { describe, expect, it } from 'vitest';
import { artharaUniverse, newestSessions, sessionsThrough } from '../../../src/main/arthara/universe';
import { openDb } from '../../../src/main/db/open';
import type { Bar } from '../../../src/shared/types';
import { seedTickers } from '../../helpers/app-db';

/** 25 weekdays from Mon 2026-10-05; the newest 20 start at the sixth. */
const DATES: number[] = [];
for (let d = new Date(Date.UTC(2026, 9, 5)); DATES.length < 25; d = new Date(d.getTime() + 864e5)) {
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) DATES.push(d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate());
}
/** A flat series of `close` × `volume` a session over `dates`. */
const flat = (close: number, volume: number, dates: number[] = DATES): Bar[] => dates.map(t => ({ t, o: close, h: close, l: close, c: close, v: volume }));

const seed = () => {
  const db = openDb(':memory:');
  seedTickers(db, {
    SMALL: flat(10, 1e6), // 1e7
    BIG: flat(100, 1e8), // 1e10
    MID: flat(100, 1e7), // 1e9
    AAA: flat(10, 1e6), // 1e7, ties with SMALL
    OLD: flat(500, 1e9, DATES.slice(0, 5)), // the most traded, but its bars all predate the newest 20 sessions
  });
  return db;
};

describe('artharaUniverse', () => {
  it('lists traded IDX stocks by value, without the index', () => {
    expect(artharaUniverse(seed(), 1e9).codes).toEqual(['BIG', 'MID', 'AAA', 'SMALL']);
  });

  it('leaves out a stock with no bar in the newest 20 sessions', () => {
    expect(artharaUniverse(seed(), 1e9).codes).not.toContain('OLD');
  });

  it('marks the stocks at or above the threshold liquid', () => {
    expect(artharaUniverse(seed(), 1e9).liquid).toEqual(new Set(['BIG', 'MID']));
    expect(artharaUniverse(seed(), 1e10).liquid).toEqual(new Set(['BIG']));
    expect(artharaUniverse(seed(), 1e12).liquid).toEqual(new Set());
  });

  it('is empty before the first sync', () => {
    expect(artharaUniverse(openDb(':memory:'), 1e9)).toEqual({ codes: [], liquid: new Set() });
  });
});

describe('newestSessions', () => {
  it('gives the newest index dates, oldest first', () => {
    expect(newestSessions(seed(), 3)).toEqual(DATES.slice(-3));
  });
});

describe('sessionsThrough', () => {
  it('gives the newest sessions at or before the as-of', () => {
    expect(sessionsThrough(seed(), 3, DATES[20])).toEqual(DATES.slice(18, 21));
    expect(sessionsThrough(seed(), 3, DATES[24])).toEqual(DATES.slice(-3));
  });

  it('ends at an as-of newer than every stored session', () => {
    expect(sessionsThrough(seed(), 3, 20261201)).toEqual([...DATES.slice(-3), 20261201]);
  });

  it('is empty before the first sync', () => {
    expect(sessionsThrough(openDb(':memory:'), 3, 20261201)).toEqual([]);
  });
});
