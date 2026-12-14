// The Electron smoke test: the built app (or the packaged exe named by IDX_CHART_EXE) against a seeded user-data folder.
// The seed stores a fresh Pro token signed with the smoke test key (trusted by an unpackaged build only; a packaged exe runs as Free).
// EODHD_API_TOKEN is removed from the app's environment and no licence check is due, so nothing touches the network.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { SMOKE_LICENSE_KEY, hasAddonsPro, seedSmokeUserData, smokeEnv } from './seed';

const exe = process.env.IDX_CHART_EXE;
const electronBin = createRequire(import.meta.url)('electron') as string;

let userData: string;
let app: ElectronApplication;
/** The window's console messages and page errors, printed when a test fails. */
const consoleLines: string[] = [];

/** The test's environment plus the seeded folder, without the token. */
function env(): Record<string, string> {
  return smokeEnv(userData);
}

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: !exe && hasAddonsPro });
  app = await electron.launch(exe ? { executablePath: exe, args: [], env: env() } : { args: ['.'], env: env() });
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

test('opens a seeded ticker offline and shows candles with a pattern overlay', async () => {
  const win = await app.firstWindow();
  await expect(win.getByTestId('footer-note')).toHaveText('Personal research tool — not investment advice.');
  await expect(win.getByTestId('banner')).toHaveText('Add your EODHD API token in Settings to download data.');
  const search = win.getByTestId('ticker-search');
  await search.fill('REGB');
  await search.press('Enter');
  const chart = win.getByTestId('chart');
  await expect(chart).toHaveAttribute('data-candles', '102');
  await expect.poll(async () => Number(await chart.getAttribute('data-overlays'))).toBeGreaterThan(0);   // focus mode: dots
  await win.getByRole('group', { name: 'Pattern drawing' }).getByRole('button', { name: 'All', exact: true }).click();
  await expect.poll(async () => Number(await chart.getAttribute('data-overlays-drawn'))).toBeGreaterThan(0);
  await win.getByRole('button', { name: 'Focus', exact: true }).click();
  await expect(win.getByTestId('pattern-list')).toContainText('Double bottom');
});

test('a 2,700-bar chart loads in under a second', async () => {
  const win = await app.firstWindow();
  const { ms, bars } = await win.evaluate(async () => {
    const t0 = performance.now();
    const p = await window.idx.loadChart({ code: 'RWLK', tf: 'D', adjusted: true });
    return { ms: performance.now() - t0, bars: p.bars.length };
  });
  expect(bars).toBe(2700);
  expect(ms).toBeLessThan(1000);
});

test('Settings → About shows the third-party notices', async () => {
  const win = await app.firstWindow();
  const chart = win.getByTestId('chart');
  // '102' after the first test; wait here, so a failure there does not cascade into this one on a fresh app.
  await expect(chart).toHaveAttribute('data-candles', '102');
  await win.getByRole('tab', { name: 'Settings' }).click();
  await expect(win.getByRole('combobox', { name: 'Data provider' })).toHaveValue('eodhd');
  await expect(win.getByLabel('EODHD API token')).toBeVisible();
  await expect(win.getByText('No EODHD token saved.')).toBeVisible();
  await expect(win.getByTestId('notices')).toContainText('TradingView Lightweight Charts');
  if (!exe && hasAddonsPro) {
    await expect(win.getByTestId('license-state')).toHaveText(/^Pro \(yearly\) until/);
    // The stored key reads back through safeStorage, for copying to a second PC.
    await expect(win.getByTestId('license-key')).toHaveText(SMOKE_LICENSE_KEY);
  }
  await win.getByRole('tab', { name: 'Chart' }).click();
  // A hidden tab measures 0×0, so autoSize may have shrunk the chart meanwhile: shown again, it must render at full size.
  await expect(chart).toHaveAttribute('data-candles', '102');
  await expect.poll(async () => {
    const box = await chart.boundingBox();
    return box !== null && box.width > 0 && box.height > 0;
  }).toBe(true);
  // The element keeps its CSS size either way; a chart stuck at 0×0 shows in its canvases (all 0 while the tab is hidden).
  const largestCanvasSide = () => chart.locator('canvas').evaluateAll(cs =>
    Math.max(0, ...cs.map(c => Math.min(c.getBoundingClientRect().width, c.getBoundingClientRect().height))));
  await expect.poll(largestCanvasSide).toBeGreaterThan(0);
});

test('Settings → Updates reflects whether this is the installed app', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Settings' }).click();
  if (exe === undefined) {
    await expect(win.getByTestId('update-text')).toHaveText('Updates work only in the installed app.');
    await expect(win.getByTestId('update-check')).toBeDisabled();
  } else {
    // A packaged exe is an installed app, so createUpdater ran. The smoke seed turns auto-update off, so it sits idle and Check now works.
    await expect(win.getByTestId('update-text')).toHaveText('Not checked yet.');
    await expect(win.getByTestId('update-check')).toBeEnabled();
  }
  await win.getByRole('tab', { name: 'Chart' }).click();
  await expect(win.getByTestId('update-prompt')).toHaveCount(0);
});

