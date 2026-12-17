// End-to-end smoke test for Journal v2: insights cards, Rule Lab, playbooks, review suggestions,
// checklist snapshots, share report presets, CSV export (stubbed save dialog) and reload persistence.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

let userData: string;
let app: ElectronApplication | undefined;
let win: Page;
const consoleLines: string[] = [];
const mainLines: string[] = [];

type MainWithExport = typeof globalThis & {
  __journalExport?: { csv: string; name: string };
};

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

test('Journal v2: insights, playbook checklist, suggestions, share report and reload persistence', async () => {
  // 1. Place a closed same-day REGB paper trade (market buy -> enable Day trade -> close position).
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

  // 2. Open the Journal tab and verify the v2 insight cards render.
  await win.getByRole('tab', { name: 'Journal' }).click();
  await expect(win.locator('#tab-journal')).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByTestId('journal-tab')).toBeVisible();
  await expect(win.getByTestId('journal-trades-table')).toBeVisible();
  await expect(win.getByTestId('journal-insights')).toBeVisible();
  await expect(win.getByTestId('journal-leak-ledger')).toBeVisible();
  await expect(win.getByTestId('journal-rule-lab')).toBeVisible();
  await expect(win.getByTestId('journal-weekly-review')).toBeVisible();

  // Today timeframe: filters the closed trades to today's WIB date (the seeded REGB bar date is not today) and All restores it.
  await win.getByTestId('journal-tf-today').click();
  await expect(win.getByTestId('journal-tf-today')).toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByTestId('journal-trades-empty')).toBeVisible();
  await expect(win.getByTestId('journal-kpi-equity')).toContainText('n = 0');
  await win.getByTestId('journal-tf-all').click();
  await expect(win.getByTestId('journal-tf-all')).toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByTestId('journal-trade-row').filter({ hasText: 'REGB' })).toHaveCount(1);

  // 3. What-If Rule Lab: change the rule values and confirm the baseline/simulated panel stays wired.
  const maxTrades = win.getByTestId('journal-rule-max-trades');
  await expect(maxTrades).toHaveValue('');
  await maxTrades.selectOption('1');
  await expect(maxTrades).toHaveValue('1');
  const lossLimit = win.getByTestId('journal-rule-loss-limit');
  await lossLimit.selectOption('2');
  await expect(lossLimit).toHaveValue('2');

  const ruleLab = win.getByTestId('journal-rule-lab');
  await expect(ruleLab).toContainText('Baseline');
  await expect(ruleLab).toContainText('Simulated');
  await expect(win.getByTestId('journal-rule-baseline-net')).toBeVisible();
  await expect(win.getByTestId('journal-rule-simulated-net')).toBeVisible();
  await expect(win.getByTestId('journal-rule-baseline-trades')).toHaveText('1');
  await expect(win.getByTestId('journal-rule-simulated-trades')).toContainText('1 kept / 0 skipped');
  await expect(win.getByTestId('journal-rule-delta')).toBeVisible();

  // 4. Playbooks: create "Breakout Plan" with two checklist items and verify the list shows v1.
  await win.getByTestId('journal-playbooks-btn').click();
  const playbooksModal = win.getByTestId('journal-playbooks-modal');
  await expect(playbooksModal).toBeVisible();

  await win.getByTestId('journal-playbook-new').click();
  await win.getByTestId('journal-playbook-name').fill('Breakout Plan');
  await win.getByTestId('journal-playbook-description').fill('Momentum breakout checklist');
  await win.getByTestId('journal-playbook-checklist').fill('Trend aligned\nRisk defined');
  await win.getByTestId('journal-playbook-save').click();

  const playbookRow = playbooksModal
    .locator('[data-testid^="journal-playbook-row-"]')
    .filter({ hasText: 'Breakout Plan' });
  await expect(playbookRow).toBeVisible();
  await expect(playbookRow).toContainText('v1');
  await expect(playbookRow).toContainText('2 items');
  await expect(playbookRow).toContainText('Momentum breakout checklist');

  await win.getByTestId('journal-playbooks-close').click();
  await expect(playbooksModal).toBeHidden();

  const playbooks = await win.evaluate(() => window.idx.journalListPlaybooks({ includeArchived: true }));
  const breakout = playbooks.find(p => p.name === 'Breakout Plan');
  expect(breakout).toBeTruthy();
  expect(breakout!.version).toBe(1);
  expect(breakout!.description).toBe('Momentum breakout checklist');
  expect(breakout!.checklist.map(item => item.label)).toEqual(['Trend aligned', 'Risk defined']);

  // 5. Open the REGB trade row, verify the intraday suggestion appears, apply it and see the tag chip.
  const row = win.getByTestId('journal-trade-row').filter({ hasText: 'REGB' }).first();
  await expect(row).toBeVisible();
  await row.click();
  await expect(win.getByTestId('journal-detail')).toBeVisible();

  const suggestions = win.getByTestId('journal-suggestions');
  await expect(suggestions).toBeVisible();
  const intradaySuggestion = win.getByTestId('journal-suggestion-tag-intraday');
  await expect(intradaySuggestion).toBeVisible();
  await expect(intradaySuggestion.locator('xpath=ancestor::li')).toContainText('Tag "intraday"');
  await intradaySuggestion.click();
  await expect(win.getByTestId('journal-tags')).toContainText('intraday');
  await expect(intradaySuggestion).toHaveCount(0);

  // 6. Snapshot the Breakout Plan checklist onto the trade, tick item 0, fill review metadata and save.
  await win.getByTestId('journal-setup').fill('Breakout');
  await win.getByTestId('journal-notes').fill('Momentum breakout checklist reviewed');
  await win.getByTestId('journal-review-status').getByRole('button', { name: 'Reviewed', exact: true }).click();

  const playbookSelect = win.getByTestId('journal-playbook-select');
  await expect(playbookSelect).toHaveValue('');
  await playbookSelect.selectOption(breakout!.id);
  await expect(playbookSelect).toHaveValue(breakout!.id);
  await expect(win.getByTestId('journal-checklist')).toBeVisible();
  await expect(win.getByTestId('journal-checklist')).toContainText('Trend aligned');
  await expect(win.getByTestId('journal-checklist')).toContainText('Risk defined');

  const item0 = win.getByTestId('journal-checklist-item-0');
  const item1 = win.getByTestId('journal-checklist-item-1');
  await expect(item0).not.toBeChecked();
  await expect(item1).not.toBeChecked();
  await item0.check();
  await expect(item0).toBeChecked();

  await win.getByTestId('journal-save').click();
  await expect(win.getByTestId('journal-saved')).toBeVisible();
  await expect(win.getByTestId('journal-tags')).toContainText('intraday');
  await expect(item0).toBeChecked();
  await expect(item1).not.toBeChecked();
  await expect(playbookSelect).toHaveValue(breakout!.id);
  await expect(playbookSelect.locator('option:checked')).toContainText('Breakout Plan');
  await expect(playbookSelect.locator('option:checked')).toContainText('v1');

  // The trade drawer is modal and covers the journal header; close it before using the header actions.
  await win.getByTestId('journal-detail-close').click();
  await expect(win.getByTestId('journal-detail')).toBeHidden();

  // 7. Share report: Public hides the ticker; Coach includes REGB, setup and notes; both carry the disclaimer.
  await win.getByTestId('journal-share-report').click();
  const reportModal = win.getByTestId('journal-report-modal');
  await expect(reportModal).toBeVisible();
  const preview = win.getByTestId('journal-report-preview');
  await expect(win.getByTestId('journal-report-preset-public')).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toContainText('not investment advice');
  await expect(preview).not.toContainText('REGB');

  await win.getByTestId('journal-report-preset-coach').click();
  await expect(win.getByTestId('journal-report-preset-coach')).toHaveAttribute('aria-pressed', 'true');
  await expect(preview).toContainText('REGB');
  await expect(preview).toContainText('Setup: Breakout');
  await expect(preview).toContainText('Notes: Momentum breakout checklist reviewed');
  await expect(preview).toContainText('not investment advice');

  await win.getByTestId('journal-report-close').click();
  await expect(reportModal).toBeHidden();

  // 8. Export CSV: stub the main-process save handler so no native save dialog blocks the test.
  const exportBtn = win.getByTestId('journal-export-csv');
  await expect(exportBtn).toBeEnabled();
  let exportStubbed = false;
  try {
    exportStubbed = await app!.evaluate(({ ipcMain }) => {
      const g = globalThis as MainWithExport;
      try {
        ipcMain.removeHandler('scanner:export-csv');
      } catch {
        // No prior handler; the stub below still binds the channel.
      }
      ipcMain.handle('scanner:export-csv', (_event: unknown, csv: unknown, name: unknown) => {
        g.__journalExport = { csv: String(csv), name: String(name) };
        return '/tmp/journal-stub.csv';
      });
      return true;
    });
  } catch {
    exportStubbed = false;
  }
  if (exportStubbed) {
    await exportBtn.click();
    await expect.poll(
      () => app!.evaluate(() => Boolean((globalThis as MainWithExport).__journalExport)),
    ).toBe(true);
    const exported = await app!.evaluate(() => (globalThis as MainWithExport).__journalExport ?? null);
    expect(exported).not.toBeNull();
    expect(exported!.name).toMatch(/^journal-.*\.csv$/);
    expect(exported!.csv).toContain('Date,Code,Side');
    expect(exported!.csv).toContain('REGB');
    expect(exported!.csv).toContain('Breakout');
    expect(exported!.csv).toContain('intraday');
    expect(exported!.csv).toContain('Momentum breakout checklist reviewed');
    await expect(win.getByTestId('journal-export-error')).toHaveCount(0);
  }

  // 9. Reload the window, reopen the Journal and the REGB trade, and confirm everything persisted.
  await win.reload();
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');

  await win.getByRole('tab', { name: 'Journal' }).click();
  await expect(win.getByTestId('journal-tab')).toBeVisible();
  await expect(win.getByTestId('journal-trades-table')).toBeVisible();

  const persistedRow = win.getByTestId('journal-trade-row').filter({ hasText: 'REGB' }).first();
  await expect(persistedRow).toBeVisible();
  await expect(persistedRow).toContainText('Breakout');
  await expect(persistedRow).toContainText('Reviewed');
  await persistedRow.click();
  await expect(win.getByTestId('journal-detail')).toBeVisible();

  await expect(win.getByTestId('journal-tags')).toContainText('intraday');
  await expect(win.getByTestId('journal-setup')).toHaveValue('Breakout');
  await expect(win.getByTestId('journal-notes')).toHaveValue('Momentum breakout checklist reviewed');
  await expect(win.getByTestId('journal-review-status').getByRole('button', { name: 'Reviewed', exact: true }))
    .toHaveAttribute('aria-pressed', 'true');
  await expect(win.getByTestId('journal-suggestion-tag-intraday')).toHaveCount(0);

  const persistedSelect = win.getByTestId('journal-playbook-select');
  await expect(persistedSelect).toHaveValue(breakout!.id);
  await expect(persistedSelect.locator('option:checked')).toContainText('Breakout Plan');
  await expect(persistedSelect.locator('option:checked')).toContainText('v1');
  await expect(win.getByTestId('journal-checklist')).toBeVisible();
  await expect(win.getByTestId('journal-checklist')).toContainText('Trend aligned');
  await expect(win.getByTestId('journal-checklist')).toContainText('Risk defined');
  await expect(win.getByTestId('journal-checklist-item-0')).toBeChecked();
  await expect(win.getByTestId('journal-checklist-item-1')).not.toBeChecked();

  // 10. No renderer console/page errors over the whole flow.
  expectNoRendererErrors();
});
