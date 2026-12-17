// Persistence for v2 trading books: row storage in the journal DB plus append-only event log
// and idempotent command execution. All mutations run inside immediate transactions.
import type { Db } from '../db/open';
import type {
  BookStatus,
  Currency,
  EngineResult,
  TradingBook,
  TradingEvent,
  TradingMode,
} from '../../shared/trading/types';

type BookRow = {
  id: string;
  name: string;
  kind: TradingMode;
  currency: Currency;
  status: BookStatus;
  version: number;
  state_json: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
};

type EventRow = {
  seq: number;
  book_id: string;
  type: string;
  occurred_at: number;
  recorded_at: number;
  idempotency_key: string | null;
  actor: string | null;
  payload_json: string;
};

export class BookNotFoundError extends Error {
  readonly bookId: string;
  constructor(bookId: string, message = `Trading book not found: ${bookId}`) {
    super(message);
    this.name = 'BookNotFoundError';
    this.bookId = bookId;
  }
}

export class VersionConflictError extends Error {
  readonly bookId: string;
  readonly expectedVersion: number;
  readonly actualVersion: number;
  constructor(bookId: string, expectedVersion: number, actualVersion: number) {
    super(
      `Version conflict for trading book ${bookId}: expected ${expectedVersion}, found ${actualVersion}`,
    );
    this.name = 'VersionConflictError';
    this.bookId = bookId;
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

function parseBookRow(row: BookRow): TradingBook {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.state_json);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Malformed state_json for trading book ${row.id}: ${reason}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Malformed state_json for trading book ${row.id}: expected a JSON object`);
  }
  return parsed as TradingBook;
}

function serializeBook(book: TradingBook): string {
  try {
    const json = JSON.stringify(book);
    if (json === undefined) throw new Error('state serialized to undefined');
    return json;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Trading book ${book.id} is not JSON-serializable: ${reason}`);
  }
}

