import type { LicenseLink } from '../../shared/license';
import type { TrustedKeys } from './token';

/** Where the licence server runs (a Cloudflare tunnel to the VPS's 127.0.0.1:8787). */
export const LICENSE_SERVER_URL = 'https://licenses.mangga.dev';

/** The Lynk.id pages the app opens to buy or support. */
export const LICENSE_LINKS: Record<LicenseLink, string> = {
  monthly: 'https://lynk.id/codewizard/0j4z82e188gn',
  yearly: 'https://lynk.id/codewizard/jr2qg5k48m85',
  // TODO: the real support link (it must match the server's SUPPORT_URL). A placeholder until the owner gives one.
  support: 'https://lynk.id/',
};

/**
 * The public keys a packaged build trusts to sign tokens, by `kid`. The private half is only in the server's env file and
 * the owner's offline copy; losing it means no new token this build trusts, so every customer would need a new release.
 */
export const PRODUCTION_KEYS: TrustedKeys = {
  eac98ff4: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAq7YQpkHEocxe5dnyDiTgp1YW7q24WCIm3aQb1CGbdVg=\n-----END PUBLIC KEY-----\n',
};

/**
 * The public keys a packaged build trusts to sign add-on **packages**, by `kid`. The private half is offline only: the
 * server never signs a package.
 */
export const TRUSTED_ADDON_KEYS: TrustedKeys = {
  '6e941a91': '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA/71yOqxwnurilLETUjtFVkNvGjZDkHqzJV6MOvh/Cks=\n-----END PUBLIC KEY-----\n',
};

/**
 * The public keys a packaged build trusts to sign the **catalog** and package links, by `kid`; the private half sits in
 * the server's env. Kept apart from the add-on keys so a compromised registry key cannot sign a package.
 */
export const TRUSTED_REGISTRY_KEYS: TrustedKeys = {
  '11186837': '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEATOWCw1VrY5zJxSpxN8y1vfRJITaqoDLklPEXSW6DFOA=\n-----END PUBLIC KEY-----\n',
};

/** Default URL for the standalone Chartwizard Community Store catalog (`store/`). */
export const COMMUNITY_REGISTRY_URL = 'https://store.codewizard.id/v3/catalog.json';

/**
 * Dedicated public keys trusted to sign the GitHub-based **community** catalog (`schema: 3`). Kept strictly separate
 * from `TRUSTED_ADDON_KEYS` and `TRUSTED_REGISTRY_KEYS` so a community key can never sign an official or paid add-on.
 * Populate with your production community registry key once `chartwizard-registry` is created on GitHub.
 */
export const TRUSTED_COMMUNITY_REGISTRY_KEYS: TrustedKeys = {};

/** Community catalog keys trusted by this build (supports `IDX_CHART_COMMUNITY_REGISTRY_TEST_KEY` in unpackaged dev/tests). */
export function communityRegistryTrust(env: NodeJS.ProcessEnv, isPackaged: boolean): TrustedKeys {
  const testKey = env.IDX_CHART_COMMUNITY_REGISTRY_TEST_KEY;
  return !isPackaged && testKey
    ? { ...TRUSTED_COMMUNITY_REGISTRY_KEYS, test: testKey }
    : { ...TRUSTED_COMMUNITY_REGISTRY_KEYS };
}

/** Community catalog URL, overridable via `IDX_CHART_COMMUNITY_REGISTRY_URL` for local dev or forks. */
export function communityRegistryUrl(env: NodeJS.ProcessEnv): string {
  const override = env.IDX_CHART_COMMUNITY_REGISTRY_URL?.trim();
  return override ? override : COMMUNITY_REGISTRY_URL;
}

/**
 * The add-on and registry keys this build trusts. An unpackaged build also trusts `IDX_CHART_ADDON_TEST_KEY` and
 * `IDX_CHART_REGISTRY_TEST_KEY` under kid `test` (only when set), so add-on install can be tried locally, exactly as
 * `IDX_CHART_LICENSE_TEST_KEY` lets the licence flow be tried. A packaged build uses only the production keys.
 */
export function addonTrust(
  env: NodeJS.ProcessEnv,
  isPackaged: boolean,
): { addonKeys: TrustedKeys; registryKeys: TrustedKeys } {
  const testAddonKey = env.IDX_CHART_ADDON_TEST_KEY;
  const testRegistryKey = env.IDX_CHART_REGISTRY_TEST_KEY;
  return {
    addonKeys: !isPackaged && testAddonKey ? { ...TRUSTED_ADDON_KEYS, test: testAddonKey } : { ...TRUSTED_ADDON_KEYS },
    registryKeys: !isPackaged && testRegistryKey ? { ...TRUSTED_REGISTRY_KEYS, test: testRegistryKey } : { ...TRUSTED_REGISTRY_KEYS },
  };
}
