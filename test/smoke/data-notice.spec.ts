// The Electron smoke test for the data-source notice: the built app against a seeded folder where no provider's notice is agreed
// to yet. It has its own folder and app, so the agreement it records never reaches the other smoke files.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

let userData: string;
let app: ElectronApplication;
/** The window's console messages and page errors, printed when a test fails. */
const consoleLines: string[] = [];

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ notice: false });
  app = await electron.launch({ args: ['.'], env: smokeEnv(userData) });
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
    if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('the active provider\'s notice opens at start-up; Not now leaves the banner saying why nothing downloads', async () => {
  const win = await app.firstWindow();
  const notice = win.getByTestId('data-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('under your own agreement with EODHD');
  await notice.getByRole('button', { name: 'Not now' }).click();
  await expect(notice).toHaveCount(0);
  await expect(win.getByTestId('banner')).toHaveText('Agree to the EODHD data notice in Settings to download data.');
});

test('switching to Yahoo asks first, and Cancel keeps the current provider', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Settings' }).click();
  const select = win.getByRole('combobox', { name: 'Data provider' });
  await select.selectOption('yahoo');
  const notice = win.getByTestId('data-notice');
  await expect(notice).toContainText('Yahoo Finance is experimental in Chartwizard');
  await notice.getByRole('button', { name: 'Cancel' }).click();
  await expect(notice).toHaveCount(0);
  await expect(select).toHaveValue('eodhd');
});

test('agreeing from Settings clears the notice banner, leaving the token one', async () => {
  const win = await app.firstWindow();
  await win.getByTestId('provider-eodhd').getByRole('button', { name: 'Read the data notice' }).click();
  await win.getByTestId('data-notice').getByRole('button', { name: 'I agree' }).click();
  await expect(win.getByTestId('data-notice')).toHaveCount(0);
  await expect(win.getByTestId('banner')).toHaveText('Add your EODHD API token in Settings to download data.');
  await expect(win.getByText('downloads nothing from EODHD')).toHaveCount(0);
});
