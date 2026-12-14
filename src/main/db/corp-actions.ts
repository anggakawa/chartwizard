import type { CorpAction } from '../../shared/data-types';
import type { Db } from './open';

/** Inserts or overwrites corporate actions by `(code, date, type)`, all or nothing. */
export function upsertCorpActions(db: Db, actions: readonly CorpAction[]): void {
  const upsert = db.prepare(
    `INSERT INTO corp_actions (code, date, type, value) VALUES (@code, @date, @type, @value)
     ON CONFLICT(code, date, type) DO UPDATE SET value = excluded.value`,
  );
  db.transaction(() => {
    for (const a of actions) upsert.run(a);
  }).immediate();
}

/** Dates on which `code` had a split or a dividend, used to excuse big price moves from the suspect check. */
export function actionDates(db: Db, code: string): Set<number> {
  return new Set(db.prepare('SELECT DISTINCT date FROM corp_actions WHERE code = ?').pluck().all(code) as number[]);
}