function serializePayload(event: TradingEvent): string {
  try {
    const json = JSON.stringify(event.payload);
    if (json === undefined) throw new Error('payload serialized to undefined');
    return json;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Payload for trading event ${event.type} is not JSON-serializable: ${reason}`);
  }
}

function resolveUpdatedAt(book: TradingBook, fallback: number): number {
  return typeof book.updatedAt === 'number' && Number.isFinite(book.updatedAt) && book.updatedAt > 0
    ? book.updatedAt
    : fallback;
}

function selectBookRow(jdb: Db, id: string): BookRow | undefined {
  return jdb.prepare('SELECT * FROM trading_books WHERE id = ?').get(id) as BookRow | undefined;
}

function commandExists(jdb: Db, key: string): boolean {
  return jdb.prepare('SELECT 1 FROM trading_commands WHERE key = ?').get(key) !== undefined;
}

/** The book that owns an idempotency key, or undefined when the key has not been used yet. */
function commandBookId(jdb: Db, key: string): string | undefined {
  const row = jdb.prepare('SELECT book_id FROM trading_commands WHERE key = ?').get(key) as { book_id: string } | undefined;
  return row?.book_id;
}

/** Idempotency keys are global; reusing one on another book is a caller bug, not a replay. */
function assertCommandOwner(jdb: Db, key: string, bookId: string): boolean {
  const owner = commandBookId(jdb, key);
  if (owner === undefined) return false;
  if (owner !== bookId) throw new Error(`Idempotency key ${key} belongs to another trading book`);
  return true;
}

function insertBookRow(jdb: Db, book: TradingBook): void {
  jdb.prepare(
    `INSERT INTO trading_books
       (id, name, kind, currency, status, version, state_json, created_at, updated_at, archived_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    book.id,
    book.name,
    book.kind,
    book.currency,
    book.status,
    book.version,
    serializeBook(book),
    book.createdAt,
    book.updatedAt,
    book.archivedAt ?? null,
  );
}

function updateBookRow(jdb: Db, book: TradingBook, updatedAt: number): void {
  jdb.prepare(
    `UPDATE trading_books
        SET name = ?, kind = ?, currency = ?, status = ?, version = ?, state_json = ?,
            updated_at = ?, archived_at = ?
      WHERE id = ?`,
  ).run(
    book.name,
    book.kind,
    book.currency,
    book.status,
    book.version,
    serializeBook(book),
    updatedAt,
    book.archivedAt ?? null,
    book.id,
  );
}

function insertEventRow(
  jdb: Db,
  bookId: string,
  event: TradingEvent,
  actor: string | null,
): void {
  jdb.prepare(
    `INSERT INTO trading_events
       (book_id, type, occurred_at, recorded_at, idempotency_key, actor, payload_json)
     VALUES (?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    bookId,
    event.type,
    event.occurredAt,
    event.recordedAtMs,
    actor,
    serializePayload(event),
  );
}

function insertCommandRow(
  jdb: Db,
  key: string,
  bookId: string,
  appliedAt: number,
  resultVersion: number,
): void {
  jdb.prepare(
    `INSERT INTO trading_commands (key, book_id, applied_at, result_version)
     VALUES (?, ?, ?, ?)`,
  ).run(key, bookId, appliedAt, resultVersion);
}

/** Lists books, active first, then most recently updated. */
export function listBooks(
  jdb: Db,
  filter?: { kind?: TradingMode; currency?: Currency; status?: BookStatus },
): TradingBook[] {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filter?.kind !== undefined) {
    clauses.push('kind = ?');
    params.push(filter.kind);
  }
  if (filter?.currency !== undefined) {
    clauses.push('currency = ?');
    params.push(filter.currency);
  }
  if (filter?.status !== undefined) {
    clauses.push('status = ?');
    params.push(filter.status);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = jdb
    .prepare(
      `SELECT * FROM trading_books
       ${where}
       ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, updated_at DESC`,
    )
    .all(...params) as BookRow[];
  return rows.map(parseBookRow);
}

export function getBook(jdb: Db, id: string): TradingBook | null {
  const row = selectBookRow(jdb, id);
  return row ? parseBookRow(row) : null;
}

export function getActiveBook(
  jdb: Db,
  currency: Currency,
  kind: TradingMode = 'paper',
): TradingBook | null {
  const row = jdb
    .prepare(
      `SELECT * FROM trading_books
        WHERE status = 'active' AND kind = ? AND currency = ?
        ORDER BY updated_at DESC, created_at DESC
        LIMIT 1`,
    )
    .get(kind, currency) as BookRow | undefined;
  return row ? parseBookRow(row) : null;
}

export function insertBook(jdb: Db, book: TradingBook, actor = 'system'): void {
  jdb
    .transaction(() => {
      if (selectBookRow(jdb, book.id)) {
        throw new Error(`Trading book already exists: ${book.id}`);
      }
      insertBookRow(jdb, book);
      insertEventRow(
        jdb,
        book.id,
        {
          type: 'book.created',
          occurredAt: book.createdAt,
          recordedAtMs: Date.now(),
          payload: { name: book.name, kind: book.kind, currency: book.currency },
        },
        actor,
      );
    })
    .immediate();
}

export function saveBook(
  jdb: Db,
  book: TradingBook,
  opts?: {
    events?: readonly TradingEvent[];
    expectedVersion?: number;
    idempotencyKey?: string;
    actor?: string;
    nowMs?: number;
  },
): void {
  jdb
    .transaction(() => {
      const existing = selectBookRow(jdb, book.id);
      if (!existing) {
        if (opts?.expectedVersion !== undefined) {
          throw new VersionConflictError(book.id, opts.expectedVersion, 0);
        }
        throw new BookNotFoundError(book.id);
      }
      if (opts?.idempotencyKey !== undefined && assertCommandOwner(jdb, opts.idempotencyKey, book.id)) {
        return;
      }
      if (opts?.expectedVersion !== undefined && existing.version !== opts.expectedVersion) {
        throw new VersionConflictError(book.id, opts.expectedVersion, existing.version);
      }
      const now = opts?.nowMs ?? Date.now();
      updateBookRow(jdb, book, resolveUpdatedAt(book, now));
      for (const event of opts?.events ?? []) {
        insertEventRow(jdb, book.id, event, opts?.actor ?? null);
      }
      if (opts?.idempotencyKey !== undefined) {
        insertCommandRow(jdb, opts.idempotencyKey, book.id, now, book.version);
      }
    })
    .immediate();
}

export type BookCommandOutcome<T> = {
  book: TradingBook;
  value: T | undefined;
  replayed: boolean;
};

export function runBookCommand<T>(
  jdb: Db,
  bookId: string,
  opts: { idempotencyKey?: string; actor?: string; nowMs?: number } | undefined,
  fn: (book: TradingBook) => EngineResult<T>,
): BookCommandOutcome<T> {
  return jdb
    .transaction((): BookCommandOutcome<T> => {
      const existing = selectBookRow(jdb, bookId);
      if (!existing) throw new BookNotFoundError(bookId);
      const book = parseBookRow(existing);

      if (opts?.idempotencyKey !== undefined && assertCommandOwner(jdb, opts.idempotencyKey, bookId)) {
        return { book, value: undefined, replayed: true };
      }

      const result = fn(book);
      const now = opts?.nowMs ?? Date.now();
      const idempotencyKey = opts?.idempotencyKey;

      if (result.book.version === book.version && result.events.length === 0) {
        if (idempotencyKey !== undefined) {
          insertCommandRow(jdb, idempotencyKey, bookId, now, result.book.version);
        }
        return { book: result.book, value: result.value, replayed: false };
      }

      if (result.book.id !== bookId) {
        throw new Error(
          `Book command changed book id from ${bookId} to ${result.book.id}`,
        );
      }
      updateBookRow(jdb, result.book, resolveUpdatedAt(result.book, now));
      for (const event of result.events) {
        insertEventRow(jdb, bookId, event, opts?.actor ?? null);
      }
      if (idempotencyKey !== undefined) {
        insertCommandRow(jdb, idempotencyKey, bookId, now, result.book.version);
      }
      return { book: result.book, value: result.value, replayed: false };
    })
    .immediate();
}

export type StoredTradingEvent = {
  seq: number;
  bookId: string;
  type: string;
  occurredAt: number;
  recordedAt: number;
  idempotencyKey: string | null;
  actor: string | null;
  payload: Record<string, unknown>;
};

/** Returns the most recent `limit` events for a book, in chronological (seq ascending) order. */
export function listBookEvents(jdb: Db, bookId: string, limit = 500): StoredTradingEvent[] {
  const capped = Math.max(0, Math.floor(limit));
  if (capped === 0) return [];
  const rows = jdb
    .prepare(
      `SELECT seq, book_id, type, occurred_at, recorded_at, idempotency_key, actor, payload_json
         FROM (
           SELECT seq, book_id, type, occurred_at, recorded_at, idempotency_key, actor, payload_json
             FROM trading_events
            WHERE book_id = ?
            ORDER BY seq DESC
            LIMIT ?
         )
        ORDER BY seq ASC`,
    )
    .all(bookId, capped) as EventRow[];
  return rows.map((row) => {
    let payload: unknown;
    try {
      payload = JSON.parse(row.payload_json);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      throw new Error(`Malformed payload_json for trading event ${row.seq}: ${reason}`);
    }
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error(`Malformed payload_json for trading event ${row.seq}: expected a JSON object`);
    }
    return {
      seq: row.seq,
      bookId: row.book_id,
      type: row.type,
      occurredAt: row.occurred_at,
      recordedAt: row.recorded_at,
      idempotencyKey: row.idempotency_key,
      actor: row.actor,
      payload: payload as Record<string, unknown>,
    };
  });
}

export function hasCommand(jdb: Db, idempotencyKey: string): boolean {
  return commandExists(jdb, idempotencyKey);
}

/** Marks a book archived (bumping its version) and appends a `book.archived` event. */
export function archiveBookRow(jdb: Db, bookId: string, archivedAt: number): TradingBook {
  return jdb
    .transaction((): TradingBook => {
      const row = selectBookRow(jdb, bookId);
      if (!row) throw new BookNotFoundError(bookId);
      const current = parseBookRow(row);
      const archived: TradingBook = {
        ...current,
        status: 'archived',
        archivedAt,
        updatedAt: archivedAt,
        version: current.version + 1,
      };
      updateBookRow(jdb, archived, archivedAt);
      insertEventRow(
        jdb,
        bookId,
        {
          type: 'book.archived',
          occurredAt: archivedAt,
          recordedAtMs: archivedAt,
          payload: { name: archived.name, archivedAt },
        },
        'system',
      );
      return archived;
    })
    .immediate();
}
