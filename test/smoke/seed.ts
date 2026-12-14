// The smoke test's user-data folder: a fresh market.sqlite holding six fully fetched tickers, an Energy sector of three of
// them, a live bar for today, no EODHD token, EODHD's data notice agreed to (by default), and (by default) a Pro licence token signed with the smoke test key for a device id
// stored encrypted, with its licence key, as the app stores them, and the Pro Research add-on installed and test-signed.
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron as electron } from '@playwright/test';
import { replaceSnapshot, setSnapshotInfo } from '../../src/main/db/companies';
import { replaceLiveBars } from '../../src/main/db/live';
import { openDb } from '../../src/main/db/open';
import { setSetting } from '../../src/main/db/settings';
import { signToken, type Signer } from '../../src/main/license/token';
import { acceptNotice } from '../../src/main/provider-settings';
import { KEYS } from '../../src/main/settings-keys';
import { wibDate } from '../../src/main/sync/dates';
import { DAY, validUntilFor } from '../../src/shared/license';
import { REG_BULL_ANCHORS, seedTickers } from '../helpers/app-db';
import { barsFromCloses, randomWalk, synth } from '../helpers/synth';
import { TEST_PUBLIC_PEM, TEST_SIGNER } from './license-key';

/** The licence key the Pro seed stores as the one this PC activated with. */
export const SMOKE_LICENSE_KEY = 'IDXC-7KQ2-M9XA-4TRB-H3WD'; // gitleaks:allow (example key)

/** Whether this checkout carries the private add-on, whose dev installer and bundle the Pro smoke seed needs. */
export const hasAddonsPro = existsSync(resolve('addons-pro/pro-research'));

/** The private dev-install helper, loaded only in a checkout that has `addons-pro/`. */
type ProResearchDev = {
  buildProResearchBundle(outFile: string): Promise<void>;
  installProResearchDev(o: { userData: string; signer: Signer; bundle?: string }): Promise<{ dir: string; entrySha256: string }>;
};
const PRO_RESEARCH_DEV_ENTRY = resolve('scripts/dev/pro-research-dev.ts');
let proDev: Promise<ProResearchDev> | null = null;

function loadProResearchDev(): Promise<ProResearchDev> {
  proDev ??= import(/* @vite-ignore */ pathToFileURL(PRO_RESEARCH_DEV_ENTRY).href) as Promise<ProResearchDev>;
  return proDev;
}

/** The add-on's bundle, built once per test worker (a spec file), whatever number of seeds it installs it into. */
let proBundle: Promise<string> | null = null;

/** Builds the Pro Research bundle into a temp folder the worker deletes on exit, and returns its path. */
function proResearchBundle(): Promise<string> {
  proBundle ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), 'idxc-smoke-pro-bundle-'));
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
    const outFile = join(dir, 'index.mjs');
    await (await loadProResearchDev()).buildProResearchBundle(outFile);
    return outFile;
  })();
  return proBundle;
}

/** 2,700 closes from 1000 rising by `step` a bar, on RWLK's dates, trading over Rp2B a day. */
const sectorStock = (step: number) => barsFromCloses(Array.from({ length: 2700 }, (_, i) => 1000 + step * i), { start: 20150102, vol: 2e6 });

/** The environment the smoke tests launch the app with: the seeded folder and the test keys, without the token (Windows env names are case-insensitive). */
export function smokeEnv(userData: string): Record<string, string> {
  const e = {
    ...process.env,
    IDX_CHART_USER_DATA: userData,
    IDX_CHART_LICENSE_TEST_KEY: TEST_PUBLIC_PEM,
    IDX_CHART_ADDON_TEST_KEY: TEST_PUBLIC_PEM,
  } as Record<string, string>;
  for (const k of Object.keys(e)) if (k.toUpperCase() === 'EODHD_API_TOKEN') delete e[k];
  return e;
}

/**
 * A temp folder whose `market.sqlite` holds `REGB` (102 bars, a double bottom), `RWLK` (`randomWalk(7, 2700)`) and `SEC1`–`SEC3`,
 * the three members of the Energy sector in the company snapshot, and `LIVB` (flat, on RWLK's dates) with a live bar dated today,
 * 1% above its last close — plus, for a Pro profile, the Pro Research add-on built, test-signed and installed as the app's
 * installer would leave it.
 */
