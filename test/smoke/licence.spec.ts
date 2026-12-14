// The Electron smoke test for Free mode: the built app against a seeded folder with no licence token. It trusts the smoke test keys like
// app.spec.ts does, but nothing is signed with them here, so the app runs as Free. Each test shows one thing Free keeps or locks.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { TEST_PUBLIC_PEM } from './license-key';
import { seedSmokeUserData } from './seed';

let userData: string;
let app: ElectronApplication;
/** The window's console messages and page errors, printed when a test fails. */
const consoleLines: string[] = [];

/** The test's environment plus the seeded folder, without the token: Windows env names are case-insensitive. */
function env(): Record<string, string> {
  const e = {
    ...process.env,
    IDX_CHART_USER_DATA: userData,
    IDX_CHART_LICENSE_TEST_KEY: TEST_PUBLIC_PEM,
    IDX_CHART_ADDON_TEST_KEY: TEST_PUBLIC_PEM,
  } as Record<string, string>;
  for (const k of Object.keys(e)) if (k.toUpperCase() === 'EODHD_API_TOKEN') delete e[k];
  return e;
}

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: false });
  app = await electron.launch({ args: ['.'], env: env() });
  const win = await app.firstWindow();
  win.on('console', m => consoleLines.push(`[${m.type()}] ${m.text()}`));
  win.on('pageerror', e => consoleLines.push(`[pageerror] ${e.message}`));
});

// afterAll deletes the folder, so a failure prints the evidence now: the renderer console and the main process log.
test.afterEach(({}, info) => {
  if (info.status === info.expectedStatus || !userData) return;
  const log = join(userData, 'logs', 'idx-chart.log');
  console.log(`renderer console:\n${consoleLines.join('\n') || '(empty)'}\nmain log:\n${existsSync(log) ? readFileSync(log, 'utf8') : '(none)'}`);
});

test.afterAll(async () => {
  try {
    await app?.close();
  } finally {
    // Also when close fails. The worker may hold the DB files briefly after close.
    if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('the Screener tab is free in Free mode', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Screener' }).click();
  // Each tab keeps its own panel mounted, so look inside the shown one.
  const panel = win.locator('#panel-screener');
  await expect(panel.getByTestId('locked-panel')).toHaveCount(0);
  await expect(panel.getByRole('heading', { name: 'Screener' })).toBeVisible();
  await expect(panel.getByTestId('screener-table')).toBeVisible();
});

test('the Sectors tab is free in Free mode', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Sectors' }).click();
  const panel = win.locator('#panel-sectors');
  await expect(panel.getByTestId('locked-panel')).toHaveCount(0);
  await expect(panel.getByTestId('sector-rotation').locator('tbody tr', { hasText: 'Energy' })).toHaveCount(1);
});

test('the Broker flow tab is free in Free mode', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Broker flow' }).click();
  const panel = win.locator('#panel-rotation');
  await expect(panel.getByTestId('locked-panel')).toHaveCount(0);
  // The seed has no Arthara key, so the panel shows its own no-key state rather than an unlock prompt.
  await expect(panel.getByTestId('rotation-unavailable')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Open Settings' })).toBeVisible();
});

test('the Backtest tab is locked in Free mode', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Backtest' }).click();
  const locked = win.locator('#panel-backtest').getByTestId('locked-panel');
  await expect(locked).toBeVisible();
  await expect(locked).toContainText('Backtest (Pro Research)');
  await expect(locked).toContainText('See how every pattern performed historically: win rates, returns and target hits across years of IDX history.');
  await expect(win.getByRole('group', { name: 'Method' })).toHaveCount(0);      // no strategy switch without Pro
});

test('the Scanner lists every setup in Free mode, with no unlock row', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Scanner' }).click();
  const panel = win.locator('#panel-scanner');
  // The startup rescan fills the seed's patterns, so the 1D Scanner has more than 5 setups: every one is listed.
  await expect(win.getByTestId('scanner-unlock')).toHaveCount(0);
  // No liquidity floor: every stored hit passes this set of filters.
  await panel.getByLabel(/Min\. avg\. traded value/).fill('');
  const count = panel.getByTestId('scanner-count');
  await expect(count).toHaveText(/^([\d,]+) of \1 live hits$/);
  const shown = Number(/([\d,]+) of/.exec(await count.innerText())![1].replace(/,/g, ''));
  expect(shown).toBeGreaterThan(5);
});

test('Unlock Pro opens Settings, which shows the Free licence state', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Backtest' }).click();
  await win.locator('#panel-backtest').getByRole('button', { name: 'Unlock Pro' }).click();
  await expect(win.getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByTestId('license-state')).toHaveText('Free: charts, the daily and weekly Scanner, Screener, Sectors and Broker flow.');
  await expect(win.getByLabel('Email used to pay')).toBeVisible();
  await expect(win.getByLabel('Order ID')).toBeVisible();
  await expect(win.getByLabel('Licence key')).toBeVisible();
  await expect(win.getByText('Bought on Lynk? Enter the email you paid with and the order ID from your Lynk receipt.')).toBeVisible();
  await expect(win.getByTestId('license-key')).toHaveCount(0);
});

test('the Chart tab still opens a seeded ticker in Free mode', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Chart' }).click();
  const search = win.getByTestId('ticker-search');
  await search.fill('REGB');
  await search.press('Enter');
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
});