test('a second launch exits and leaves the first window running', async () => {
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn(exe ?? electronBin, exe ? [] : ['.'], { env: env(), stdio: 'ignore' });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('second instance did not exit'));
    }, 15_000);
    child.on('error', e => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('exit', c => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  expect(code).toBe(0);
  expect(app.windows()).toHaveLength(1);
  expect(await (await app.firstWindow()).title()).toBe('Chartwizard');
});

test('the Sectors tab shows a sector and opens a stock from its drill-down', async () => {
  test.skip(!!exe, 'packaged builds trust only the production key');
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Sectors' }).click();
  const rotation = win.getByTestId('sector-rotation');
  await expect(rotation.locator('tbody tr', { hasText: 'Energy' }).locator('.st-pill').first()).toHaveText(/^(Leading|Weakening|Lagging|Improving)$/);
  await expect(win.getByTestId('rrg').getByLabel('Energy')).toBeVisible();
  await win.getByRole('button', { name: 'Returns' }).click();
  const heatmap = win.getByTestId('sector-heatmap');
  await expect(heatmap).toContainText('Energy');
  await heatmap.locator('tbody tr', { hasText: 'Energy' }).click();
  const drill = win.getByTestId('sector-drilldown');
  await expect(drill).toContainText('SEC3');
  await drill.locator('tbody tr', { hasText: 'SEC3' }).click();
  await expect(win.getByRole('tab', { name: 'Chart' })).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '2700');
});

test('a live bar shows its label on the chart and its time in the status bar', async () => {
  test.skip(!!exe, 'packaged builds trust only the production key');
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Chart' }).click();
  const search = win.getByTestId('ticker-search');
  await search.fill('LIVB');
  await search.press('Enter');
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '2701');
  await expect(win.getByTestId('legend-live')).toContainText('WIB · 15-min delay');
  await expect(win.getByTestId('status-text')).toContainText(/Delayed quotes \d\d:\d\d WIB · 1 stock · /);
});

test('a ratio-vs-ratio rule filters the screener', async () => {
  test.skip(!!exe, 'packaged builds trust only the production key');
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Screener' }).click();
  const panel = win.locator('#panel-screener');
  await panel.getByRole('button', { name: 'Create screener' }).click();
  await panel.getByRole('button', { name: 'Add Ratio vs Ratio' }).click();   // Price > 1 × SMA 20
  const sec1 = panel.getByTestId('screener-table').locator('tbody tr', { hasText: 'SEC1' });   // closes rise every day
  await expect(sec1).toHaveCount(1);
  await panel.getByLabel('Comparison').last().selectOption('lt');
  await expect(sec1).toHaveCount(0);
});

test('deleting a rule leaves the next rule showing its own value', async () => {
  test.skip(!!exe, 'packaged builds trust only the production key');
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Screener' }).click();
  const panel = win.locator('#panel-screener');
  await panel.getByRole('button', { name: 'Create screener' }).click();
  await panel.getByRole('button', { name: 'Remove rule' }).click();   // the default liquidity rule
  await panel.getByRole('button', { name: 'Add Basic Rule' }).click();
  await panel.getByRole('button', { name: 'Add Basic Rule' }).click();
  await panel.getByLabel('Value').nth(0).fill('100');
  await panel.getByLabel('Value').nth(1).fill('200');
  await panel.getByRole('button', { name: 'Remove rule' }).first().click();
  await expect(panel.getByLabel('Value')).toHaveCount(1);
  await expect(panel.getByLabel('Value')).toHaveValue('200');
});

