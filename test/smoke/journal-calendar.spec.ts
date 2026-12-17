// End-to-end smoke test for the Journal calendar: a trading day shows its compact P&L, clicking the day
// filters the closed trades to that day's WIB exit date, and the day-filter chip clears the filter.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

let userData: string;
let app: ElectronApplication | undefined;
let win: Page;
const consoleLines: string[] = [];
const mainLines: string[] = [];

/** Acceptance: the Journal flow must not log renderer errors or uncaught page errors. */
function expectNoRendererErrors(): void {
  const errors = consoleLines.filter(l => l.startsWith('[error]') || l.startsWith('[pageerror]'));
  expect(errors).toEqual([]);
}

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: false });
  app = await electron.launch({ args: ['.'], env: smokeEnv(userData) });
  app.process().stdout?.on('data', d => mainLines.push(`[stdout] ${String(d).trimEnd()}`));
  app.process().stderr?.on('data', d => mainLines.push(`[stderr] ${String(d).trimEnd()}`));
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
  console.log(
    `renderer console:\n${consoleLines.join('\n') || '(empty)'}\n`
    + `main process:\n${mainLines.join('\n') || '(empty)'}\n`
    + `main log:\n${existsSync(log) ? readFileSync(log, 'utf8') : '(none)'}`,
  );
});

test.afterAll(async () => {
  try {
    await app?.close();
  } finally {
    if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('calendar shows compact daily P&L and clicking a day filters the trades to that day', async () => {
  // 1. Close one REGB trade (a seeded bar date) and one LIVB trade (today's live bar), with Day trade on.
  await win.getByTestId('toggle-paper-trading').click();
  await expect(win.getByTestId('paper-quick-card')).toBeVisible();
  await expect(win.getByTestId('paper-order-panel')).toBeVisible();
  await win.getByTestId('op-submit-order').click();
  await expect(win.getByTestId('paper-position-pill')).toBeVisible();
  await win.getByTestId('paper-account-settings').click();
  await win.getByTestId('paper-settings-pop').waitFor();
  await win.getByTestId('paper-day-trade').check();
  await win.getByTestId('paper-save-settings').click();
  await expect(win.getByTestId('paper-book-policy')).toContainText('Day trade');
  await win.getByTestId('paper-close-position').click();
  await expect(win.getByTestId('paper-position-pill')).toBeHidden();

  const search = win.getByTestId('ticker-search');
  await search.fill('LIVB');
  await search.press('Enter');
  await win.waitForTimeout(900);
  if (!(await win.getByTestId('paper-order-panel').isVisible().catch(() => false))) {
    await win.getByTestId('toggle-paper-trading').click();
    await expect(win.getByTestId('paper-order-panel')).toBeVisible();
  }
  await win.getByTestId('op-submit-order').click();
  await expect(win.getByTestId('paper-position-pill')).toBeVisible();
  await win.getByTestId('paper-close-position').click();
  await expect(win.getByTestId('paper-position-pill')).toBeHidden();

  // 2. Open the Journal: two closed trades, one of them LIVB exiting today.
  await win.getByRole('tab', { name: 'Journal' }).click();
  await expect(win.locator('#tab-journal')).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByTestId('journal-trades-table')).toBeVisible();
  await expect(win.getByTestId('journal-trade-row')).toHaveCount(2);

  // 3. The current month shows one clickable trading day with its compact P&L amount.
  await expect(win.getByTestId('journal-calendar')).toBeVisible();
  const dayCell = win.getByTestId('journal-calendar-day');
  await expect(dayCell).toHaveCount(1);
  await expect(dayCell.locator('.journal-cal-pnl')).toContainText('Rp');
  const dayKey = await dayCell.getAttribute('data-date');
  expect(dayKey).toMatch(/^\d{8}$/);
  await expect(dayCell).toHaveAttribute('aria-pressed', 'false');

  // 4. Click the day: it is selected, the page scrolls to the trades and the table filters to today's trade.
  await dayCell.click();
  await expect(win.getByTestId('journal-calendar-day')).toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByTestId('journal-trades')).toBeInViewport();
  await expect(win.getByTestId('journal-filter-day')).toBeVisible();
  await expect(win.getByTestId('journal-trade-row')).toHaveCount(1);
  await expect(win.getByTestId('journal-trade-row')).toContainText('LIVB');
  await expect(win.getByTestId('journal-filter-count')).toHaveText('Showing 1 of 2');

  // 5. Clear the day filter with the chip: both trades return and the calendar cell is unselected.
  await win.getByTestId('journal-filter-day').click();
  await expect(win.getByTestId('journal-filter-day')).toHaveCount(0);
  await expect(win.getByTestId('journal-trade-row')).toHaveCount(2);
  await expect(win.getByTestId('journal-trade-row').filter({ hasText: 'REGB' })).toHaveCount(1);
  await expect(win.getByTestId('journal-filter-count')).toHaveText('Showing 2 of 2');
  await expect(win.getByTestId('journal-calendar-day')).toHaveAttribute('aria-pressed', 'false');

  expectNoRendererErrors();
});
