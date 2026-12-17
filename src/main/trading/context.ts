// Resolves the journal database that belongs to a market database. Production opens and passes it explicitly; tests
// and older call sites that only pass `market.sqlite` get the sibling `journal.sqlite` (or an in-memory journal for an
// in-memory market database) attached once per market connection.
import { dirname, join } from 'node:path';
import { openJournalDb } from '../db/journal';
import type { Db } from '../db/open';

const attached = new WeakMap<Db, Db>();

export function journalDbFor(marketDb: Db, explicit?: Db | null): Db {
  if (explicit) return explicit;
  const existing = attached.get(marketDb);
  if (existing !== undefined && existing.open) return existing;
  const name = marketDb.name;
  const file = !name || name === ':memory:' ? ':memory:' : join(dirname(name), 'journal.sqlite');
  const journal = openJournalDb(file);
  attached.set(marketDb, journal);
  return journal;
}

/** Closes a journal opened implicitly for `marketDb`, if any. Explicit journals are owned by the composition root. */
export function closeAttachedJournal(marketDb: Db): void {
  const journal = attached.get(marketDb);
  if (journal === undefined) return;
  attached.delete(marketDb);
  try {
    if (journal.open) journal.close();
  } catch {
    // A journal that cannot close must not block closing the market database.
  }
}