test('a scanner rule added from the Rules popover shows as a chip and filters the hits', async () => {
  test.skip(!!exe, 'packaged builds trust only the production key');
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Scanner' }).click();
  const panel = win.locator('#panel-scanner');
  const count = panel.getByTestId('scanner-count');
  await expect(count).toHaveText(/live hits/);
  const before = await count.textContent();
  await panel.getByRole('button', { name: 'Technical rules: Add rules' }).click();
  await panel.getByRole('button', { name: 'Add Ratio vs Ratio' }).click();   // Price > 1 × SMA 20
  await panel.getByLabel('Comparison').selectOption('lt');
  await win.keyboard.press('Escape');
  await expect(panel.getByRole('group', { name: 'Technical rules' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Technical rules: 1 rule' })).toBeVisible();
  await expect(count).not.toHaveText(before!);
  await panel.getByRole('button', { name: 'Remove rule: Price < SMA 20' }).click();
  await expect(count).toHaveText(before!);
  await expect(panel.getByRole('button', { name: 'Technical rules: Add rules' })).toBeVisible();
});

test('the Backtest tab shows the stats after its first build, and the Scanner a Record column', async () => {
  test.skip(!!exe, 'packaged builds trust only the production key');
  test.skip(!hasAddonsPro, 'needs the private add-on');
  test.setTimeout(180_000);   // the first build replays every seeded day of six stocks, four of them 2,700 bars long
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Backtest' }).click();
  await expect(win.getByTestId('backtest-coverage')).toHaveText(/^Backtest through \d{4}-\d\d-\d\d · \d+ stocks$/, { timeout: 170_000 });
  // REGB trades about Rp0.1M a day and RWLK about Rp1B, at or under the default Rp1 bn floor: with no floor every seeded stock counts.
  await win.locator('#panel-backtest').getByLabel('Min. avg. traded value (Rp bn)').fill('0');
  const table = win.getByTestId('backtest-table');
  await expect(table).toBeVisible();
  await expect(win.getByText("Entry at the next day's open. No fees or slippage. Delisted stocks are not included. Past results do not predict future ones.")).toBeVisible();
  const rows = table.locator('tbody tr');
  await expect.poll(() => rows.count()).toBeGreaterThan(0);
  await rows.first().click();
  const occurrences = win.getByTestId('backtest-occurrences');
  await expect(occurrences).toBeVisible();
  await expect(occurrences.locator('tbody tr').first()).toBeVisible();
  await win.screenshot({ path: 'test-results/backtest-tab.png', fullPage: true });
  // Exit rules: the same signals as trades, on the same filters.
  await win.getByRole('group', { name: 'Method' }).getByRole('button', { name: 'Exit rules' }).click();
  const strategy = win.getByTestId('strategy-table');
  await expect(strategy.locator('tbody tr.bt-total')).toContainText('All patterns');
  await expect(strategy.locator('thead th')).toContainText(['Trades', 'Profit factor', 'Expectancy']);
  await expect(win.getByRole('group', { name: 'Horizon' })).toHaveCount(0);
  await win.getByRole('group', { name: 'Stop' }).getByRole('button', { name: 'Percent' }).click();
  await win.getByLabel('Stop percent').fill('abc');
  await expect(win.getByLabel('Stop percent')).toHaveAttribute('aria-invalid', 'true');
  await win.getByLabel('Stop percent').fill('5');
  await expect(win.getByLabel('Stop percent')).toHaveAttribute('aria-invalid', 'false');
  // The new rule gives new numbers without a rebuild: some trades now end at the stop (the total row's Stop share, after its 3-wide label).
  await expect(strategy.locator('tbody tr.bt-total td').nth(10)).not.toHaveText('0%');
  await expect(strategy).not.toHaveClass(/bt-stale/);
  await expect(strategy.locator('tbody tr').nth(1)).toBeVisible();
  await strategy.locator('tbody tr').nth(1).click();
  await expect(win.getByTestId('strategy-trades').locator('tbody tr').first()).toBeVisible();
  await expect(win.locator('#panel-backtest footer')).toContainText('when a bar touches both, the stop is counted');
  await win.screenshot({ path: 'test-results/backtest-strategy.png', fullPage: true });
  await win.getByRole('group', { name: 'Method' }).getByRole('button', { name: 'Fixed horizon' }).click();
  await expect(win.getByTestId('backtest-table')).toBeVisible();
  await expect(win.getByRole('group', { name: 'Horizon' })).toBeVisible();

  await win.getByRole('tab', { name: 'Scanner' }).click();
  await expect(win.locator('#panel-scanner').getByRole('columnheader', { name: /^Record/ })).toBeVisible();
  await win.screenshot({ path: 'test-results/scanner-record.png', fullPage: true });
});

test('opening a hit from the scanner keeps the chart zoomed out and highlights the pattern for a moment', async () => {
  test.skip(!!exe, 'packaged builds trust only the production key');
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Scanner' }).click();
  await win.getByTestId('scanner-table').locator('tbody tr').first().click();
  await expect(win.getByRole('tab', { name: 'Chart' })).toHaveAttribute('aria-selected', 'true');
  const chart = win.getByTestId('chart');
  await expect(chart).toHaveAttribute('data-highlight', 'on');
  expect(Number(await chart.getAttribute('data-visible-bars'))).toBeGreaterThanOrEqual(150);   // the normal view, not ~11 bars
  // The first row is the newest hit, on the latest bar: its column is drawn at the right of the plot, not at its left edge.
  const width = (await chart.boundingBox())!.width;
  await expect.poll(async () => Number(await chart.getAttribute('data-highlight-x'))).toBeGreaterThan(width * 0.6);
  await expect(chart).toHaveAttribute('data-highlight', 'off', { timeout: 5000 });
});
