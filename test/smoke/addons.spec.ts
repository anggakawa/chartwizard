// The community add-on smoke test: a panel's scripts run and reach their add-on, and an add-on's indicator is still on the
// chart after a restart. Both depend on the real page policy and start-up order, which no unit test sees. The add-ons are
// the starter examples, installed from their folders, so nothing here needs the network or a Pro licence.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

const EXAMPLES = resolve('docs/addons/examples');

let userData: string;
let app: ElectronApplication | undefined;
/** The windows' console messages and page errors: checked for blocked scripts, and printed when the test fails. */
const consoleLines: string[] = [];

async function launch(): Promise<Page> {
  app = await electron.launch({ args: ['.'], env: smokeEnv(userData) });
  const win = await app.firstWindow();
  win.on('console', m => consoleLines.push(`[${m.type()}] ${m.text()}`));
  win.on('pageerror', e => consoleLines.push(`[pageerror] ${e.message}`));
  return win;
}

async function installExample(win: Page, id: string): Promise<void> {
  await win.evaluate(
    dir => (window as unknown as { idx: { installLocalAddon(d: string): Promise<unknown> } }).idx.installLocalAddon(dir),
    join(EXAMPLES, id),
  );
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: false });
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

test('an add-on panel runs its scripts in the theme, and saves through its add-on', async () => {
  const win = await launch();
  await installExample(win, 'community.idx-desk');
  await win.getByTestId('rail-addon-community.idx-desk-desk-sidebar').click();
  const frame = win.frameLocator('[data-testid="addon-panel-community.idx-desk-desk-sidebar"]');
  await expect(frame.getByText('Syncing with Chartwizard')).toHaveCount(0);
  const cssVar = () => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  const bg = await win.evaluate(cssVar);
  expect(bg).not.toBe('');
  expect(await frame.locator('body').evaluate(cssVar)).toBe(bg);

  await frame.locator('textarea').fill('Watch the gap');
  await frame.getByRole('button', { name: 'Save Note' }).click();
  await win.getByRole('button', { name: 'Close panel' }).click();
  await win.getByTestId('rail-addon-community.idx-desk-desk-sidebar').click();
  await expect(frame.locator('textarea')).toHaveValue('Watch the gap');
  expect(consoleLines.filter(l => l.includes('Content Security Policy'))).toEqual([]);
});

test('an add-on panel cannot reach the app page or its API', async () => {
  const win = (await app!.windows())[0];
  const panel = win.frames().find(f => f !== win.mainFrame())!;
  const seen = await panel.evaluate(() => {
    let parentDom: string;
    try { parentDom = typeof window.parent.document; } catch { parentDom = 'blocked'; }
    return { parentDom, origin: window.origin, api: typeof (window as unknown as { idx?: unknown }).idx };
  });
  expect(seen).toEqual({ parentDom: 'blocked', origin: 'null', api: 'undefined' });
});

test('an add-on indicator is still on the chart after a restart', async () => {
  let win = (await app!.windows())[0];
  await installExample(win, 'community.squeeze-momentum');
  await win.getByRole('button', { name: /^Indicators/ }).first().click();
  const picker = win.getByTestId('indicators-dialog');
  await picker.getByRole('searchbox').fill('squeeze momentum');
  await picker.getByRole('button', { name: /^Squeeze Momentum/ }).click();
  await win.keyboard.press('Escape');
  await expect(win.getByText(/^Squeeze Momentum/).first()).toBeVisible();

  await app!.close();
  win = await launch();
  await expect(win.getByText(/^Squeeze Momentum/).first()).toBeVisible();
});
