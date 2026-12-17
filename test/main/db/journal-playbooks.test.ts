import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  JOURNAL_MIGRATIONS,
  journalSchemaVersion,
  openJournalDb,
} from '../../../src/main/db/journal';
import {
  archivePlaybook,
  getPlaybook,
  getTradeChecklist,
  listPlaybooks,
  listTradeChecklists,
  savePlaybook,
  saveTradeChecklist,
} from '../../../src/main/db/journal-playbooks';

const dirs: string[] = [];
function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'idxc-journal-playbooks-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('journal playbook migration', () => {
  it('adds playbook and trade checklist tables with the expected columns and indexes', () => {
    const db = openJournalDb(':memory:');
    expect(JOURNAL_MIGRATIONS.length).toBe(3);
    expect(journalSchemaVersion(db)).toBe(3);

    const names = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'index') ORDER BY name")
        .all() as { name: string }[]
    ).map((r) => r.name);
    expect(names).toContain('journal_playbooks');
    expect(names).toContain('journal_trade_checklists');
    expect(names).toContain('journal_playbooks_active_idx');
    expect(names).toContain('journal_trade_checklists_book_idx');

    const cols = (t: string) =>
      (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('journal_playbooks')).toEqual([
      'id',
      'name',
      'description',
      'checklist_json',
      'version',
      'created_at',
      'updated_at',
      'archived_at',
    ]);
    expect(cols('journal_trade_checklists')).toEqual([
      'trade_id',
      'book_id',
      'playbook_id',
      'playbook_version',
      'items_json',
      'updated_at',
    ]);
    db.close();
  });
});

describe('playbook repository', () => {
  it('creates a playbook with generated id, version 1 and normalized checklist items', () => {
    const db = openJournalDb(':memory:');
    const saved = savePlaybook(
      db,
      { name: '  Breakout  ', description: '  Volume expansion  ', checklist: ['  Entry  ', 'entry', 'Stop'] },
      1_000,
    );
    expect(saved.id).toMatch(/^pb-[0-9a-z]+-[0-9a-f]{8}$/);
    expect(saved).toEqual({
      id: saved.id,
      name: 'Breakout',
      description: '  Volume expansion  ',
      checklist: [
        { id: 'item-1', label: 'Entry' },
        { id: 'item-2', label: 'Stop' },
      ],
      version: 1,
      createdAt: 1_000,
      updatedAt: 1_000,
      archivedAt: null,
    });
    expect(getPlaybook(db, saved.id)).toEqual(saved);
    expect(listPlaybooks(db)).toEqual([saved]);
    db.close();
  });

  it('defaults description to empty and allows an empty checklist on create', () => {
    const db = openJournalDb(':memory:');
    const saved = savePlaybook(db, { name: 'Pullback', checklist: [] }, 500);
    expect(saved.description).toBe('');
    expect(saved.checklist).toEqual([]);
    expect(saved.version).toBe(1);
    expect(getPlaybook(db, saved.id)).toEqual(saved);
    db.close();
  });

  it('generates distinct ids for two quick creates at the same timestamp', () => {
    const db = openJournalDb(':memory:');
    const a = savePlaybook(db, { name: 'A', checklist: [] }, 1_000);
    const b = savePlaybook(db, { name: 'B', checklist: [] }, 1_000);
    expect(a.id).not.toBe(b.id);
    expect(listPlaybooks(db)).toHaveLength(2);
    db.close();
  });

  it('returns null for a missing playbook', () => {
    const db = openJournalDb(':memory:');
    expect(getPlaybook(db, 'missing')).toBeNull();
    db.close();
  });

  it('bumps version on every save (even unchanged fields) and preserves createdAt', () => {
    const db = openJournalDb(':memory:');
    const first = savePlaybook(db, { name: 'Plan', checklist: ['A', 'B'] }, 1_000);

    const second = savePlaybook(
      db,
      { id: first.id, name: 'Plan v2', description: 'Updated', checklist: ['A', 'C'] },
      2_000,
    );
    expect(second.version).toBe(2);
    expect(second.createdAt).toBe(1_000);
    expect(second.updatedAt).toBe(2_000);
    expect(second.name).toBe('Plan v2');
    expect(second.description).toBe('Updated');
    expect(second.checklist).toEqual([
      { id: 'item-1', label: 'A' },
      { id: 'item-2', label: 'C' },
    ]);
    expect(second.archivedAt).toBeNull();

    const third = savePlaybook(
      db,
      { id: first.id, name: 'Plan v2', description: 'Updated', checklist: ['A', 'C'] },
      3_000,
    );
    expect(third.version).toBe(3);
    expect(third.createdAt).toBe(1_000);
    expect(third.updatedAt).toBe(3_000);
    expect(first.version).toBe(1);
    expect(getPlaybook(db, first.id)).toEqual(third);

    const row = db
      .prepare('SELECT version, created_at, updated_at FROM journal_playbooks WHERE id = ?')
      .get(first.id) as { version: number; created_at: number; updated_at: number };
    expect(row).toEqual({ version: 3, created_at: 1_000, updated_at: 3_000 });
    db.close();
  });

  it('throws when saving with an explicit id that does not exist', () => {
    const db = openJournalDb(':memory:');
    expect(() => savePlaybook(db, { id: 'missing', name: 'Plan', checklist: [] }, 1_000)).toThrow(
      'Playbook not found',
    );
    expect(listPlaybooks(db, true)).toEqual([]);
    db.close();
  });

  it('validates input before writing anything', () => {
    const db = openJournalDb(':memory:');
    expect(() => savePlaybook(db, { name: '   ', checklist: [] }, 1_000)).toThrow(/name/);
    expect(() => savePlaybook(db, { name: 'Plan', checklist: ['x', 2] }, 1_000)).toThrow(/strings/);
    expect(() => savePlaybook(db, { id: 'pb-1', name: '', checklist: [] }, 1_000)).toThrow(/name/);
    expect(listPlaybooks(db, true)).toEqual([]);
    db.close();
  });
});

