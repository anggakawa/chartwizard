// End-to-end smoke test for the Journal workspace: closed paper trade -> review metadata -> reload persistence,
// plus archived book read-only state and the empty new active book.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

type JournalBookLite = { id: string; name: string; currency: string; status: 'active' | 'archived' };

let userData: string;
let app: ElectronApplication | undefined;
let win: Page;
const consoleLines: string[] = [];
const mainLines: string[] = [];

async function journalBooks(): Promise<JournalBookLite[]> {
  return win.evaluate(() => window.idx.journalGetBooks());
}

/** Acceptance: the Journal flow must not log renderer errors or uncaught page errors. */
function expectNoRendererErrors(): void {
  const errors = consoleLines.filter(l => l.startsWith('[error]') || l.startsWith('[pageerror]'));
  expect(errors).toEqual([]);
}

test.beforeAll(async () => {
  // Free plan: paper trading and the Journal workspace are unlocked for all users.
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

test('reviews a closed REGB paper trade in the Journal, persists it across reload, and opens the chart', async () => {
  // A line drawn before the buy, which the trade's chart snippets show even once it is gone from the chart.
  const chartBox = (await win.getByTestId('chart').boundingBox())!;
  await win.mouse.click(chartBox.x + chartBox.width * 0.05, chartBox.y + chartBox.height * 0.4);      // out of the search box
  await win.keyboard.press('Alt+H');
  await win.mouse.click(chartBox.x + chartBox.width * 0.4, chartBox.y + chartBox.height * 0.2);
  await expect.poll(() => win.evaluate(() => localStorage.getItem('idx-chart.drawings.v1'))).toContain('hline');

  // Place a market buy on REGB and enable Day trade so the same-day close is allowed.
  await win.getByTestId('toggle-paper-trading').click();
  await expect(win.getByTestId('paper-quick-card')).toBeVisible();
  await expect(win.getByTestId('paper-order-panel')).toBeVisible();

  await win.getByTestId('op-submit-order').click();
  await expect(win.getByTestId('paper-active-count')).toHaveText('1');
  await expect(win.getByTestId('paper-position-pill')).toBeVisible();

  await win.getByTestId('paper-account-settings').click();
  await expect(win.getByTestId('paper-settings-pop')).toBeVisible();
  await win.getByTestId('paper-day-trade').check();
  await win.getByTestId('paper-save-settings').click();
  await expect(win.getByTestId('paper-book-policy')).toContainText('Day trade');

  await win.getByTestId('paper-close-position').click();
  await expect(win.getByTestId('paper-position-pill')).toBeHidden();

  await win.evaluate(() => localStorage.setItem('idx-chart.drawings.v1', '{}'));

  // Open the Journal tab; the active IDR book is selected by default and holds the closed REGB trade.
  await win.getByRole('tab', { name: 'Journal' }).click();
  await expect(win.locator('#tab-journal')).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByTestId('journal-tab')).toBeVisible();
  await expect(win.getByTestId('journal-trades-table')).toBeVisible();
  await expect(win.getByTestId('journal-kpis')).toBeVisible();

  const activeIdr = (await journalBooks()).find(b => b.status === 'active' && b.currency === 'IDR');
  expect(activeIdr).toBeTruthy();
  await expect(win.getByTestId('journal-book-select')).toHaveValue(activeIdr!.id);

  const netCard = win.getByTestId('journal-kpi-net');
  await expect(netCard).toBeVisible();
  await expect(netCard.locator('.journal-kpi-value')).not.toHaveText('—');

  const row = win.getByTestId('journal-trade-row').filter({ hasText: 'REGB' }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(win.getByTestId('journal-detail')).toBeVisible();

  // The trade's chart at the buy and at the sell.
  await expect(win.getByTestId('journal-snippet-entry').locator('canvas').first()).toBeVisible();
  await expect(win.getByTestId('journal-snippet-exit').locator('canvas').first()).toBeVisible();
  await expect(win.getByTestId('journal-snippet-entry')).toHaveAttribute('data-drawings', '1');
  await expect(win.getByTestId('journal-snippet-exit')).toHaveAttribute('data-drawings', '1');
  await expect(win.getByTestId('journal-snippets')).toContainText('Your drawings as you had them at the buy.');
  await expect(win.getByTestId('journal-snippet-after')).toHaveText('No trading days after the sell yet.');

  // Fill the review form: setup, thesis, notes, tag, mistake, emotion, confidence, plan, grade, status.
  await win.getByTestId('journal-setup').fill('Breakout');
  await win.getByTestId('journal-thesis').fill('Momentum breakout above resistance');
  await win.getByTestId('journal-notes').fill('Entered on volume, exited per plan');

  const tagsInput = win.getByTestId('journal-tags-input');
  await tagsInput.fill('momentum');
  await tagsInput.press('Enter');
  await expect(win.getByTestId('journal-tags')).toContainText('momentum');

  const mistake = win.getByTestId('journal-mistake-chased-entry');
  await mistake.click();
  await expect(mistake).toHaveAttribute('aria-pressed', 'true');
  const emotion = win.getByTestId('journal-emotion-calm');
  await emotion.click();
  await expect(emotion).toHaveAttribute('aria-pressed', 'true');

  await win.getByTestId('journal-confidence').getByRole('button', { name: '4', exact: true }).click();
  await win.getByTestId('journal-followed-plan').getByRole('button', { name: 'Yes', exact: true }).click();
  await win.getByTestId('journal-process-grade').getByRole('button', { name: 'B', exact: true }).click();
  await win.getByTestId('journal-review-status').getByRole('button', { name: 'Reviewed', exact: true }).click();

  await win.getByTestId('journal-save').click();
  await expect(win.getByTestId('journal-saved')).toBeVisible();
  await expect(row).toContainText('Breakout');
  await expect(row).toContainText('Reviewed');

  // Reload the window: the review must survive in SQLite and the Journal defaults to the active IDR book.
  await win.reload();
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');

  await win.getByRole('tab', { name: 'Journal' }).click();
  await expect(win.getByTestId('journal-tab')).toBeVisible();
  await expect(win.getByTestId('journal-trades-table')).toBeVisible();
  await expect(win.getByTestId('journal-book-select')).toHaveValue(activeIdr!.id);

  const persistedRow = win.getByTestId('journal-trade-row').filter({ hasText: 'REGB' }).first();
  await expect(persistedRow).toBeVisible();
  await persistedRow.click();
  await expect(win.getByTestId('journal-detail')).toBeVisible();

  await expect(win.getByTestId('journal-setup')).toHaveValue('Breakout');
  await expect(win.getByTestId('journal-thesis')).toHaveValue('Momentum breakout above resistance');
  await expect(win.getByTestId('journal-notes')).toHaveValue('Entered on volume, exited per plan');
  await expect(win.getByTestId('journal-tags')).toContainText('momentum');
  await expect(win.getByTestId('journal-mistake-chased-entry')).toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByTestId('journal-emotion-calm')).toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByTestId('journal-confidence').getByRole('button', { name: '4', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByTestId('journal-followed-plan').getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByTestId('journal-process-grade').getByRole('button', { name: 'B', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByTestId('journal-review-status').getByRole('button', { name: 'Reviewed', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(persistedRow).toContainText('Breakout');
  await expect(persistedRow).toContainText('Reviewed');

  // "Open chart" leaves the Journal and returns to the Chart tab with REGB loaded.
  await win.getByTestId('journal-open-chart').click();
  await expect(win.locator('#tab-chart')).toHaveAttribute('aria-selected', 'true');
  await expect(win.locator('#panel-chart')).toBeVisible();
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
  expectNoRendererErrors();
});

test('archives the IDR book, shows the new empty book and the archived book read-only', async () => {
  // After the reload the paper order panel starts closed; open it and archive the active IDR book.
  const toggle = win.getByTestId('toggle-paper-trading');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(win.getByTestId('paper-order-panel')).toBeVisible();

  await win.getByTestId('paper-account-settings').click();
  await expect(win.getByTestId('paper-settings-pop')).toBeVisible();
  await win.getByTestId('paper-reset-confirm').click();
  await expect(win.getByTestId('paper-settings-pop')).toBeHidden();

  await expect.poll(
    async () => (await journalBooks()).some(b => b.currency === 'IDR' && b.status === 'archived'),
    { timeout: 10_000 },
  ).toBe(true);
  const books = await journalBooks();
  const archivedIdr = books.find(b => b.currency === 'IDR' && b.status === 'archived');
  const activeIdr = books.find(b => b.currency === 'IDR' && b.status === 'active');
  expect(archivedIdr).toBeTruthy();
  expect(activeIdr).toBeTruthy();
  expect(archivedIdr!.id).not.toBe(activeIdr!.id);

  await win.getByRole('tab', { name: 'Journal' }).click();
  await expect(win.getByTestId('journal-tab')).toBeVisible();
  const select = win.getByTestId('journal-book-select');
  await expect(select).toBeEnabled();
  await expect(select.locator('optgroup[label="Archived"]')).toBeAttached();
  await expect(select.locator(`option[value="${archivedIdr!.id}"]`)).toHaveText(/\(archived\)/);

  // The new active IDR book has no closed trades: empty state and zero-sample KPIs.
  await select.selectOption(activeIdr!.id);
  await expect(win.getByTestId('journal-trades-empty')).toBeVisible();
  await expect(win.getByTestId('journal-trade-row')).toHaveCount(0);
  await expect(win.getByTestId('journal-kpi-winrate').locator('.journal-kpi-value')).toHaveText('—');
  await expect(win.getByTestId('journal-kpi-equity')).toContainText('n = 0');

  // The archived book still lists the REGB trade, but its review drawer is read-only.
  await select.selectOption(archivedIdr!.id);
  const archivedRow = win.getByTestId('journal-trade-row').filter({ hasText: 'REGB' }).first();
  await expect(archivedRow).toBeVisible();
  await archivedRow.click();
  await expect(win.getByTestId('journal-detail')).toBeVisible();
  await expect(win.getByTestId('journal-readonly')).toBeVisible();
  await expect(win.getByTestId('journal-readonly')).toContainText('Archived book is read-only');
  await expect(win.getByTestId('journal-save')).toBeDisabled();
  await expect(win.getByTestId('journal-setup')).toBeDisabled();
  await expect(win.getByTestId('journal-thesis')).toBeDisabled();
  await expect(win.getByTestId('journal-notes')).toBeDisabled();
  await expect(win.getByTestId('journal-tags-input')).toBeDisabled();
  await expect(win.getByTestId('journal-mistake-chased-entry')).toBeDisabled();
  await expect(win.getByTestId('journal-emotion-calm')).toBeDisabled();
  await expect(win.getByTestId('journal-confidence').getByRole('button', { name: '4', exact: true })).toBeDisabled();
  await expect(win.getByTestId('journal-followed-plan').getByRole('button', { name: 'Yes', exact: true })).toBeDisabled();
  await expect(win.getByTestId('journal-process-grade').getByRole('button', { name: 'B', exact: true })).toBeDisabled();
  await expect(win.getByTestId('journal-review-status').getByRole('button', { name: 'Reviewed', exact: true })).toBeDisabled();
  // The persisted review is still visible on the read-only trade.
  await expect(win.getByTestId('journal-setup')).toHaveValue('Breakout');
  await expect(win.getByTestId('journal-thesis')).toHaveValue('Momentum breakout above resistance');
  await expect(win.getByTestId('journal-notes')).toHaveValue('Entered on volume, exited per plan');
  await expect(win.getByTestId('journal-tags')).toContainText('momentum');
  expectNoRendererErrors();
});