export async function seedSmokeUserData(o: { pro?: boolean; notice?: boolean; headless?: boolean } = {}): Promise<string> {
  const pro = o.pro ?? true;
  if (pro && !hasAddonsPro) throw new Error('Pro smoke needs addons-pro/');
  const dir = mkdtempSync(join(tmpdir(), 'idxc-smoke-'));
  // The app stores its device id and licence key encrypted with safeStorage, whose key lives in the user-data folder, so only
  // Electron can write them.
  const [deviceId, licenseKey] = pro ? await encryptForApp(dir, ['smoke-device', SMOKE_LICENSE_KEY], o.headless ?? false) : [null, null];
  const db = openDb(join(dir, 'market.sqlite'));
  try {
    seedTickers(db, {
      REGB: synth(REG_BULL_ANCHORS), RWLK: randomWalk(7, 2700), SEC1: sectorStock(0.01), SEC2: sectorStock(0.02), SEC3: sectorStock(0.03), LIVB: sectorStock(0),
    });
    // Today is after every seeded date, so neither the live bar's day nor a final bar prunes it while the test runs.
    replaceLiveBars(db, [{ code: 'LIVB', date: wibDate(new Date()), open: 1000, high: 1012, low: 998, close: 1010, adjClose: 1010, volume: 2e6,
      asOf: Math.floor(Date.now() / 1000) }]);
    replaceSnapshot(db, ['SEC1', 'SEC2', 'SEC3'].map(code => ({
      code, name: `${code} Tbk`, sector: 'Energy', industry: null, marketCap: 1e12, eps: null, dividendYield: null,
    })));
    setSnapshotInfo(db, { date: 20261012, count: 3, error: null });
    // No test should ever reach for the network to look for an update.
    setSetting(db, KEYS.autoUpdate, 'off');
    // The default provider's data notice is agreed to, so no test opens on the notice dialog unless it asks for it.
    if (o.notice ?? true) acceptNotice(db, 'eodhd');
    if (deviceId !== null && licenseKey !== null) {
      // Checked just now, so no check is due and the app never reaches for the network. `lastSeen` keeps the clock rule quiet.
      const checkedAt = Math.floor(Date.now() / 1000);
      const paidUntil = checkedAt + 365 * DAY;
      setSetting(db, KEYS.licenseDeviceId, deviceId);
      setSetting(db, KEYS.licenseKey, licenseKey);
      setSetting(db, KEYS.licenseLastSeen, String(checkedAt));
      setSetting(db, KEYS.licenseToken, signToken({
        v: 1, email: 'smoke@test.local', deviceId: 'smoke-device', plan: 'yearly', paidUntil, checkedAt, validUntil: validUntilFor(checkedAt, paidUntil), kid: 'test',
      }, TEST_SIGNER));
    }
  } finally {
    db.close();
  }
  // A Pro profile gets the signed add-on itself: the app has no built-in Pro Research engine, so Backtest, Strategy and the
  // intraday scan work only from this verified bundle. A Free profile installs nothing, as on a PC that never downloaded it.
  if (pro) await (await loadProResearchDev()).installProResearchDev({ userData: dir, signer: TEST_SIGNER, bundle: await proResearchBundle() });
  return dir;
}

/**
 * Each of `plain` encrypted with safeStorage, as base64, by an Electron process whose userData is `userData`, as the app's will be.
 * Closing it gracefully saves the encryption key in that folder, where the app then finds it. `headless` launches it as the headless
 * app runs (Chromium's own --headless: no display), and on Linux allows the keyring-less basic_text store as that app does.
 */
async function encryptForApp(userData: string, plain: string[], headless: boolean): Promise<string[]> {
  const main = fileURLToPath(new URL('./safe-storage-main.cjs', import.meta.url));
  const helper = await electron.launch({ args: headless ? [main, '--headless'] : [main], env: { ...process.env, IDX_CHART_USER_DATA: userData } as Record<string, string> });
  try {
    return await helper.evaluate(async ({ app, safeStorage }, { texts, plainText }) => {
      await app.whenReady();
      // As the headless app does on Linux (src/main/index.ts): with no keyring the store is basic_text, off until allowed.
      if (plainText) safeStorage.setUsePlainTextEncryption(true);
      return texts.map(text => safeStorage.encryptString(text).toString('base64'));
    }, { texts: plain, plainText: headless && process.platform === 'linux' });
  } finally {
    await helper.close();
  }
}
