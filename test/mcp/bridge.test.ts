// Tests for the stdio bridge: the SDK client talks to the bridge over a linked in-memory pair, and the bridge talks to a real
// MCP host (or a hand-made server that answers the hello in a chosen way) on a pipe in a temp user-data folder.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpError } from '../../src/main/mcp/errors';
import { createMcpHost, type McpHost } from '../../src/main/mcp/host';
import { createBridge } from '../../src/mcp/bridge';
import { TOOLS, type ToolName } from '../../src/mcp/tools';
import { lineReader, MESSAGES, pipeAddress, tokenFile, writeLine, type WireResult } from '../../src/mcp/wire';

type Call = (tool: ToolName, args: unknown) => Promise<WireResult>;

const dirs: string[] = [];
const hosts: McpHost[] = [];
const servers: Server[] = [];
const clients: Client[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of clients.splice(0)) await c.close();
  for (const h of hosts.splice(0)) await h.close();
  for (const s of servers.splice(0)) await new Promise<void>(resolve => { s.close(() => resolve()); });
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'cw-bridge-'));
  dirs.push(d);
  return d;
};

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

/** A host on a fresh user-data folder (opened unless told not to) and a client connected to a bridge for that folder. */
async function setup(o: { call?: Call; open?: boolean } = {}) {
  const userData = tmp();
  const call = o.call ?? (async () => ({ text: 'ok' }));
  const host = createMcpHost({ userData, log: quiet, now: () => new Date(), call });
  hosts.push(host);
  if (o.open !== false) await host.open();
  return { userData, host, ...(await connectClient(userData)) };
}

async function connectClient(userData: string) {
  const bridge = createBridge({ userData, version: '1.2.3' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await bridge.connect(serverSide);
  const client = new Client({ name: 'test', version: '1' });
  clients.push(client);
  await client.connect(clientSide);
  return { bridge, client };
}

const textOf = (r: unknown): string => (r as { content: { type: string; text?: string }[] }).content.map(c => c.text ?? '').join('');

/** A server on the pipe that runs `onLine` for each line it gets, standing in for an app the real host cannot imitate. */
async function fakeApp(userData: string, onLine: (socket: Socket, line: unknown) => void): Promise<void> {
  const s = createServer(socket => {
    socket.on('error', () => undefined);
    socket.on('data', lineReader(v => onLine(socket, v), () => socket.destroy()));
  });
  servers.push(s);
  await new Promise<void>((resolve, reject) => { s.once('error', reject); s.listen(pipeAddress(userData), resolve); });
}

describe('the tool list', () => {
  it('lists the tools with no app running', async () => {
    const { client } = await setup({ open: false });
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name)).toEqual(TOOLS.map(t => t.name));
    expect(tools).toHaveLength(34);
    for (const t of tools) expect(t.description).toBeTruthy();
    const readOnly = (name: string) => tools.find(t => t.name === name)?.annotations?.readOnlyHint;
    expect(['get_status', 'set_engine_settings', 'place_paper_order'].map(readOnly)).toEqual([true, false, false]);
  });

  it('shows defaulted fields as optional', async () => {
    const { client } = await setup({ open: false });
    const { tools } = await client.listTools();
    const chart = tools.find(t => t.name === 'get_chart_data');
    expect(chart?.inputSchema.required).toEqual(['code', 'tf']);
    expect(Object.keys(chart?.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['code', 'tf', 'bars', 'adjusted', 'indicators']));
  });
});

