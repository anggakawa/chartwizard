// Changes by an AI agent, end to end: the built app (or the packaged exe named by IDX_CHART_EXE), the switch in Settings, and an MCP client on the stdio bridge that places a
// paper order the open window then shows. No Pro licence is needed.
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { MESSAGES } from '../../src/mcp/wire';
import { seedSmokeUserData, smokeEnv } from './seed';

const exe = process.env.IDX_CHART_EXE;
const electronBin = exe ? resolve(exe) : createRequire(import.meta.url)('electron') as string;
const appRoot = exe ? join(dirname(resolve(exe)), 'resources/app.asar') : fileURLToPath(new URL('../..', import.meta.url));
let userData: string;
let app: ElectronApplication;
let client: Client | null = null;

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: false });
  app = await electron.launch({ ...(exe ? { executablePath: electronBin, args: [] } : { args: ['.'] }), env: smokeEnv(userData) });
});
test.afterAll(async () => {
  try {
    await client?.close();
    await app?.close();
  } finally {
    if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('an agent changes things only once the user has switched it on', async () => {
  const win = await app.firstWindow();
  await win.getByRole('tab', { name: 'Settings' }).click();
  await win.getByTestId('mcp-toggle').click();
  const write = win.getByTestId('mcp-write-toggle');
  await expect(write).not.toBeChecked();

  client = new Client({ name: 'chartwizard-smoke', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: electronBin, args: [join(appRoot, 'out/main/mcp-bridge.js')], env: { ...smokeEnv(userData), ELECTRON_RUN_AS_NODE: '1' },
  }));
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; text: string }> => {
    const r = (await client!.callTool({ name, arguments: args })) as CallToolResult;
    const block = r.content.find(c => c.type === 'text');
    return { error: r.isError === true, text: block?.type === 'text' ? block.text : '' };
  };
  const last = Number((await call('get_chart_data', { code: 'REGB', tf: 'D', bars: 1 })).text.match(/^\d{4}-\d{2}-\d{2},[^,]+,[^,]+,[^,]+,([^,]+)/m)?.[1]);
  const order = { code: 'REGB', side: 'buy', type: 'limit', lots: 10, price: Math.floor(last) - 3, sl: Math.floor(last) - 10, expiresInSessions: 10 };

  expect(await call('place_paper_order', order)).toEqual({ error: true, text: MESSAGES.write_off });
  await write.click();
  await expect(write).toBeChecked();
  const placed = await call('place_paper_order', order);
  expect(placed.error, placed.text).toBe(false);
  expect(JSON.parse(placed.text).openOrders).toHaveLength(1);

  // An alert added by the agent shows in Settings without a reload.
  const alert = await call('create_price_alert', { code: 'REGB', when: 'above', price: 500 });
  expect(alert.error, alert.text).toBe(false);
  await expect(win.getByTestId('price-alert')).toContainText('REGB above 500');

  await write.click();
  await expect(write).not.toBeChecked();
  expect((await call('cancel_paper_order', { orderId: JSON.parse(placed.text).openOrders[0].orderId })).text).toBe(MESSAGES.write_off);
});
