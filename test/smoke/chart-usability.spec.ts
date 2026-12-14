// The chart usability smoke test: indicator settings on add and on double-click, their live preview, focus mode and the
// price-axis wheel. It has its own seeded folder and app, so what it saves never reaches the other smoke files.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

test.skip(!!process.env.IDX_CHART_EXE, 'packaged builds trust only the production key, so they run as Free');

let userData: string;
let app: ElectronApplication | undefined;
let win: Page;
/** The windows' console messages and page errors, printed when the test fails. */
const consoleLines: string[] = [];

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: true });
  app = await electron.launch({ args: ['.'], env: smokeEnv(userData) });
  win = await app.firstWindow();
  win.on('console', m => consoleLines.push(`[${m.type()}] ${m.text()}`));
  win.on('pageerror', e => consoleLines.push(`[pageerror] ${e.message}`));
  const search = win.getByTestId('ticker-search');
  await search.fill('REGB');
  await search.press('Enter');
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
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

test('a new profile draws every pattern in full (Show all); Focus is a choice', async () => {
  await expect(win.getByRole('button', { name: 'Show all', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => Number(await win.getByTestId('chart').getAttribute('data-overlays-drawn'))).toBeGreaterThan(0);
});

test('adding an indicator opens its settings over the picker, and OK returns to the picker', async () => {
  await win.getByTestId('open-indicators').click();
  await win.getByTestId('indicators-dialog').getByTitle('Add Stochastic to the chart', { exact: true }).click();
  await expect(win.getByRole('dialog', { name: 'Stochastic' })).toBeVisible();
  await win.getByRole('button', { name: 'OK', exact: true }).click();   // exact: "Broker summary" holds "ok"
  await expect(win.getByTestId('indicators-dialog')).toBeVisible();
  await win.keyboard.press('Escape');                                    // close the picker for the next test
  await expect(win.getByTestId('indicators-dialog')).toBeHidden();
});

test('double-clicking an indicator label opens its settings', async () => {
  await win.getByTestId('legend-indicator').filter({ hasText: 'RSI 14 close' }).locator('.ind-label').dblclick();
  await expect(win.getByRole('dialog', { name: 'Relative Strength Index' })).toBeVisible();
  await win.getByRole('button', { name: 'Cancel' }).click();
});

test('settings preview live, Escape over the picker reverts and closes only the settings', async () => {
  await win.getByTestId('open-indicators').click();
  await win.getByTestId('indicators-dialog').getByTitle('Add Stochastic to the chart', { exact: true }).click();
  const box = win.getByRole('dialog', { name: 'Stochastic' }).getByRole('textbox').first();
  await box.fill('5');
  const label = win.getByTestId('legend-indicator').last().locator('.ind-label');
  await expect(label).toHaveText('Stoch 5 1 3');
  await win.keyboard.press('Escape');
  await expect(label).toHaveText('Stoch 14 1 3');
  await expect(win.getByTestId('indicators-dialog')).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(win.getByTestId('indicators-dialog')).toBeHidden();
});

test('focus mode: hovering a pattern row draws it, leaving it hides it again; the choice survives a reload', async () => {
  const chart = win.getByTestId('chart');
  await win.getByRole('button', { name: 'Focus', exact: true }).click();
  await expect.poll(async () => Number(await chart.getAttribute('data-overlays-drawn'))).toBe(0);
  await win.getByTestId('pattern-list').getByRole('button').first().hover();
  await expect.poll(async () => Number(await chart.getAttribute('data-overlays-drawn'))).toBeGreaterThan(0);
  await chart.hover({ position: { x: 20, y: 20 } });
  await expect.poll(async () => Number(await chart.getAttribute('data-overlays-drawn'))).toBe(0);
  await win.reload();
  await expect(win.getByRole('button', { name: 'Focus', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await win.getByRole('button', { name: 'Show all', exact: true }).click();
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
});

test('the wheel over the price axis narrows the price range', async () => {
  const chart = win.getByTestId('chart');
  const box = (await chart.boundingBox())!;
  const span = async () => {
    const [a, b] = ((await chart.getAttribute('data-price-range')) ?? '0:0').split(':').map(Number);
    return b - a;
  };
  await win.mouse.move(box.x + box.width - 20, box.y + 100);
  await win.mouse.wheel(0, -100);
  await expect.poll(span).toBeGreaterThan(0);
  const first = await span();
  await win.mouse.wheel(0, -100);
  await expect.poll(span).toBeLessThan(first);
});

test('an indicator with no inputs takes the keyboard too: Enter confirms its settings instead of adding another copy', async () => {
  await win.getByTestId('open-indicators').click();
  await win.getByRole('searchbox', { name: 'Search indicators' }).fill('obv');
  await win.keyboard.press('Enter');
  await expect(win.getByRole('dialog', { name: 'On Balance Volume' })).toBeVisible();
  await expect(win.getByRole('dialog', { name: 'On Balance Volume' }).getByRole('button', { name: 'OK' })).toBeFocused();
  await win.keyboard.press('Enter');
  await expect(win.getByRole('dialog', { name: 'On Balance Volume' })).toBeHidden();
  await expect(win.getByTestId('legend-indicator').filter({ hasText: 'OBV' })).toHaveCount(1);
  await win.keyboard.press('Escape');
  await expect(win.getByTestId('indicators-dialog')).toBeHidden();
});

/** Points in the price pane, as fractions of the chart element's box: earlier tests add indicator panes, so the price pane is only its top third or so. */
async function chartPoint(fx: number, fy: number) {
  const box = (await win.getByTestId('chart').boundingBox())!;
  return [box.x + box.width * fx, box.y + box.height * fy] as const;
}
const renders = async () => Number(await win.getByTestId('chart').getAttribute('data-renders'));
const savedDrawings = (code = 'REGB') => win.evaluate(c => JSON.parse(localStorage.getItem('idx-chart.drawings.v1') ?? '{}')[c]?.length ?? 0, code);
/** Picks a drawing tool from its group's flyout on the left rail, as a user reaches a tool the group's button does not show. */
const pickTool = async (group: string, name: string) => {
  await win.getByRole('button', { name: `${group} tools` }).click();
  await win.getByRole('menuitemradio', { name }).click();
};
/** What the chart is placing: `<tool> <bar>@<price> …` with the cursor last, or '' when nothing is being placed. */
const preview = async () => (await win.getByTestId('chart').getAttribute('data-preview')) ?? '';

test('placing a trend-based fib extension re-renders the chart only a few times, and the drawing is saved', async () => {
  const before = await savedDrawings();
  await pickTool('Fibonacci', 'Trend-based fib extension');
  const start = await renders();
  const [a, b, c] = [await chartPoint(0.2, 0.3), await chartPoint(0.45, 0.06), await chartPoint(0.65, 0.2)];
  await win.mouse.click(...a);
  await win.mouse.move(...b, { steps: 10 });
  await win.mouse.click(...b);
  await win.mouse.move(...c, { steps: 10 });
  await win.mouse.click(...c);
  await expect.poll(savedDrawings).toBe(before + 1);
  expect((await renders()) - start).toBeLessThanOrEqual(5);
  await win.reload();
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
  await expect(win.getByRole('button', { name: 'Remove all drawings' })).toBeEnabled();
});

test('Escape while placing drops the preview at once; the next click starts afresh', async () => {
  const before = await savedDrawings();
  await pickTool('Fibonacci', 'Trend-based fib extension');
  await win.mouse.click(...(await chartPoint(0.2, 0.3)));
  await win.mouse.move(...(await chartPoint(0.4, 0.15)), { steps: 5 });
  await expect.poll(preview).toMatch(/^fibext /);
  await win.keyboard.press('Escape');
  expect(await preview()).toBe('');
  await win.mouse.click(...(await chartPoint(0.3, 0.25)));                // the tool is still on: a fresh drawing, one point and the cursor
  expect((await preview()).split(' ')).toHaveLength(3);
  await win.keyboard.press('Escape');
  await win.keyboard.press('Escape');                                    // the second puts the cursor back
  expect(await savedDrawings()).toBe(before);
});

test('a new ticker while placing drops the half-placed drawing: nothing reaches the new chart', async () => {
  const before = await savedDrawings();
  await pickTool('Fibonacci', 'Trend-based fib extension');
  await win.mouse.click(...(await chartPoint(0.2, 0.3)));
  await win.mouse.click(...(await chartPoint(0.5, 0.1)));                // two of three points placed
  const search = win.getByTestId('ticker-search');
  await search.fill('RWLK');
  await search.press('Enter');
  await expect(win.getByTestId('chart')).not.toHaveAttribute('data-candles', '102');
  await search.blur();                                                   // the chart ignores keys typed into the search box
  expect(await preview()).toBe('');
  // A click on the new chart starts a new drawing rather than finishing the old one there.
  await win.mouse.click(...(await chartPoint(0.6, 0.2)));
  expect((await preview()).split(' ')).toHaveLength(3);
  expect(await savedDrawings('RWLK')).toBe(0);
  await win.keyboard.press('Escape');
  await win.keyboard.press('Escape');
  await search.fill('REGB');
  await search.press('Enter');
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
  expect(await savedDrawings()).toBe(before);
});

test('picking another tool while placing drops the half-placed drawing', async () => {
  await pickTool('Fibonacci', 'Trend-based fib extension');
  await win.mouse.click(...(await chartPoint(0.2, 0.3)));
  await expect.poll(preview).toMatch(/^fibext /);
  await win.getByRole('button', { name: 'Trend line' }).click();
  expect(await preview()).toBe('');
  await win.keyboard.press('Escape');                                    // put the cursor back for the next test
});

test('the preview follows the mouse in the same event, not a frame later', async () => {
  await pickTool('Fibonacci', 'Trend-based fib extension');
  await win.mouse.click(...(await chartPoint(0.2, 0.3)));
  const [x, y] = await chartPoint(0.5, 0.15);
  const [was, now] = await win.evaluate(([cx, cy]) => {
    const el = document.querySelector<HTMLElement>('[data-testid="chart"]')!;
    const was = el.dataset.preview;
    window.dispatchEvent(new MouseEvent('mousemove', { clientX: cx, clientY: cy }));
    return [was, el.dataset.preview];
  }, [x, y]);
  expect(now).not.toBe(was);
  await win.keyboard.press('Escape');
  await win.keyboard.press('Escape');
});

test('an indicator with a pane of its own shows its row at that pane; the fold hides only the top-left rows', async () => {
  // RSI has its own pane: its row sits there, below the top-left legend, not over the candles.
  const rsi = win.getByTestId('legend-pane').filter({ hasText: 'RSI 14 close' });
  await expect(rsi).toHaveCount(1);
  const [top, inPane] = [await win.getByTestId('legend').boundingBox(), await rsi.boundingBox()];
  expect(inPane!.y).toBeGreaterThan(top!.y + top!.height + 100);
  // A moving average is drawn over the candles, so its row stays top-left, where the fold can put it away.
  await win.getByTestId('open-indicators').click();
  await win.getByTestId('indicators-dialog').getByTitle('Add Moving Average to the chart', { exact: true }).click();
  await win.getByRole('button', { name: 'OK', exact: true }).click();
  await win.keyboard.press('Escape');
  const ma = win.getByTestId('legend').getByTestId('legend-indicator').filter({ hasText: /^MA/ });
  await expect(ma).toHaveCount(1);
  const fold = win.getByTestId('legend-fold');
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(fold).toContainText('1 indicator');
  await expect(ma).toHaveCount(0);
  await expect(rsi).toBeVisible();
  await fold.click();
  await expect(ma).toHaveCount(1);
});

test('Alt+A hides the pattern drawings but the one hovered in the list, and brings back the mode they were in', async () => {
  const chart = win.getByTestId('chart');
  const drawn = async () => Number(await chart.getAttribute('data-overlays-drawn'));
  await win.getByRole('button', { name: 'Show all', exact: true }).click();
  await expect.poll(drawn).toBeGreaterThan(0);
  await chart.hover({ position: { x: 200, y: 200 } });
  await win.keyboard.press('Alt+A');
  await expect(win.getByRole('button', { name: 'Off', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(drawn).toBe(0);
  await win.getByTestId('pattern-list').getByRole('button').first().hover();
  await expect.poll(drawn).toBeGreaterThan(0);
  await chart.hover({ position: { x: 200, y: 200 } });
  await expect.poll(drawn).toBe(0);
  await win.keyboard.press('Alt+A');
  await expect(win.getByRole('button', { name: 'Show all', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(drawn).toBeGreaterThan(0);
});

test('the Auto-detect switch counts the listed patterns, turns the drawings off and on, and its menu sets how they are drawn', async () => {
  const chart = win.getByTestId('chart');
  const drawn = async () => Number(await chart.getAttribute('data-overlays-drawn'));
  const sw = win.getByTestId('auto-detect');
  const listed = await win.getByTestId('pattern-list').getByRole('button').count();
  await expect(win.getByTestId('auto-detect-count')).toHaveText(String(listed));
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await expect.poll(drawn).toBe(0);
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await expect.poll(drawn).toBeGreaterThan(0);
  await win.getByTestId('open-filters').click();
  await win.getByRole('group', { name: 'Draw detected patterns' }).getByRole('button', { name: 'Focus' }).click();
  await expect(win.getByRole('group', { name: 'Pattern drawing' }).getByRole('button', { name: 'Focus' })).toHaveAttribute('aria-pressed', 'true');
  await win.keyboard.press('Escape');
  await expect(win.getByTestId('filters-popover')).toHaveCount(0);
  await win.getByRole('group', { name: 'Pattern drawing' }).getByRole('button', { name: 'Show all' }).click();
});

test('the pattern list opens sorted near price, saying how far each one is; Newest drops the distance', async () => {
  const list = win.getByTestId('pattern-list');
  await expect(win.getByRole('button', { name: 'Near price', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(list.getByTestId('pattern-away').first()).toHaveText(/ · (At price|\d+\.\d% away)/);
  await win.getByRole('button', { name: 'Newest', exact: true }).click();
  await expect(list.getByTestId('pattern-away')).toHaveCount(0);
  await win.getByRole('button', { name: 'Near price', exact: true }).click();
  await expect(list.getByTestId('pattern-away').first()).toBeVisible();
});

test('a stock added to the watchlist shows its last price and change, and the row opens its chart', async () => {
  const watchlist = win.getByTestId('watchlist');
  await win.getByRole('button', { name: 'Add REGB to the watchlist' }).click();
  const quote = watchlist.getByTestId('watch-quote');
  await expect(quote).toHaveCount(1);
  await expect(quote).toContainText(/^[\d,.]+[+−]?[\d.]+%$|^[\d,.]+—$/);
  await expect(watchlist.locator('.watch-open')).toHaveAttribute('title', /^REGB [\d,.]+.*of \d{4}-\d\d-\d\d$/);
  await watchlist.locator('.watch-open').click();
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
  await watchlist.getByRole('button', { name: 'Remove REGB' }).click();
  await expect(quote).toHaveCount(0);
});

test('a tool group shows the tool last used in it, picked from its flyout or by shortcut, and the flyout closes on Escape', async () => {
  const rail = win.getByTestId('draw-toolbar');
  await pickTool('Lines', 'Horizontal ray');
  await expect(win.getByTestId('draw-flyout')).toHaveCount(0);
  await expect(rail.getByRole('button', { name: 'Horizontal ray', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(rail.getByRole('button', { name: 'Trend line', exact: true })).toHaveCount(0);
  await win.keyboard.press('Escape');
  await expect(rail.getByRole('button', { name: 'Horizontal ray', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await win.getByTestId('chart').hover({ position: { x: 200, y: 200 } });
  await win.keyboard.press('Alt+T');
  await expect(rail.getByRole('button', { name: 'Trend line', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await win.keyboard.press('Escape');
  await win.getByRole('button', { name: 'Lines tools' }).click();
  await expect(win.getByRole('menuitemradio')).toHaveCount(5);
  await win.keyboard.press('Escape');
  await expect(win.getByTestId('draw-flyout')).toHaveCount(0);
});

test('hovering a detected pattern on the chart shows its card, which goes when the mouse leaves it', async () => {
  const chart = win.getByTestId('chart');
  await win.getByRole('group', { name: 'Pattern drawing' }).getByRole('button', { name: 'Show all' }).click();
  const box = (await chart.boundingBox())!;
  const card = win.getByTestId('hit-card');
  const frame = () => win.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  // Down a few columns of the price pane until the mouse lands on a pattern's drawing.
  let found = false;
  for (const fx of [0.5, 0.65, 0.35, 0.8, 0.2]) {
    for (let fy = 0.05; fy < 0.7 && !found; fy += 0.006) {
      await win.mouse.move(box.x + box.width * fx, box.y + box.height * fy);
      await frame();
      found = await card.isVisible();
    }
    if (found) break;
  }
  expect(found).toBe(true);
  await expect(card.locator('.hit-card-title')).not.toBeEmpty();
  await expect(card).toContainText(/score \d\.\d\d/);
  await win.mouse.move(box.x + 2, box.y + box.height - 2);
  await expect(card).toHaveCount(0);
});
