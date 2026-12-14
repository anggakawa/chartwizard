import type { Db } from './open';

export function getSetting(db: Db, key: string): string | null {
  const value = db.prepare('SELECT value FROM settings WHERE key = ?').pluck().get(key) as string | undefined;
  return value ?? null;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function deleteSetting(db: Db, key: string): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}

/** The setting parsed as JSON, or null when the key is absent. The caller vouches for `T`. */
export function getJson<T>(db: Db, key: string): T | null {
  const raw = getSetting(db, key);
  return raw === null ? null : (JSON.parse(raw) as T);
}

export function setJson(db: Db, key: string, value: unknown): void {
  setSetting(db, key, JSON.stringify(value));
}
