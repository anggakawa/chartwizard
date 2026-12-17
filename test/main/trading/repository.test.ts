import { describe, expect, it, vi } from 'vitest';
import { openJournalDb } from '../../../src/main/db/journal';
import {
  BookNotFoundError,
  VersionConflictError,
  archiveBookRow,
  getActiveBook,
  getBook,
  hasCommand,
  insertBook,
  listBookEvents,
  listBooks,
  runBookCommand,
  saveBook,
} from '../../../src/main/trading/repository';
import type {
  EngineResult,
  TradingBook,
  TradingEvent,
} from '../../../src/shared/trading/types';

function sampleBook(overrides: Partial<TradingBook> = {}): TradingBook {
  return {
    id: 'book-1',
    name: 'Paper IDR',
    kind: 'paper',
    currency: 'IDR',
    status: 'active',
    startingCashMinor: 100_000_000,
    cashMinor: 100_000_000,
    allowShort: false,
    settlementPolicy: 'cash-t2',
    feeSchedule: {
      id: 'idx-online-standard',
      label: 'Online Standard',
      buyBps: 15,
      sellBps: 15,
      statutory: false,
      effectiveFrom: 20260101,
      source: 'test',
      verifiedAt: '2026-12-17',
    },
    rulebookVersion: 'idx-2026-12-17',
    board: 'main',
    version: 1,
    createdAt: 1000,
    updatedAt: 1000,
    archivedAt: null,
    positions: [],
    orders: [],
    trades: [],
    fills: [],
    cashEntries: [],
    lastCloses: {},
    ...overrides,
  };
}

function bump(
  book: TradingBook,
  version: number,
  updatedAt: number,
  extra: Partial<TradingBook> = {},
): TradingBook {
  return { ...book, version, updatedAt, ...extra };
}

function event(type: TradingEvent['type'], occurredAt: number, payload: Record<string, unknown> = {}): TradingEvent {
  return { type, occurredAt, recordedAtMs: occurredAt + 1, payload };
}

describe('idempotency key ownership', () => {
  it('rejects reusing a command key on another book instead of treating it as a replay', () => {
    const jdb = openJournalDb(':memory:');
    const first = sampleBook({ id: 'book-1' });
    const second = sampleBook({ id: 'book-2' });
    insertBook(jdb, first);
    insertBook(jdb, second);
    runBookCommand(jdb, 'book-1', { idempotencyKey: 'shared-key' }, book => ({
      book: { ...book, version: book.version + 1 },
      events: [event('book.updated', 1)],
      fills: [],
      trades: [],
      value: undefined,
    }));
    expect(() => runBookCommand(jdb, 'book-2', { idempotencyKey: 'shared-key' }, book => ({
      book: { ...book, version: book.version + 1 },
      events: [],
      fills: [],
      trades: [],
      value: undefined,
    }))).toThrow(/another trading book/i);
    // The original key still replays cleanly for its owning book.
    const replay = runBookCommand(jdb, 'book-1', { idempotencyKey: 'shared-key' }, () => {
      throw new Error('must not run');
    });
    expect(replay.replayed).toBe(true);
    jdb.close();
  });
});

function resultFor<T>(book: TradingBook, events: TradingEvent[], value: T): EngineResult<T> {
  return { book, events, fills: [], trades: [], value };
}

