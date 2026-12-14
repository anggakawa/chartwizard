// The multi-chart smoke test: four panes, a code in each, a crosshair that follows across them, and the saved layout after a restart.
// It has its own seeded folder and app, so the layout it saves never reaches app.spec.ts (`workers: 1` runs the files one after another).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

test.skip(!!process.env.IDX_CHART_EXE, 'packaged builds trust only the production key, so they run as Free');

let userData: string;
let app: ElectronApplication | undefined;
/** The windows' console messages and page errors, printed when the test fails. */
const consoleLines: string[] = [];

/** The code opened in each pane and its seeded bar count: LIVB has a live bar today on top of RWLK's 2,700 dates. */
const PANES: [code: string, candles: string][] = [['RWLK', '2700'], ['LIVB', '2701'], ['SEC1', '2700'], ['REGB', '102']];

async function launch(): Promise<Page> {
  app = await electron.launch({ args: ['.'], env: smokeEnv(userData) });
  const win = await app.firstWindow();
  win.on('console', m => consoleLines.push(`[${m.type()}] ${m.text()}`));
  win.on('pageerror', e => consoleLines.push(`[pageerror] ${e.message}`));
  return win;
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
    // Also when close fails. The worker may hold the DB files briefly after close.
    if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('four charts: a code in each, a synced crosshair, and the layout restored on relaunch', async () => {
  let win = await launch();
  // The layout sits in one toolbar menu, with the sync options.
  await win.getByTestId('open-layout').click();
  await win.getByRole('group', { name: 'Layout' }).getByRole('button', { name: '4 charts' }).click();
  await win.keyboard.press('Escape');
  let panes = win.getByTestId('chart-pane');
  await expect(panes).toHaveCount(4);

  // The seed stores no bars for the default tickers BBCA, BBRI and BMRI: each pane that is not the active one says so itself.
  for (const [i, code] of ['BBCA', 'BBRI', 'BMRI'].entries()) {
    await expect(panes.nth(i + 1).getByTestId('pane-notice')).toContainText(`No bars stored for ${code}`);
  }
  await expect(panes.nth(0).getByTestId('pane-notice')).toHaveCount(0);

  const search = win.getByTestId('ticker-search');
  for (const [i, [code, candles]] of PANES.entries()) {
    // The click lands on the chart, clear of the reset button at the pane's bottom right.
    await panes.nth(i).click({ position: { x: 100, y: 120 } });
    await expect(panes.nth(i)).toHaveAttribute('data-active', 'true');
    await search.fill(code);
    await search.press('Enter');
    await expect(panes.nth(i).getByTestId('chart')).toHaveAttribute('data-candles', candles);
    // The panes before this one keep what they loaded.
    for (const [j, [, earlier]] of PANES.slice(0, i).entries()) {
      await expect(panes.nth(j).getByTestId('chart')).toHaveAttribute('data-candles', earlier);
    }
  }

  // The mouse still rests inside pane 3 from the last click, so move it off every chart first. With no crosshair, each legend shows
  // its last bar: LIVB's is today's live bar (2,701 bars) and RWLK's an older date (2,700), so the two start out different.
  const legendDate = (i: number) => panes.nth(i).getByTestId('legend-date').textContent();
  const datesMatch = async () => {
    const [first, second] = [await legendDate(0), await legendDate(1)];
    return Boolean(first) && first === second;
  };
  await win.mouse.move(2, 2);
  await expect.poll(datesMatch).toBe(false);
  // A real mouse move over pane 0 then sets pane 1's crosshair to the same date. LIVB is seeded on RWLK's dates.
  const box = await panes.nth(0).getByTestId('chart').boundingBox();
  expect(box).not.toBeNull();
  await win.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect.poll(datesMatch).toBe(true);

  // The layout and each pane's code are saved in the user-data folder, so a relaunch on it restores them.
  await app!.close();
  win = await launch();
  panes = win.getByTestId('chart-pane');
  await expect(panes).toHaveCount(4);
  await expect(panes.nth(3)).toHaveAttribute('data-active', 'true');
  for (const [i, [, candles]] of PANES.entries()) {
    await expect(panes.nth(i).getByTestId('chart')).toHaveAttribute('data-candles', candles);
  }
});
