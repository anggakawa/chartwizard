// The theme smoke test: a theme and candle outline picked in the header menu are applied at once, and come back after a restart.
// It has its own seeded folder and app, so the choice it saves never reaches the other smoke files.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

let userData: string;
let app: ElectronApplication | undefined;
/** The windows' console messages and page errors, printed when the test fails. */
const consoleLines: string[] = [];

async function launch(): Promise<Page> {
  app = await electron.launch({ args: ['.'], env: smokeEnv(userData) });
  const win = await app.firstWindow();
  win.on('console', m => consoleLines.push(`[${m.type()}] ${m.text()}`));
  win.on('pageerror', e => consoleLines.push(`[pageerror] ${e.message}`));
  return win;
}

/** The page's theme and background, and which choices the header menu shows as picked. */
async function picked(win: Page) {
  await win.getByTestId('theme-menu').click();
  const menu = win.locator('.theme-popover');
  const state = {
    theme: await win.locator('html').getAttribute('data-theme'),
    bg: await win.evaluate(() => getComputedStyle(document.body).backgroundColor),
    themeChecked: await menu.getByRole('radio', { checked: true }).first().getAttribute('data-testid'),
    outlineChecked: await menu.getByRole('radiogroup', { name: 'Candle outline' }).getByRole('radio', { checked: true }).getAttribute('data-testid'),
  };
  await win.keyboard.press('Escape');
  return state;
}

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: true });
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

test('a new profile starts on Midnight with no candle outline', async () => {
  const win = await launch();
  expect(await picked(win)).toEqual({ theme: 'midnight', bg: 'rgb(19, 23, 34)', themeChecked: 'theme-midnight', outlineChecked: 'outline-none' });
});

test('the theme and candle outline picked are applied at once and come back after a restart', async () => {
  let win = (await app!.windows())[0];
  await win.getByTestId('theme-menu').click();
  const menu = win.locator('.theme-popover');
  await menu.getByTestId('outline-bold').click();
  await menu.getByTestId('theme-sakura').click();
  const expected = { theme: 'sakura', bg: 'rgb(253, 248, 250)', themeChecked: 'theme-sakura', outlineChecked: 'outline-bold' };
  expect(await picked(win)).toEqual(expected);

  await app!.close();
  win = await launch();
  expect(await picked(win)).toEqual(expected);
});
