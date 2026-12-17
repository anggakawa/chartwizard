// Persistence for Journal v2 playbooks (versioned checklists) and per-trade checklist snapshots.
// Stored in journal.sqlite beside books/meta so playbooks never touch engine fills, trades or cash.
import { randomUUID } from 'node:crypto';
import type { Db } from './open';
import type {
  Playbook,
  PlaybookChecklistItem,
  PlaybookInput,
  TradeChecklist,
  TradeChecklistInput,
  TradeChecklistItem,
} from '../../shared/trading/journal-v2-types';
import {
  checklistItemsFromLabels,
  normalizePlaybookInput,
  normalizeTradeChecklistInput,
} from '../../shared/trading/journal-playbooks';

type PlaybookRow = {
  id: string;
  name: string;
  description: string;
  checklist_json: string;
  version: number;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
};

type TradeChecklistRow = {
  trade_id: string;
  book_id: string;
  playbook_id: string | null;
  playbook_version: number | null;
  items_json: string;
  updated_at: number;
};

/** Safe parse for stored playbook checklists: malformed JSON or non-arrays fall back to `[]`. */
function parsePlaybookChecklist(json: string | null): PlaybookChecklistItem[] {
  if (json === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: PlaybookChecklistItem[] = [];
  for (const raw of parsed) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as Record<string, unknown>;
    if (typeof item.id !== 'string' || typeof item.label !== 'string') continue;
    out.push({ id: item.id, label: item.label });
  }
  return out;
}

/** Safe parse for stored trade checklist items: malformed JSON or non-arrays fall back to `[]`. */
function parseTradeChecklistItems(json: string | null): TradeChecklistItem[] {
  if (json === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: TradeChecklistItem[] = [];
  for (const raw of parsed) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as Record<string, unknown>;
    if (
      typeof item.id !== 'string' ||
      typeof item.label !== 'string' ||
      typeof item.checked !== 'boolean'
    ) {
      continue;
    }
    out.push({ id: item.id, label: item.label, checked: item.checked });
  }
  return out;
}

function parsePlaybookRow(row: PlaybookRow): Playbook {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    checklist: parsePlaybookChecklist(row.checklist_json),
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archivedAt: row.archived_at ?? null,
  };
}

function parseTradeChecklistRow(row: TradeChecklistRow): TradeChecklist {
  return {
    tradeId: row.trade_id,
    bookId: row.book_id,
    playbookId: row.playbook_id ?? null,
    playbookVersion: row.playbook_version ?? null,
    items: parseTradeChecklistItems(row.items_json),
    updatedAt: row.updated_at,
  };
}

/** Lists playbooks: active only by default; with `includeArchived`, active rows precede archived rows. */
export function listPlaybooks(jdb: Db, includeArchived = false): Playbook[] {
  const sql = includeArchived
    ? `SELECT * FROM journal_playbooks
        ORDER BY (archived_at IS NOT NULL) ASC, updated_at DESC, name ASC`
    : `SELECT * FROM journal_playbooks
        WHERE archived_at IS NULL
        ORDER BY updated_at DESC, name ASC`;
  const rows = jdb.prepare(sql).all() as PlaybookRow[];
  return rows.map(parsePlaybookRow);
}

/** Stored playbook by id (active or archived), or null when missing. */
export function getPlaybook(jdb: Db, id: string): Playbook | null {
  const row = jdb.prepare('SELECT * FROM journal_playbooks WHERE id = ?').get(id) as
    | PlaybookRow
    | undefined;
  return row ? parsePlaybookRow(row) : null;
}

/**
 * Creates a new playbook (generating an id) when `input.id` is absent, or publishes a new version
 * for the existing active playbook named by `input.id` (throwing `Playbook not found` when the id
 * is unknown). Every successful edit bumps `version`; `createdAt` is preserved.
 * Archived playbooks cannot be edited.
 */
