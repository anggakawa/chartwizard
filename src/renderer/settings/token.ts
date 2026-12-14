import type { SettingsView } from '../../shared/ipc';

/** Saves `token`, then clears the box whether the save succeeded or was rejected: a typed token never stays in the page. */
export async function saveTokenAndClear(token: string, save: (t: string) => Promise<SettingsView>, clear: () => void): Promise<SettingsView> {
  try {
    return await save(token);
  } finally {
    clear();
  }
}