describe('a call', () => {
  it('says the app is not open', async () => {
    const { client } = await setup({ open: false });
    const r = await client.callTool({ name: 'get_status', arguments: {} });
    expect(r.isError).toBe(true);
    expect(r.content).toEqual([{ type: 'text', text: MESSAGES.not_running }]);
  });

  it('forwards a call and its text answer', async () => {
    const call = vi.fn<Call>(async () => ({ text: 'hello' }));
    const { client } = await setup({ call });
    const r = await client.callTool({ name: 'list_tickers', arguments: { query: 'BB' } });
    expect(r.isError).toBeFalsy();
    expect(r.content).toEqual([{ type: 'text', text: 'hello' }]);
    expect(call).toHaveBeenCalledWith('list_tickers', { query: 'BB' });
  });

  it('forwards the arguments with the defaults applied', async () => {
    const call = vi.fn<Call>(async () => ({ text: 'x' }));
    const { client } = await setup({ call });
    await client.callTool({ name: 'get_chart_data', arguments: { code: 'BBCA', tf: 'D' } });
    expect(call).toHaveBeenCalledWith('get_chart_data', { code: 'BBCA', tf: 'D', bars: 120, adjusted: false, indicators: [] });
  });

  it('turns a png answer into an image and its caption', async () => {
    const { client } = await setup({ call: async () => ({ text: 'BBCA daily', png: 'iVBORw0KGgo=' }) });
    const r = await client.callTool({ name: 'get_chart_image', arguments: { code: 'BBCA', tf: 'D' } });
    expect(r.isError).toBeFalsy();
    expect(r.content).toEqual([
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
      { type: 'text', text: 'BBCA daily' },
    ]);
  });

  it('reads an answer over 1 MB', async () => {
    const png = 'A'.repeat(3 * 1024 * 1024);
    const { client } = await setup({ call: async () => ({ text: 'big', png }) });
    const r = await client.callTool({ name: 'get_chart_image', arguments: { code: 'BBCA', tf: 'D' } });
    expect(r.isError).toBeFalsy();
    expect((r.content as { data?: string }[])[0]?.data).toHaveLength(png.length);
  });

  it('turns an app error into a tool error', async () => {
    const { client } = await setup({ call: async () => { throw new McpError('no_data', 'No data for ZZZZ. Use list_tickers.'); } });
    const r = await client.callTool({ name: 'get_chart_data', arguments: { code: 'ZZZZ', tf: 'D' } });
    expect(r.isError).toBe(true);
    expect(r.content).toEqual([{ type: 'text', text: 'No data for ZZZZ. Use list_tickers.' }]);
  });

  it('refuses a bad argument without asking the app', async () => {
    const call = vi.fn<Call>(async () => ({ text: 'x' }));
    const { client } = await setup({ call });
    const r = await client.callTool({ name: 'get_chart_data', arguments: { code: 'BBCA', tf: 'D', bars: 5000 } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe('bars must be 1–1000');
    expect(call).not.toHaveBeenCalled();
  });

  it('refuses an unknown tool', async () => {
    const { client } = await setup();
    const r = await client.callTool({ name: 'nope', arguments: {} });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('nope');
  });

  it('answers calls made at the same time each with its own answer', async () => {
    const releases: (() => void)[] = [];
    const call: Call = (_tool, args) => new Promise(resolve => {
      const query = (args as { query: string }).query;
      releases.push(() => resolve({ text: `answer ${query}` }));
    });
    const { client } = await setup({ call });
    const a = client.callTool({ name: 'list_tickers', arguments: { query: 'A' } });
    const b = client.callTool({ name: 'list_tickers', arguments: { query: 'B' } });
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases[1]?.();
    releases[0]?.();
    expect(textOf(await a)).toBe('answer A');
    expect(textOf(await b)).toBe('answer B');
  });
});

describe('the connection', () => {
  it('says when the app closed mid-call', async () => {
    const { client, host } = await setup({ call: () => new Promise<WireResult>(() => undefined) });
    const pending = client.callTool({ name: 'get_status', arguments: {} });
    await new Promise(resolve => setTimeout(resolve, 100));
    await host.close();
    const r = await pending;
    expect(r.isError).toBe(true);
    expect(r.content).toEqual([{ type: 'text', text: MESSAGES.closed }]);
  });

  it('re-reads the token after the app restarts', async () => {
    const { client, host } = await setup();
    expect((await client.callTool({ name: 'get_status', arguments: {} })).isError).toBeFalsy();
    await host.close();
    await new Promise(resolve => setTimeout(resolve, 100)); // let the bridge see the pipe close
    expect(textOf(await client.callTool({ name: 'get_status', arguments: {} }))).toBe(MESSAGES.not_running);
    await host.open();
    const r = await client.callTool({ name: 'get_status', arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toBe('ok');
  });

  it('retries a refused token once with the token file read again', async () => {
    const userData = tmp();
    writeFileSync(tokenFile(userData), 'old');
    let hellos = 0;
    await fakeApp(userData, (socket, v) => {
      const hello = (v as { hello?: { token: string } }).hello;
      if (hello) {
        hellos++;
        if (hello.token === 'new') return writeLine(socket, { ok: true });
        writeFileSync(tokenFile(userData), 'new');
        writeLine(socket, { error: 'bad_token' });
        return socket.destroySoon();
      }
      writeLine(socket, { id: (v as { id: number }).id, result: { text: 'in' } });
    });
    const { client } = await connectClient(userData);
    const r = await client.callTool({ name: 'get_status', arguments: {} });
    expect(textOf(r)).toBe('in');
    expect(hellos).toBe(2);
  });

  it('gives up when the token is still refused', async () => {
    const userData = tmp();
    writeFileSync(tokenFile(userData), 'wrong');
    let hellos = 0;
    await fakeApp(userData, socket => {
      hellos++;
      writeLine(socket, { error: 'bad_token' });
      socket.destroySoon();
    });
    const { client } = await connectClient(userData);
    const r = await client.callTool({ name: 'get_status', arguments: {} });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(MESSAGES.not_running);
    expect(hellos).toBe(2);
  });

  it('says to restart the client after an update', async () => {
    const userData = tmp();
    writeFileSync(tokenFile(userData), 'tok');
    await fakeApp(userData, socket => {
      writeLine(socket, { error: 'protocol' });
      socket.destroySoon();
    });
    const { client } = await connectClient(userData);
    const r = await client.callTool({ name: 'get_status', arguments: {} });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(MESSAGES.protocol);
  });
});

const built = join(process.cwd(), 'out', 'main', 'mcp-bridge.js');

describe('the built bridge', () => {
  it.skipIf(!existsSync(built))('lists the tools and says the app is not open', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [built],
      env: { IDX_CHART_USER_DATA: tmp() },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'test', version: '1' });
    clients.push(client);
    await client.connect(transport);
    expect((await client.listTools()).tools).toHaveLength(20);
    const r = await client.callTool({ name: 'get_status', arguments: {} });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(MESSAGES.not_running);
  }, 20_000);
});