export function savePlaybook(
  jdb: Db,
  rawOrInput: PlaybookInput | unknown,
  nowMs = Date.now(),
): Playbook {
  const input = normalizePlaybookInput(rawOrInput);
  const checklist = checklistItemsFromLabels(input.checklist);
  const checklistJson = JSON.stringify(checklist);

  const run = jdb.transaction((): Playbook => {
    if (input.id === undefined) {
      const id = `pb-${nowMs.toString(36)}-${randomUUID().slice(0, 8)}`;
      jdb
        .prepare(
          `INSERT INTO journal_playbooks (
             id, name, description, checklist_json, version, created_at, updated_at, archived_at
           ) VALUES (?, ?, ?, ?, 1, ?, ?, NULL)`,
        )
        .run(id, input.name, input.description ?? '', checklistJson, nowMs, nowMs);
      return {
        id,
        name: input.name,
        description: input.description ?? '',
        checklist,
        version: 1,
        createdAt: nowMs,
        updatedAt: nowMs,
        archivedAt: null,
      };
    }

    const existingRow = jdb.prepare('SELECT * FROM journal_playbooks WHERE id = ?').get(input.id) as
      | PlaybookRow
      | undefined;
    if (existingRow === undefined) {
      throw new Error('Playbook not found');
    }
    if (existingRow.archived_at !== null) {
      throw new Error('Archived playbooks cannot be edited');
    }

    const version = existingRow.version + 1;
    jdb
      .prepare(
        `UPDATE journal_playbooks
            SET name = ?, description = ?, checklist_json = ?, version = ?, updated_at = ?, archived_at = NULL
          WHERE id = ?`,
      )
      .run(input.name, input.description ?? '', checklistJson, version, nowMs, input.id);
    return {
      id: input.id,
      name: input.name,
      description: input.description ?? '',
      checklist,
      version,
      createdAt: existingRow.created_at,
      updatedAt: nowMs,
      archivedAt: null,
    };
  });
  return run.immediate();
}

/** Archives a playbook. Idempotent: archiving an already archived playbook returns it unchanged. */
export function archivePlaybook(jdb: Db, id: string, nowMs = Date.now()): Playbook {
  const run = jdb.transaction((): Playbook => {
    const row = jdb.prepare('SELECT * FROM journal_playbooks WHERE id = ?').get(id) as
      | PlaybookRow
      | undefined;
    if (row === undefined) {
      throw new Error('Playbook not found');
    }
    if (row.archived_at !== null) {
      return parsePlaybookRow(row);
    }
    jdb
      .prepare('UPDATE journal_playbooks SET archived_at = ?, updated_at = ? WHERE id = ?')
      .run(nowMs, nowMs, id);
    return parsePlaybookRow({ ...row, archived_at: nowMs, updated_at: nowMs });
  });
  return run.immediate();
}

/** Stored checklist for one trade in a book, or null when missing or owned by another book. */
export function getTradeChecklist(jdb: Db, bookId: string, tradeId: string): TradeChecklist | null {
  const row = jdb
    .prepare('SELECT * FROM journal_trade_checklists WHERE trade_id = ? AND book_id = ?')
    .get(tradeId, bookId) as TradeChecklistRow | undefined;
  return row ? parseTradeChecklistRow(row) : null;
}

/** All stored checklists for a book, keyed by tradeId. */
export function listTradeChecklists(jdb: Db, bookId: string): Record<string, TradeChecklist> {
  const rows = jdb
    .prepare(
      'SELECT * FROM journal_trade_checklists WHERE book_id = ? ORDER BY updated_at DESC, trade_id ASC',
    )
    .all(bookId) as TradeChecklistRow[];
  const out: Record<string, TradeChecklist> = {};
  for (const row of rows) out[row.trade_id] = parseTradeChecklistRow(row);
  return out;
}

/**
 * Upserts a trade's checklist snapshot. When `playbookId` is set, that playbook must exist and its
 * current version is snapshotted into `playbookVersion` (archived playbooks may still be applied).
 * A trade checklist owned by another book cannot be overwritten.
 */
export function saveTradeChecklist(
  jdb: Db,
  rawInput: TradeChecklistInput | unknown,
  nowMs = Date.now(),
): TradeChecklist {
  const input = normalizeTradeChecklistInput(rawInput);

  const run = jdb.transaction((): TradeChecklist => {
    const existingRow = jdb
      .prepare('SELECT * FROM journal_trade_checklists WHERE trade_id = ?')
      .get(input.tradeId) as TradeChecklistRow | undefined;
    if (existingRow !== undefined && existingRow.book_id !== input.bookId) {
      throw new Error('Trade checklist belongs to another book');
    }

    let playbookVersion: number | null = null;
    if (input.playbookId !== null) {
      const playbook = getPlaybook(jdb, input.playbookId);
      if (playbook === null) {
        throw new Error('Playbook not found');
      }
      playbookVersion = playbook.version;
    }

    jdb
      .prepare(
        `INSERT INTO journal_trade_checklists (
           trade_id, book_id, playbook_id, playbook_version, items_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(trade_id) DO UPDATE SET
           book_id = excluded.book_id,
           playbook_id = excluded.playbook_id,
           playbook_version = excluded.playbook_version,
           items_json = excluded.items_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        input.tradeId,
        input.bookId,
        input.playbookId,
        playbookVersion,
        JSON.stringify(input.items),
        nowMs,
      );

    return {
      tradeId: input.tradeId,
      bookId: input.bookId,
      playbookId: input.playbookId,
      playbookVersion,
      items: input.items.map((item) => ({ ...item })),
      updatedAt: nowMs,
    };
  });
  return run.immediate();
}