describe('playbook list ordering and archiving', () => {
  it('lists active playbooks by updated_at DESC then name ASC, excluding archived by default', () => {
    const db = openJournalDb(':memory:');
    const pbB = savePlaybook(db, { name: 'Beta', checklist: [] }, 1_000);
    const pbA = savePlaybook(db, { name: 'Alpha', checklist: [] }, 1_000);
    const pbNew = savePlaybook(db, { name: 'Zeta', checklist: [] }, 2_000);
    const pbArch = savePlaybook(db, { name: 'Archived', checklist: [] }, 3_000);
    archivePlaybook(db, pbArch.id, 4_000);

    expect(listPlaybooks(db).map((p) => p.id)).toEqual([pbNew.id, pbA.id, pbB.id]);
    expect(listPlaybooks(db, true).map((p) => p.id)).toEqual([
      pbNew.id,
      pbA.id,
      pbB.id,
      pbArch.id,
    ]);

    // Updating a playbook moves it to the front among active playbooks.
    savePlaybook(db, { id: pbB.id, name: 'Beta', checklist: [] }, 5_000);
    expect(listPlaybooks(db).map((p) => p.id)).toEqual([pbB.id, pbNew.id, pbA.id]);
    db.close();
  });

  it('puts archived playbooks after active ones (even when archived rows are newer) and orders them by updated_at DESC', () => {
    const db = openJournalDb(':memory:');
    const active = savePlaybook(db, { name: 'Active', checklist: [] }, 1_000);
    const oldArchived = savePlaybook(db, { name: 'Old archived', checklist: [] }, 1_000);
    const newArchived = savePlaybook(db, { name: 'New archived', checklist: [] }, 1_000);
    archivePlaybook(db, oldArchived.id, 2_000);
    archivePlaybook(db, newArchived.id, 3_000);
    const freshest = savePlaybook(db, { name: 'Freshest active', checklist: [] }, 4_000);

    expect(listPlaybooks(db, true).map((p) => p.id)).toEqual([
      freshest.id,
      active.id,
      newArchived.id,
      oldArchived.id,
    ]);
    db.close();
  });

  it('archives by setting archivedAt/updatedAt, keeps version, and is idempotent', () => {
    const db = openJournalDb(':memory:');
    const created = savePlaybook(db, { name: 'Plan', checklist: ['A'] }, 1_000);
    savePlaybook(db, { id: created.id, name: 'Plan', checklist: ['A'] }, 1_500);

    const archived = archivePlaybook(db, created.id, 2_000);
    expect(archived).toEqual({
      id: created.id,
      name: 'Plan',
      description: '',
      checklist: [{ id: 'item-1', label: 'A' }],
      version: 2,
      createdAt: 1_000,
      updatedAt: 2_000,
      archivedAt: 2_000,
    });
    expect(getPlaybook(db, created.id)).toEqual(archived);
    expect(listPlaybooks(db)).toEqual([]);
    expect(listPlaybooks(db, true)).toEqual([archived]);

    // Second archive is a no-op, even with a later timestamp.
    const again = archivePlaybook(db, created.id, 9_000);
    expect(again).toEqual(archived);
    expect(getPlaybook(db, created.id)).toEqual(archived);
    db.close();
  });

  it('throws when archiving a missing playbook', () => {
    const db = openJournalDb(':memory:');
    expect(() => archivePlaybook(db, 'missing', 1_000)).toThrow('Playbook not found');
    db.close();
  });

  it('rejects editing an archived playbook and leaves the row unchanged', () => {
    const db = openJournalDb(':memory:');
    const created = savePlaybook(db, { name: 'Plan', checklist: ['A'] }, 1_000);
    const archived = archivePlaybook(db, created.id, 2_000);

    expect(() =>
      savePlaybook(db, { id: created.id, name: 'Edited', checklist: ['B'] }, 3_000),
    ).toThrow('Archived playbooks cannot be edited');
    expect(getPlaybook(db, created.id)).toEqual(archived);
    expect(listPlaybooks(db, true)).toEqual([archived]);
    db.close();
  });
});

