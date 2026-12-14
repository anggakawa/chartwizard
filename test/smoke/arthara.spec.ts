// The Arthara smoke test: the built app on a seeded user-data folder with NO Arthara key stored, so the app makes no request to
// Arthara. It looks at what a user sees first: the Settings section and the Brokers panel. It never saves a key.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

const exe = process.env.IDX_CHART_EXE;

let userData: string;
let app: ElectronApplication;
/** The window's console messages and page errors, printed when a test fails. */
const consoleLines: string[] = [];

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: !exe });
  app = await electron.launch(exe ? { executablePath: exe, args: [], env: smokeEnv(userData) } : { args: ['.'], env: smokeEnv(userData) });
  const win = await app.firstWindow();
  win.on('console', m => consoleLines.push(`[${m.type()}] ${m.text()}`));
  win.on('pageerror', e => consoleLines.push(`[pageerror] ${e.message}`));
});

test.afterEach(({}, info) => {
  if (info.status === info.expectedStatus || !userData) return;
  const log = join(userData, 'logs', 'idx-chart.log');
  console.log(`renderer console:\n${consoleLines.join('\n') || '(empty)'}\nmain log:\n${existsSync(log) ? readFileSync(log, 'utf8') : '(none)'}`);
});

test.afterAll(async () => {
  try {
    await app?.close();
  } finally {
    if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Settings shows the Arthara section with its controls disabled until a key is saved', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Settings' }).click();
  await expect(win.getByTestId('arthara-key')).toBeVisible();
  await expect(win.getByTestId('arthara-save')).toBeDisabled();   // nothing typed
  await expect(win.getByTestId('arthara-brokers-mode')).toBeDisabled();
  await expect(win.getByTestId('arthara-flow-mode')).toBeDisabled();
  await expect(win.getByTestId('arthara-liquid')).toBeDisabled();
  await expect(win.getByTestId('arthara-history')).toBeDisabled();
  await expect(win.getByTestId('arthara-reserve')).toBeDisabled();
  await expect(win.getByTestId('arthara-account')).toHaveText('Plan not read yet.');
  await win.getByRole('tab', { name: 'Chart' }).click();
});

test('the Broker flow tab asks for a key and leads to Settings', async () => {
  test.skip(!!exe, 'the packaged app runs on the free plan, where the tab is locked');
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Broker flow' }).click();
  const panel = win.locator('#panel-rotation');
  await expect(panel.getByTestId('rotation-unavailable')).toContainText('Add your Arthara key');
  // Nothing to switch between while there is no data.
  await expect(panel.getByRole('group', { name: 'Broker flow view' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Open Settings' }).click();
  await expect(win.getByTestId('arthara-key')).toBeVisible();
  await win.getByRole('tab', { name: 'Chart' }).click();
});

test('the Brokers button opens a panel that asks for a key, and closes it again', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Chart' }).click();
  const search = win.getByTestId('ticker-search');
  await search.fill('REGB');
  await search.press('Enter');
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
  await search.blur();   // closes the search list, which would cover the toolbar
  const toggle = win.getByTestId('brokers-toggle');
  await expect(win.getByTestId('brokers-panel')).toHaveCount(0);
  await toggle.click();
  await expect(win.getByTestId('brokers-panel')).toBeVisible();
  await expect(win.getByTestId('brokers-state')).toHaveText('Add your Arthara key in Settings.');
  await toggle.click();
  await expect(win.getByTestId('brokers-panel')).toHaveCount(0);
});

test('the Brokers panel’s Flow link opens the stock in the Broker flow tab', async () => {
  test.skip(!!exe, 'the packaged app runs on the free plan, where the link is not offered');
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Chart' }).click();
  const toggle = win.getByTestId('brokers-toggle');
  await toggle.click();
  await win.getByTestId('brokers-flow').click();
  await expect(win.getByRole('tab', { name: 'Broker flow' })).toHaveAttribute('aria-selected', 'true');
  // No key in this profile, so the tab says so rather than showing the stock.
  await expect(win.locator('#panel-rotation').getByTestId('rotation-unavailable')).toBeVisible();
  await win.getByRole('tab', { name: 'Chart' }).click();
  await toggle.click();
  await expect(win.getByTestId('brokers-panel')).toHaveCount(0);
});

test('Settings offers Invezgo as the extra-data source, and the app names it once chosen', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Settings' }).click();
  const source = win.getByTestId('extra-source');
  await expect(source).toHaveValue('arthara');
  // Order flow is Invezgo's whichever source is chosen: its key is under Providers, once.
  await expect(win.getByTestId('invezgo-key')).toBeVisible();
  await expect(win.getByTestId('orderflow-mode')).toBeDisabled();
  await expect(win.getByTestId('orderflow-mode')).toHaveValue('off');
  await expect(win.getByTestId('orderflow-liquid')).toHaveValue('150');
  await expect(win.getByTestId('orderflow-estimate')).toHaveText('no requests');
  await expect(win.getByTestId('orderflow-stored')).toHaveText('Nothing collected yet.');
  await expect(win.getByTestId('orderflow-last-run')).toHaveText('No run yet.');
  await expect(win.getByTestId('invezgo-mode')).toHaveCount(0);
  await source.selectOption('invezgo');
  // Invezgo's settings replace Arthara's under Options, disabled until a key is saved. No key is saved, so nothing is requested.
  await expect(win.getByTestId('invezgo-key')).toHaveCount(1);
  await expect(win.getByTestId('arthara-key')).toHaveCount(1);   // every provider stays listed under Providers
  await expect(win.getByTestId('arthara-brokers-mode')).toHaveCount(0);
  await win.getByTestId('brokers-options').locator('summary').click();
  await expect(win.getByTestId('invezgo-save')).toBeDisabled();
  await expect(win.getByTestId('invezgo-mode')).toBeDisabled();
  await expect(win.getByTestId('invezgo-mode')).toHaveValue('off');
  await expect(win.getByTestId('invezgo-history')).toBeDisabled();
  await expect(win.getByTestId('invezgo-reserve')).toHaveValue('2000');
  await expect(win.getByTestId('invezgo-account')).toHaveText('Plan not read yet.');
  await expect(win.getByTestId('invezgo-estimate')).toHaveText('no requests');
  await expect(win.getByTestId('invezgo-stored')).toContainText('Nothing collected yet.');
  await expect(win.getByTestId('invezgo-last-run')).toHaveText('No run yet.');

  await win.getByRole('tab', { name: 'Chart' }).click();
  const toggle = win.getByTestId('brokers-toggle');
  await toggle.click();
  await expect(win.getByTestId('brokers-state')).toHaveText('Add your Invezgo key in Settings.');
  await toggle.click();

  // Back to Arthara: its section returns as it was.
  await win.getByRole('tab', { name: 'Settings' }).click();
  await source.selectOption('arthara');
  await expect(win.getByTestId('arthara-key')).toBeVisible();
  await expect(win.getByTestId('invezgo-mode')).toHaveCount(0);
  await win.getByRole('tab', { name: 'Chart' }).click();
});