describe('trading repository', () => {
  it('insertBook persists state and a book.created event; duplicate ids throw', () => {
    const db = openJournalDb(':memory:');
    const book = sampleBook();
    insertBook(db, book);

    expect(getBook(db, 'book-1')).toEqual(book);
    const events = listBookEvents(db, 'book-1');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      bookId: 'book-1',
      type: 'book.created',
      occurredAt: 1000,
      actor: 'system',
      idempotencyKey: null,
      payload: { name: 'Paper IDR', kind: 'paper', currency: 'IDR' },
    });
    expect(() => insertBook(db, book)).toThrow(/already exists/i);
    expect(listBookEvents(db, 'book-1')).toHaveLength(1);
    db.close();
  });

  it('listBooks filters and orders active first then updated_at DESC; malformed state throws', () => {
    const db = openJournalDb(':memory:');
    insertBook(db, sampleBook({ id: 'a', updatedAt: 100, status: 'active' }));
    insertBook(db, sampleBook({ id: 'b', updatedAt: 300, status: 'active', currency: 'USD' }));
    insertBook(db, sampleBook({ id: 'c', updatedAt: 500, status: 'archived', archivedAt: 500 }));
    insertBook(db, sampleBook({ id: 'd', updatedAt: 200, status: 'active', kind: 'replay' }));

    expect(listBooks(db).map((b) => b.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(listBooks(db, { status: 'active' }).map((b) => b.id)).toEqual(['b', 'd', 'a']);
    expect(listBooks(db, { currency: 'USD' }).map((b) => b.id)).toEqual(['b']);
    expect(listBooks(db, { kind: 'replay' }).map((b) => b.id)).toEqual(['d']);
    expect(listBooks(db, { kind: 'imported' })).toEqual([]);

    expect(getBook(db, 'missing')).toBeNull();

    db.prepare("UPDATE trading_books SET state_json = '{not json' WHERE id = 'a'").run();
    expect(() => getBook(db, 'a')).toThrow(/state_json.*a/i);
    expect(() => listBooks(db)).toThrow(/state_json/i);
    db.close();
  });

  it('getActiveBook picks the latest active book by kind and currency', () => {
    const db = openJournalDb(':memory:');
    insertBook(db, sampleBook({ id: 'old', updatedAt: 100, createdAt: 50 }));
    insertBook(db, sampleBook({ id: 'new', updatedAt: 200, createdAt: 60 }));
    insertBook(db, sampleBook({ id: 'archived', status: 'archived', archivedAt: 900, updatedAt: 900 }));
    insertBook(db, sampleBook({ id: 'usd', currency: 'USD', updatedAt: 999 }));
    insertBook(db, sampleBook({ id: 'replay', kind: 'replay', updatedAt: 998 }));

    expect(getActiveBook(db, 'IDR')?.id).toBe('new');
    expect(getActiveBook(db, 'IDR', 'paper')?.id).toBe('new');
    expect(getActiveBook(db, 'IDR', 'replay')?.id).toBe('replay');
    expect(getActiveBook(db, 'USD')?.id).toBe('usd');
    expect(getActiveBook(db, 'USD', 'imported')).toBeNull();
    db.close();
  });

  it('saveBook updates the row, appends events, and enforces expectedVersion', () => {
    const db = openJournalDb(':memory:');
    const initial = sampleBook();
    insertBook(db, initial);

    const updated = bump(initial, 2, 2000, { name: 'Renamed' });
    saveBook(db, updated, {
      expectedVersion: 1,
      events: [event('cash.entry', 1500, { amountMinor: 5 })],
      actor: 'tester',
      nowMs: 2000,
    });
    expect(getBook(db, 'book-1')).toEqual(updated);
    expect(listBookEvents(db, 'book-1').map((e) => e.type)).toEqual(['book.created', 'cash.entry']);
    expect(listBookEvents(db, 'book-1')[1].actor).toBe('tester');

    // Wrong expectedVersion must leave the DB untouched and append no events.
    const conflict = bump(updated, 3, 3000, { name: 'Should Not Persist' });
    expect(() =>
      saveBook(db, conflict, { expectedVersion: 1, events: [event('order.placed', 2500)] }),
    ).toThrow(VersionConflictError);
    expect(getBook(db, 'book-1')).toEqual(updated);
    expect(listBookEvents(db, 'book-1')).toHaveLength(2);

    expect(() => saveBook(db, sampleBook({ id: 'nope' }), { expectedVersion: 1 })).toThrow(
      VersionConflictError,
    );
    expect(() => saveBook(db, sampleBook({ id: 'nope' }))).toThrow(BookNotFoundError);
    db.close();
  });

  it('saveBook with an idempotency key is a stable no-op on retry', () => {
    const db = openJournalDb(':memory:');
    const initial = sampleBook();
    insertBook(db, initial);
    const updated = bump(initial, 2, 2000);
    saveBook(db, updated, { idempotencyKey: 'cmd-1', nowMs: 2000 });
    expect(hasCommand(db, 'cmd-1')).toBe(true);

    saveBook(
      db,
      bump(updated, 2, 9999, { name: 'Replay attempt' }),
      { idempotencyKey: 'cmd-1', events: [event('book.archived', 9999)], nowMs: 9999 },
    );
    expect(getBook(db, 'book-1')).toEqual(updated);
    expect(listBookEvents(db, 'book-1')).toHaveLength(1);
    db.close();
  });

  it('runBookCommand persists state, events and command; retry does not call fn again', () => {
    const db = openJournalDb(':memory:');
    const initial = sampleBook();
    insertBook(db, initial);

    const fn = vi.fn((book: TradingBook): EngineResult<{ ok: boolean }> => {
      const next = bump(book, book.version + 1, 5000, { cashMinor: book.cashMinor - 100 });
      return resultFor(next, [event('order.placed', 4000, { code: 'BBCA' })], { ok: true });
    });
    const outcome = runBookCommand(db, 'book-1', { idempotencyKey: 'order-1', nowMs: 5000 }, fn);
    expect(outcome.replayed).toBe(false);
    expect(outcome.value).toEqual({ ok: true });
    expect(outcome.book.version).toBe(2);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(getBook(db, 'book-1')).toEqual(outcome.book);
    expect(hasCommand(db, 'order-1')).toBe(true);
    const events = listBookEvents(db, 'book-1');
    expect(events.map((e) => e.type)).toEqual(['book.created', 'order.placed']);
    expect(events[1].payload).toEqual({ code: 'BBCA' });
    expect(events[1].recordedAt).toBe(4001);

    const retryFn = vi.fn(() => {
      throw new Error('must not run');
    });
    const replay = runBookCommand(db, 'book-1', { idempotencyKey: 'order-1', nowMs: 9000 }, retryFn);
    expect(retryFn).not.toHaveBeenCalled();
    expect(replay.replayed).toBe(true);
    expect(replay.value).toBeUndefined();
    expect(replay.book).toEqual(outcome.book);
    expect(listBookEvents(db, 'book-1')).toHaveLength(2);
    db.close();
  });

  it('runBookCommand rolls back book, events and command when fn throws', () => {
    const db = openJournalDb(':memory:');
    const initial = sampleBook();
    insertBook(db, initial);

    expect(() =>
      runBookCommand(db, 'book-1', { idempotencyKey: 'boom', nowMs: 7000 }, (book) => {
        // Write side effects happen outside the engine call; the command itself throws.
        const next = bump(book, 2, 7000, { cashMinor: 1 });
        throw new Error('engine exploded');
      }),
    ).toThrow('engine exploded');
    expect(getBook(db, 'book-1')).toEqual(initial);
    expect(hasCommand(db, 'boom')).toBe(false);
    expect(listBookEvents(db, 'book-1')).toHaveLength(1);

    expect(() => runBookCommand(db, 'missing', undefined, (b) => resultFor(b, [], undefined))).toThrow(
      BookNotFoundError,
    );
    db.close();
  });

  it('runBookCommand increments version across distinct commands and short-circuits no-op results', () => {
    const db = openJournalDb(':memory:');
    insertBook(db, sampleBook());

    const one = runBookCommand(db, 'book-1', { idempotencyKey: 'c1', nowMs: 2000 }, (book) =>
      resultFor(bump(book, book.version + 1, 2000), [event('cash.entry', 2000)], 1),
    );
    const two = runBookCommand(db, 'book-1', { idempotencyKey: 'c2', nowMs: 3000 }, (book) =>
      resultFor(bump(book, book.version + 1, 3000), [event('cash.entry', 3000)], 2),
    );
    expect(one.book.version).toBe(2);
    expect(two.book.version).toBe(3);
    expect(getBook(db, 'book-1')?.version).toBe(3);

    const noop = runBookCommand(db, 'book-1', { idempotencyKey: 'c3', nowMs: 4000 }, (book) =>
      resultFor(book, [], 'noop'),
    );
    expect(noop.replayed).toBe(false);
    expect(noop.value).toBe('noop');
    expect(hasCommand(db, 'c3')).toBe(true);
    expect(getBook(db, 'book-1')?.version).toBe(3);
    expect(listBookEvents(db, 'book-1')).toHaveLength(3);

    const replayNoop = runBookCommand(db, 'book-1', { idempotencyKey: 'c3' }, () => {
      throw new Error('must not run');
    });
    expect(replayNoop.replayed).toBe(true);
    expect(replayNoop.book.version).toBe(3);
    db.close();
  });

  it('listBookEvents returns the most recent limit in chronological order', () => {
    const db = openJournalDb(':memory:');
    insertBook(db, sampleBook());
    for (let i = 1; i <= 5; i++) {
      runBookCommand(db, 'book-1', { idempotencyKey: `k${i}`, nowMs: 1000 + i }, (book) =>
        resultFor(
          bump(book, book.version + 1, 1000 + i),
          [event('cash.entry', 1000 + i, { i })],
          undefined,
        ),
      );
    }
    const all = listBookEvents(db, 'book-1');
    expect(all.map((e) => e.payload.i ?? 'created')).toEqual(['created', 1, 2, 3, 4, 5]);
    expect(all.map((e) => e.seq)).toEqual([...all.map((e) => e.seq)].sort((a, b) => a - b));

    const last2 = listBookEvents(db, 'book-1', 2);
    expect(last2.map((e) => e.payload.i)).toEqual([4, 5]);
    expect(last2[1].seq).toBe(all[all.length - 1].seq);
    expect(listBookEvents(db, 'book-1', 0)).toEqual([]);
    expect(listBookEvents(db, 'no-book')).toEqual([]);
    db.close();
  });

  it('archiveBookRow marks the book archived and records an event', () => {
    const db = openJournalDb(':memory:');
    insertBook(db, sampleBook());
    const archived = archiveBookRow(db, 'book-1', 9000);
    expect(archived.status).toBe('archived');
    expect(archived.archivedAt).toBe(9000);
    expect(archived.version).toBe(2);
    expect(getBook(db, 'book-1')).toEqual(archived);
    expect(getActiveBook(db, 'IDR')).toBeNull();
    expect(listBookEvents(db, 'book-1').map((e) => e.type)).toEqual(['book.created', 'book.archived']);
    db.close();
  });
});
