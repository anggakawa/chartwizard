// End-to-end smoke test for Paper Trading (Free plan, SQLite persistence, SL/TP pills) and Bar Replay.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

let userData: string;
let app: ElectronApplication | undefined;
let win: Page;
const consoleLines: string[] = [];

test.beforeAll(async () => {
  // Run as Free plan to confirm paper trading & bar replay are unlocked for all users.
  userData = await seedSmokeUserData({ pro: false });
  app = await electron.launch({ args: ['.'], env: smokeEnv(userData) });
  win = await app.firstWindow();
  win.on('console', m => consoleLines.push(`[${m.type()}] ${m.text()}`));
  win.on('pageerror', e => consoleLines.push(`[pageerror] ${e.message}`));
  const search = win.getByTestId('ticker-search');
  await search.fill('REGB');
  await search.press('Enter');
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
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

test('places a market buy, adds SL/TP brackets, persists across reload, and closes cleanly', async () => {
  await win.getByTestId('toggle-paper-trading').click();
  await expect(win.getByTestId('paper-quick-card')).toBeVisible();
  await expect(win.getByTestId('paper-order-panel')).toBeVisible();

  await win.getByTestId('op-submit-order').click();
  await expect(win.getByTestId('paper-active-count')).toHaveText('1');
  await expect(win.getByTestId('paper-position-pill')).toBeVisible();
  await win.getByTestId('paper-order-panel').getByRole('tab', { name: /^Positions/ }).click();
  await expect(win.getByTestId('paper-positions-table')).toContainText('REGB');

  // Add SL and TP directly from the on-chart position pill.
  await win.getByTestId('paper-add-sl').click();
  await expect(win.getByTestId('paper-sl-pill')).toBeVisible();
  await win.getByTestId('paper-add-tp').click();
  await expect(win.getByTestId('paper-tp-pill')).toBeVisible();

  // Reload the window: position and brackets must survive in SQLite.
  await win.reload();
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
  await expect(win.getByTestId('paper-position-pill')).toBeVisible();
  await expect(win.getByTestId('paper-sl-pill')).toBeVisible();
  await expect(win.getByTestId('paper-tp-pill')).toBeVisible();

  // Open the Order Panel, close position from the on-chart pill and confirm it lands in History.
  await win.getByTestId('toggle-paper-trading').click();
  await win.getByTestId('paper-close-position').click();
  await expect(win.getByTestId('paper-position-pill')).toBeHidden();
  await win.getByTestId('paper-order-panel').getByRole('tab', { name: /^History/ }).click();
  await expect(win.getByTestId('paper-history-table')).toContainText('REGB');
});

test('Bar Replay cuts bars without lookahead, trades in a sandboxed wallet, steps forward and shows summary', async () => {
  const chart = win.getByTestId('chart');
  await win.getByTestId('toggle-replay').click();
  await expect(win.getByTestId('replay-bar')).toContainText('Click any candle');

  // Click near the middle of the chart to cut bars.
  const box = await chart.boundingBox();
  expect(box).not.toBeNull();
  await win.mouse.click(box!.x + box!.width * 0.45, box!.y + box!.height * 0.4);

  await expect(win.getByTestId('replay-step')).toBeVisible();
  const cutCount = Number(await chart.getAttribute('data-candles'));
  expect(cutCount).toBeGreaterThan(0);
  expect(cutCount).toBeLessThan(102);

  // Place a Buy Market in the sandboxed replay wallet and step forward 2 bars.
  await win.getByTestId('paper-buy-market').click();
  await expect(win.getByTestId('paper-position-pill')).toBeVisible();

  await win.getByTestId('replay-step').click();
  await expect(chart).toHaveAttribute('data-candles', String(cutCount + 1));
  await win.getByTestId('replay-step').click();
  await expect(chart).toHaveAttribute('data-candles', String(cutCount + 2));

  // Exit replay -> summary modal appears and full 102 bars return with live wallet untouched (0 open).
  await win.getByTestId('replay-exit').click();
  await expect(win.getByTestId('replay-summary')).toBeVisible();
  await win.getByRole('button', { name: 'Done' }).click();
  await expect(chart).toHaveAttribute('data-candles', '102');
  await expect(win.getByTestId('paper-position-pill')).toBeHidden();
});
