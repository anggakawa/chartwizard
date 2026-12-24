// The MCP smoke test: the built app with AI agent access turned on in Settings, and an MCP client talking to it through the stdio
// bridge as Claude Desktop would, the Electron binary run as plain Node on out/main/mcp-bridge.js. Seeded Pro, offline, as app.spec.ts.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { TOOLS } from '../../src/mcp/tools';
import { MESSAGES } from '../../src/mcp/wire';
import { PRESETS } from '../../src/renderer/screener/presets';
import { seedSmokeUserData, smokeEnv } from './seed';

const electronBin = createRequire(import.meta.url)('electron') as string;
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

let userData: string;
let app: ElectronApplication;
let client: Client | null = null;
/** Set once the last test has seen the app quit on its own, so afterAll does not close it again. */
let appExited = false;
/** The window's console messages and page errors, printed when a test fails. */
const consoleLines: string[] = [];

// The tests share one app and the second one ends it, so they run in order and stop at the first failure.
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: true });
  app = await electron.launch({ args: ['.'], env: smokeEnv(userData) });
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
    await client?.close();
    if (!appExited) await app?.close();
  } finally {
    // Also when close fails. The worker may hold the DB files briefly after close.
    if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

/** The text of a tool result's first text block. */
function textOf(r: CallToolResult): string {
  const block = r.content.find(c => c.type === 'text');
  return block?.type === 'text' ? block.text : '';
}

test('an MCP client reads the app through the stdio bridge while access is on', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Settings' }).click();
  const toggle = win.getByTestId('mcp-toggle');
  // The box is controlled: it shows the new state once the app has answered, so click and wait rather than check().
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(win.getByTestId('mcp-code-command')).toContainText('mcp-bridge.js');

  client = new Client({ name: 'chartwizard-smoke', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: electronBin,
    args: [join(repoRoot, 'out/main/mcp-bridge.js')],
    env: { ...smokeEnv(userData), ELECTRON_RUN_AS_NODE: '1' },
  }));
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client!.callTool({ name, arguments: args })) as CallToolResult;

  const { tools } = await client.listTools();
  expect(tools).toHaveLength(TOOLS.length);

  // No Arthara key in this profile: the tool answers, and says why it has nothing to show.
  const flow = await call('get_broker_flow');
  expect(flow.isError, textOf(flow)).toBeFalsy();
  expect(JSON.parse(textOf(flow))).toMatchObject({ available: false });

  const status = await call('get_status');
  expect(status.isError, textOf(status)).toBeFalsy();

  const data = await call('get_chart_data', { code: 'REGB', tf: 'D', bars: 50 });
  expect(data.isError, textOf(data)).toBeFalsy();
  expect(textOf(data).split('\n').filter(line => /^\d{4}-\d{2}-\d{2},/.test(line))).toHaveLength(50);

  const screen = await call('run_screen', { screen: PRESETS[0]!.id });
  expect(screen.isError, textOf(screen)).toBeFalsy();

  const image = await call('get_chart_image', { code: 'REGB', tf: 'D' });
  expect(image.isError, textOf(image)).toBeFalsy();
  const png = image.content.find(c => c.type === 'image');
  expect(png?.type === 'image' && png.mimeType).toBe('image/png');
  const bytes = Buffer.from(png?.type === 'image' ? png.data : '', 'base64');
  // The IHDR chunk: width at bytes 16–19, height at 20–23, big-endian.
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1280, 720]);

  await toggle.click();
  await expect(toggle).not.toBeChecked();
  // The first call may race the bridge noticing the pipe close (`closed`); once it has, the answer is `not_running`.
  const off = await call('get_status');
  expect(off.isError).toBe(true);
  expect([MESSAGES.not_running, MESSAGES.closed]).toContain(textOf(off));
  const offAgain = await call('get_status');
  expect(offAgain.isError).toBe(true);
  expect(textOf(offAgain)).toBe(MESSAGES.not_running);
});

// Runs after the test above, whose chart image left the hidden render window open (it closes after 2 minutes idle).
test('closing the main window quits the app while the chart image window is still open', async () => {
  // Both windows exist: the visible main window and the hidden render window, which alone kept the app alive before.
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => !w.isVisible()).length)).toBe(1);
  const exited = new Promise<number | null>(resolve => app.process().once('exit', code => resolve(code)));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => w.isVisible())?.close());
  const code = await Promise.race([exited, new Promise<'still running'>(resolve => setTimeout(() => resolve('still running'), 10_000))]);
  expect(code).toBe(0);
  appExited = true;
});
