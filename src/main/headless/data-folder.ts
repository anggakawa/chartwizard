// The headless data folder's permissions. On a VPS `safeStorage` has no keyring and only obscures the licence key and the
// provider token (spec §5), so the folder holding them must be readable by its own user alone.
import type { Log } from '../log';

/** The part of `node:fs` this check uses; the real one satisfies it structurally. */
export type FolderFs = {
  mkdirSync(p: string, o: { recursive: true; mode: number }): unknown;
  statSync(p: string): { uid: number; mode: number };
  chmodSync(p: string, mode: number): void;
};

const PRIVATE = 0o700;

/**
 * Makes `dir` if it is missing (as 0700), refuses one that belongs to another user than `uid`, and takes group and other
 * access away from one that has any, saying so in the log.
 */
export function ensurePrivateFolder(dir: string, uid: number, fs: FolderFs, log: Log): void {
  fs.mkdirSync(dir, { recursive: true, mode: PRIVATE });
  const st = fs.statSync(dir);
  if (st.uid !== uid) throw new Error(`${dir} belongs to another user (uid ${st.uid}); run Chartwizard as that user`);
  const mode = st.mode & 0o777;
  if ((mode & 0o077) === 0) return;
  fs.chmodSync(dir, PRIVATE);
  log.warn(`tightened ${dir} to 0700 (was 0${mode.toString(8)})`);
}
