// Dragging the chart up and down: a new chart fits its prices by itself, and a vertical drag must take over from that
// at once, with no zoom of the price axis first. It has its own seeded folder and app.
import { rmSync } from 'node:fs';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { seedSmokeUserData, smokeEnv } from './seed';

const exe = process.env.IDX_CHART_EXE;

let userData: string;
let app: ElectronApplication | undefined;
let win: Page;

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: false });
  app = await electron.launch(exe ? { executablePath: exe, args: [], env: smokeEnv(userData) } : { args: ['.'], env: smokeEnv(userData) });
  win = await app.firstWindow();
  const search = win.getByTestId('ticker-search');
  await search.fill('REGB');
  await search.press('Enter');
  await expect(win.getByTestId('chart')).toHaveAttribute('data-candles', '102');
});

test.afterAll(async () => {
  try {
    await app?.close();
  } finally {
    if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

const priceRange = async () => {
  const v = await win.getByTestId('chart').getAttribute('data-price-range');
  return v === null ? null : v.split(':').map(Number);
};

/** Presses at a fraction of the chart, moves by `dx`, `dy` and lets go. */
async function drag(dx: number, dy: number) {
  const box = (await win.getByTestId('chart').boundingBox())!;
  const x = box.x + box.width * 0.5, y = box.y + box.height * 0.12;
  await win.mouse.move(x, y);
  await win.mouse.down();
  await win.mouse.move(x + dx, y + dy, { steps: 12 });
  await win.mouse.up();
}

test('a sideways drag keeps the prices fitted', async () => {
  await drag(-150, 12);
  expect(await priceRange()).toBeNull();
});

test('a new chart drags down and up without a price-axis zoom first', async () => {
  await drag(0, 120);
  const down = await priceRange();
  expect(down).not.toBeNull();
  await win.getByTestId('reset-view').click();                             // back to fitted prices
  await expect.poll(priceRange).toBeNull();
  await drag(0, -60);
  const up = await priceRange();
  expect(up).not.toBeNull();
  expect(up![0]).toBeLessThan(down![0]);
  expect(up![1] - up![0]).toBeCloseTo(down![1] - down![0], 1);             // moved, not zoomed
});