describe('playbook persistence', () => {
  it('persists playbooks and trade checklists across reopen', () => {
    const file = join(tmp(), 'journal.sqlite');
    const a = openJournalDb(file);
    const pb = savePlaybook(a, { name: 'Plan', description: 'Desc', checklist: ['A', 'B'] }, 1_000);
    const checklist = saveTradeChecklist(
      a,
      {
        bookId: 'book-1',
        tradeId: 'trade-1',
        playbookId: pb.id,
        items: [
          { id: 'item-1', label: 'A', checked: true },
          { id: 'item-2', label: 'B', checked: false },
        ],
      },
      2_000,
    );
    a.close();

    const b = openJournalDb(file);
    expect(journalSchemaVersion(b)).toBe(3);
    expect(getPlaybook(b, pb.id)).toEqual(pb);
    expect(listPlaybooks(b)).toEqual([pb]);
    expect(getTradeChecklist(b, 'book-1', 'trade-1')).toEqual(checklist);
    expect(listTradeChecklists(b, 'book-1')).toEqual({ 'trade-1': checklist });
    b.close();
  });
});

describe('trade checklist repository', () => {
  const items = [
    { id: 'item-1', label: 'Risk defined', checked: true },
    { id: 'item-2', label: 'Plan written', checked: false },
  ];

  it('returns null / empty when no checklist exists', () => {
    const db = openJournalDb(':memory:');
    expect(getTradeChecklist(db, 'book-1', 'trade-1')).toBeNull();
    expect(listTradeChecklists(db, 'book-1')).toEqual({});
    db.close();
  });

  it('saves a checklist with a null playbook without requiring one', () => {
    const db = openJournalDb(':memory:');
    const saved = saveTradeChecklist(
      db,
      { bookId: ' book-1 ', tradeId: ' trade-1 ', playbookId: null, items },
      1_000,
    );
    expect(saved).toEqual({
      tradeId: 'trade-1',
      bookId: 'book-1',
      playbookId: null,
      playbookVersion: null,
      items,
      updatedAt: 1_000,
    });
    expect(getTradeChecklist(db, 'book-1', 'trade-1')).toEqual(saved);
    expect(getTradeChecklist(db, 'book-2', 'trade-1')).toBeNull();
    expect(listTradeChecklists(db, 'book-1')).toEqual({ 'trade-1': saved });
    expect(listTradeChecklists(db, 'book-2')).toEqual({});
    db.close();
  });

  it('snapshots the playbook version at save time and keeps older snapshots after playbook edits', () => {
    const db = openJournalDb(':memory:');
    const pb = savePlaybook(db, { name: 'Plan', checklist: ['A'] }, 1_000);
    const v1 = saveTradeChecklist(
      db,
      { bookId: 'book-1', tradeId: 'trade-1', playbookId: pb.id, items },
      1_500,
    );
    expect(v1.playbookId).toBe(pb.id);
    expect(v1.playbookVersion).toBe(1);

    savePlaybook(db, { id: pb.id, name: 'Plan', checklist: ['A', 'B'] }, 2_000);
    // Existing snapshot still reports version 1, while the playbook is now version 2.
    expect(getTradeChecklist(db, 'book-1', 'trade-1')?.playbookVersion).toBe(1);
    expect(getPlaybook(db, pb.id)?.version).toBe(2);

    const v2 = saveTradeChecklist(
      db,
      { bookId: 'book-1', tradeId: 'trade-2', playbookId: pb.id, items },
      2_500,
    );
    expect(v2.playbookVersion).toBe(2);

    const reSnapshot = saveTradeChecklist(
      db,
      { bookId: 'book-1', tradeId: 'trade-1', playbookId: pb.id, items: [] },
      3_000,
    );
    expect(reSnapshot.playbookVersion).toBe(2);
    expect(reSnapshot.items).toEqual([]);
    expect(reSnapshot.updatedAt).toBe(3_000);
    db.close();
  });

  it('allows applying an archived playbook and records its archived version', () => {
    const db = openJournalDb(':memory:');
    const created = savePlaybook(db, { name: 'Plan', checklist: ['A'] }, 1_000);
    savePlaybook(db, { id: created.id, name: 'Plan', checklist: ['A'] }, 1_500);
    const archived = archivePlaybook(db, created.id, 2_000);
    expect(archived.version).toBe(2);

    const saved = saveTradeChecklist(
      db,
      { bookId: 'book-1', tradeId: 'trade-1', playbookId: created.id, items },
      2_500,
    );
    expect(saved.playbookVersion).toBe(2);
    expect(saved.playbookId).toBe(created.id);
    db.close();
  });

  it('throws when applying a missing playbook and writes no row', () => {
    const db = openJournalDb(':memory:');
    expect(() =>
      saveTradeChecklist(
        db,
        { bookId: 'book-1', tradeId: 'trade-1', playbookId: 'missing', items },
        1_000,
      ),
    ).toThrow('Playbook not found');
    expect(getTradeChecklist(db, 'book-1', 'trade-1')).toBeNull();
    db.close();
  });

  it('rejects overwriting a trade checklist owned by another book', () => {
    const db = openJournalDb(':memory:');
    const original = saveTradeChecklist(
      db,
      { bookId: 'book-1', tradeId: 'trade-1', playbookId: null, items },
      1_000,
    );

    expect(() =>
      saveTradeChecklist(
        db,
        { bookId: 'book-2', tradeId: 'trade-1', playbookId: null, items: [] },
        2_000,
      ),
    ).toThrow('Trade checklist belongs to another book');

    expect(getTradeChecklist(db, 'book-1', 'trade-1')).toEqual(original);
    expect(getTradeChecklist(db, 'book-2', 'trade-1')).toBeNull();
    expect(listTradeChecklists(db, 'book-2')).toEqual({});
    db.close();
  });

  it('validates input through the repository and leaves existing rows untouched on failure', () => {
    const db = openJournalDb(':memory:');
    const original = saveTradeChecklist(
      db,
      { bookId: 'book-1', tradeId: 'trade-1', playbookId: null, items },
      1_000,
    );
    expect(() =>
      saveTradeChecklist(db, { bookId: 'book-1', tradeId: 'trade-1', playbookId: null }, 2_000),
    ).toThrow(/items/);
    expect(() =>
      saveTradeChecklist(
        db,
        {
          bookId: 'book-1',
          tradeId: 'trade-1',
          playbookId: null,
          items: [
            { id: 'dup', label: 'A', checked: true },
            { id: 'dup', label: 'B', checked: false },
          ],
        },
        2_000,
      ),
    ).toThrow(/duplicate item id/);
    expect(getTradeChecklist(db, 'book-1', 'trade-1')).toEqual(original);
    db.close();
  });

  it('lists checklists for a book keyed by tradeId and keeps books isolated', () => {
    const db = openJournalDb(':memory:');
    const t1 = saveTradeChecklist(
      db,
      { bookId: 'book-1', tradeId: 'trade-1', playbookId: null, items },
      1_000,
    );
    const t2 = saveTradeChecklist(
      db,
      { bookId: 'book-1', tradeId: 'trade-2', playbookId: null, items: [] },
      2_000,
    );
    const other = saveTradeChecklist(
      db,
      { bookId: 'book-2', tradeId: 'trade-3', playbookId: null, items },
      3_000,
    );

    const listed = listTradeChecklists(db, 'book-1');
    expect(Object.keys(listed).sort()).toEqual(['trade-1', 'trade-2']);
    expect(listed['trade-1']).toEqual(t1);
    expect(listed['trade-2']).toEqual(t2);
    expect(listTradeChecklists(db, 'book-2')).toEqual({ 'trade-3': other });
    db.close();
  });

  it('falls back to empty arrays for malformed stored JSON in read functions', () => {
    const db = openJournalDb(':memory:');
    const pb = savePlaybook(db, { name: 'Plan', checklist: ['A'] }, 1_000);
    saveTradeChecklist(
      db,
      { bookId: 'book-1', tradeId: 'trade-1', playbookId: pb.id, items },
      2_000,
    );

    db.prepare("UPDATE journal_playbooks SET checklist_json = '{not json' WHERE id = ?").run(pb.id);
    db.prepare("UPDATE journal_trade_checklists SET items_json = '{not json' WHERE trade_id = 'trade-1'").run();
    expect(getPlaybook(db, pb.id)?.checklist).toEqual([]);
    expect(listPlaybooks(db)[0]?.checklist).toEqual([]);
    expect(getTradeChecklist(db, 'book-1', 'trade-1')?.items).toEqual([]);
    expect(listTradeChecklists(db, 'book-1')['trade-1']?.items).toEqual([]);

    db.prepare(`UPDATE journal_playbooks SET checklist_json = '"a string"' WHERE id = ?`).run(pb.id);
    db.prepare(`UPDATE journal_trade_checklists SET items_json = '{"x":1}' WHERE trade_id = 'trade-1'`).run();
    expect(getPlaybook(db, pb.id)?.checklist).toEqual([]);
    expect(getTradeChecklist(db, 'book-1', 'trade-1')?.items).toEqual([]);

    // Malformed entries inside an array are skipped; valid entries still parse.
    db.prepare(
      `UPDATE journal_playbooks
          SET checklist_json = '[{"id":"item-1","label":"A"},{"id":1,"label":"bad"},null,"x",{"id":"item-2","label":"B"}]'
        WHERE id = ?`,
    ).run(pb.id);
    db.prepare(
      `UPDATE journal_trade_checklists
          SET items_json = '[{"id":"item-1","label":"A","checked":false},{"id":"item-2","label":"B","checked":"yes"},{"id":"item-3","label":"C","checked":true}]'
        WHERE trade_id = 'trade-1'`,
    ).run();
    expect(getPlaybook(db, pb.id)?.checklist).toEqual([
      { id: 'item-1', label: 'A' },
      { id: 'item-2', label: 'B' },
    ]);
    expect(getTradeChecklist(db, 'book-1', 'trade-1')?.items).toEqual([
      { id: 'item-1', label: 'A', checked: false },
      { id: 'item-3', label: 'C', checked: true },
    ]);
    db.close();
  });
});
