// The headless smoke test (docs/superpowers/specs/2026-11-03-headless-vps-design.md §6.3): the built app run as
// `electron . --headless …` with no window, set up by its commands, then serving an MCP client through the stdio bridge as
// the VPS bot would. Seeded Pro, offline, as mcp.spec.ts. On Linux it runs with DISPLAY and WAYLAND_DISPLAY removed, so it
// proves no display is needed.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from '@playwright/test';
import { SMOKE_LICENSE_KEY, seedSmokeUserData, smokeEnv } from './seed';

const electronBin = createRequire(import.meta.url)('electron') as string;
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

let userData: string;
let env: Record<string, string>;
let service: ChildProcess | null = null;
let serviceExit: Promise<number | null> | null = null;
let client: Client | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  userData = await seedSmokeUserData({ pro: true, headless: true });
  env = smokeEnv(userData);
  delete env.DISPLAY;
  delete env.WAYLAND_DISPLAY;
});

// afterAll deletes the folder, so a failure prints the main process log now.
test.afterEach(({}, info) => {
  if (info.status === info.expectedStatus || !userData) return;
  const log = join(userData, 'logs', 'idx-chart.log');
  console.log(`main log:\n${existsSync(log) ? readFileSync(log, 'utf8') : '(none)'}`);
});

test.afterAll(async () => {
  try {
    await client?.close();
    if (service && service.exitCode === null) service.kill();
    await serviceExit;
  } finally {
    // The worker may hold the DB files briefly after the service exits.
    if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

/** Runs `electron . <args>` to the end, with `input` (or nothing) on stdin. */
function run(args: string[], input?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(electronBin, ['.', ...args], { cwd: repoRoot, env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    if (input !== undefined) p.stdin!.end(input);
    let stdout = '', stderr = '';
    p.stdout!.on('data', d => (stdout += d));
    p.stderr!.on('data', d => (stderr += d));
    p.on('error', reject);
    p.on('close', code => resolve({ code, stdout, stderr }));
  });
}

function textOf(r: CallToolResult): string {
  const block = r.content.find(c => c.type === 'text');
  return block?.type === 'text' ? block.text : '';
}

test('mcp on, then status prints the bot config and no secret', async () => {
  const on = await run(['--headless', 'mcp', 'on']);
  expect(on.code, on.stderr).toBe(0);
  expect(on.stdout).toContain('AI agent access: on');
  const s = await run(['--headless', 'status']);
  expect(s.code, s.stderr).toBe(0);
  expect(s.stdout).toContain('"mcpServers"');
  expect(s.stdout).toContain('AI agent access: on');
  expect(s.stdout).not.toContain(SMOKE_LICENSE_KEY);
});

test('set-token reads the token from stdin, trims a CRLF, and never prints it', async () => {
  // The MCP spike found stdin ends at once under Electron's main process on Windows; the VPS is Linux.
  test.skip(process.platform === 'win32', 'stdin under the Electron main process is Linux-only');
  const set = await run(['--headless', 'set-token'], 'tok-abcd-9876\r\n');
  expect(set.code, set.stderr).toBe(0);
  expect(set.stdout + set.stderr).not.toContain('tok-abcd-9876');
  const s = await run(['--headless', 'status']);
  expect(s.stdout).toContain('token ••••••••9876');
  const empty = await run(['--headless', 'set-token'], '');
  expect(empty.code).toBe(2);
});

test('the service serves data and a 1280×720 chart image to the bridge', async () => {
  service = spawn(electronBin, ['.', '--headless'], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  service.stdout?.resume();
  service.stderr?.resume();
  serviceExit = new Promise(resolve => service!.on('exit', code => resolve(code)));

  client = new Client({ name: 'chartwizard-headless-smoke', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: electronBin,
    args: [join(repoRoot, 'out/main/mcp-bridge.js')],
    env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
  }));
  const call = async (name: string, args: Record<string, unknown> = {}) => (await client!.callTool({ name, arguments: args })) as CallToolResult;

  // The bridge answers "not running" until the service has opened its socket.
  let status = await call('get_status');
  for (let i = 0; i < 60 && status.isError; i++) {
    await delay(500);
    status = await call('get_status');
  }
  expect(status.isError, textOf(status)).toBeFalsy();

  const data = await call('get_chart_data', { code: 'REGB', tf: 'D', bars: 50 });
  expect(data.isError, textOf(data)).toBeFalsy();
  expect(textOf(data).split('\n').filter(line => /^\d{4}-\d{2}-\d{2},/.test(line))).toHaveLength(50);

  const image = await call('get_chart_image', { code: 'REGB', tf: 'D' });
  expect(image.isError, textOf(image)).toBeFalsy();
  const png = image.content.find(c => c.type === 'image');
  const bytes = Buffer.from(png?.type === 'image' ? png.data : '', 'base64');
  // The IHDR chunk: width at bytes 16–19, height at 20–23, big-endian.
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1280, 720]);
});

test('a second --headless and a command both refuse while the service runs', async () => {
  const second = await run(['--headless']);
  expect(second.code).toBe(1);
  expect(second.stderr).toContain('Chartwizard is already running.');
  const command = await run(['--headless', 'status']);
  expect(command.code).toBe(1);
  expect(command.stderr).toContain('stop the service first');
});

test('SIGTERM stops it cleanly and removes the socket', async () => {
  test.skip(process.platform === 'win32', 'Windows has no SIGTERM: kill() there ends the process outright');
  service!.kill('SIGTERM');
  expect(await serviceExit).toBe(0);
  expect(existsSync(join(userData, 'mcp.sock'))).toBe(false);
});
