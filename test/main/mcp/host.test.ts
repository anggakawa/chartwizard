// Tests for the app's end of the MCP pipe, run against a real `net` server on a pipe in a temp user-data folder.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { connect, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpError } from '../../../src/main/mcp/errors';
import { createMcpHost, type McpHost } from '../../../src/main/mcp/host';
import type { ToolName } from '../../../src/mcp/tools';
import { lineReader, MAX_LINE, pipeAddress, tokenFile, type WireResult } from '../../../src/mcp/wire';

type Call = (tool: ToolName, args: unknown) => Promise<WireResult>;

/** A bridge stand-in: connects to the pipe, sends lines and queues what the app answers. */
type Client = {
  socket: Socket;
  send(v: unknown): void;
  raw(text: string): void;
  next(): Promise<unknown>;
  closed: Promise<void>;
};

const dirs: string[] = [];
const hosts: McpHost[] = [];
const clients: Client[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of clients.splice(0)) c.socket.destroy();
  for (const h of hosts.splice(0)) await h.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const NOW = new Date('2026-10-28T10:00:00Z');

function setup(call: Call = async () => ({ text: 'ok' })) {
  const userData = mkdtempSync(join(tmpdir(), 'cw-mcp-'));
  dirs.push(userData);
  const lines: string[] = [];
  const say = (level: string) => (m: string, e?: unknown): void => {
    lines.push(`${level} ${m}${e === undefined ? '' : `: ${e instanceof Error ? e.message : String(e)}`}`);
  };
  const log = { info: say('info'), warn: say('warn'), error: say('error') };
  const host = createMcpHost({ userData, log, now: () => NOW, call });
  hosts.push(host);
  return { userData, host, lines, token: () => readFileSync(tokenFile(userData), 'utf8') };
}

async function dial(userData: string): Promise<Client> {
  const socket = connect(pipeAddress(userData));
  await new Promise<void>((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  const queue: unknown[] = [];
  const waiters: ((v: unknown) => void)[] = [];
  socket.on('data', lineReader(v => {
    const w = waiters.shift();
    if (w) w(v); else queue.push(v);
  }, () => undefined, 16 * MAX_LINE));
  socket.on('error', () => undefined);
  const closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
  const client: Client = {
    socket,
    send: v => { socket.write(`${JSON.stringify(v)}\n`); },
    raw: text => { socket.write(text); },
    next: () => new Promise<unknown>((resolve, reject) => {
      if (queue.length > 0) return resolve(queue.shift());
      const timer = setTimeout(() => reject(new Error('no answer within 2s')), 2000);
      waiters.push(v => { clearTimeout(timer); resolve(v); });
    }),
    closed,
  };
  clients.push(client);
  return client;
}

/** Opens the host, connects and says a good hello. */
async function ready(call?: Call) {
  const s = setup(call);
  await s.host.open();
  const client = await dial(s.userData);
  client.send({ hello: { token: s.token(), protocol: 1 } });
  expect(await client.next()).toEqual({ ok: true });
  return { ...s, client };
}

const closesWithin = (c: Client) => Promise.race([
  c.closed.then(() => 'closed'),
  new Promise<string>(resolve => setTimeout(() => resolve('open'), 2000)),
]);

describe('McpHost', () => {
  it('writes a new token each time it opens', async () => {
    const s = setup();
    await s.host.open();
    const first = s.token();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    await s.host.close();
    await s.host.open();
    const second = s.token();
    expect(second).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toBe(first);
  });

  it('answers a request after a good hello', async () => {
    const call = vi.fn<Call>(async () => ({ text: 'status text' }));
    const { client, host } = await ready(call);
    expect(host.lastUsed()).toBeNull();
    client.send({ id: 7, tool: 'get_status', args: { a: 1 } });
    expect(await client.next()).toEqual({ id: 7, result: { text: 'status text' } });
    expect(call).toHaveBeenCalledWith('get_status', { a: 1 });
    expect(host.lastUsed()).toEqual(NOW);
  });

  it('skips blank lines silently', async () => {
    const { client } = await ready();
    client.raw('\n   \n\r\n');
    client.send({ id: 1, tool: 'get_status', args: {} });
    expect(await client.next()).toEqual({ id: 1, result: { text: 'ok' } });
  });

  it('answers an invalid request that has an id, and ignores one that has none', async () => {
    const call = vi.fn<Call>(async () => ({ text: 'ok' }));
    const { client } = await ready(call);
    client.raw('not json\n');
    client.send({ tool: 'get_status', args: {} });
    client.send({ id: 3, tool: 'drop_tables', args: {} });
    client.send({ id: 4, tool: 'get_status', args: {} });
    expect(await client.next()).toMatchObject({ id: 3, error: { code: 'internal' } });
    expect(await client.next()).toEqual({ id: 4, result: { text: 'ok' } });
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('drops a connection with a wrong or missing token', async () => {
    const call = vi.fn<Call>(async () => ({ text: 'ok' }));
    const s = setup(call);
    await s.host.open();

    const wrong = await dial(s.userData);
    wrong.send({ hello: { token: 'f'.repeat(64), protocol: 1 } });
    expect(await wrong.next()).toEqual({ error: 'bad_token' });
    expect(await closesWithin(wrong)).toBe('closed');

    const missing = await dial(s.userData);
    missing.send({ hello: { protocol: 1 } });
    expect(await missing.next()).toEqual({ error: 'bad_token' });
    expect(await closesWithin(missing)).toBe('closed');

    const early = await dial(s.userData);
    early.send({ id: 1, tool: 'get_status', args: {} });
    expect(await early.next()).toEqual({ error: 'bad_token' });
    expect(await closesWithin(early)).toBe('closed');

    const garbage = await dial(s.userData);
    garbage.raw('garbage\n');
    expect(await garbage.next()).toEqual({ error: 'bad_token' });
    expect(await closesWithin(garbage)).toBe('closed');

    expect(call).not.toHaveBeenCalled();
  });

  it('treats a refusal as final, whatever follows in the same chunk', async () => {
    const call = vi.fn<Call>(async () => ({ text: 'ok' }));
    const s = setup(call);
    await s.host.open();
    const token = s.token();
    const line = (v: unknown) => `${JSON.stringify(v)}\n`;
    const request = line({ id: 1, tool: 'get_status', args: {} });

    const protocol = await dial(s.userData);
    protocol.raw(line({ hello: { token, protocol: 2 } }) + line({ hello: { token, protocol: 1 } }) + request);
    expect(await protocol.next()).toEqual({ error: 'protocol' });
    expect(await closesWithin(protocol)).toBe('closed');

    const badToken = await dial(s.userData);
    badToken.raw(line({ hello: { token: 'f'.repeat(64), protocol: 1 } }) + line({ hello: { token, protocol: 1 } }) + request);
    expect(await badToken.next()).toEqual({ error: 'bad_token' });
    expect(await closesWithin(badToken)).toBe('closed');

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(call).not.toHaveBeenCalled();
  });

  it('destroys a refused connection once the answer is flushed, not just half-closes it', async () => {
    // end() leaves the server side open for a client that keeps its own half open (allowHalfOpen), so the host must destroySoon().
    const destroySoon = vi.spyOn(Socket.prototype, 'destroySoon');
    const s = setup();
    await s.host.open();
    const client = await dial(s.userData);
    client.send({ hello: { token: 'f'.repeat(64), protocol: 1 } });
    expect(await client.next()).toEqual({ error: 'bad_token' });
    expect(destroySoon).toHaveBeenCalledTimes(1);
  });

  it('lets a blank line pass before the hello', async () => {
    const s = setup();
    await s.host.open();
    const client = await dial(s.userData);
    client.raw('\n  \n');
    client.send({ hello: { token: s.token(), protocol: 1 } });
    expect(await client.next()).toEqual({ ok: true });
  });

  it('refuses another protocol', async () => {
    const s = setup();
    await s.host.open();
    const client = await dial(s.userData);
    client.send({ hello: { token: s.token(), protocol: 2 } });
    expect(await client.next()).toEqual({ error: 'protocol' });
    expect(await closesWithin(client)).toBe('closed');
  });

  it('answers busy past four in flight', async () => {
    const call = vi.fn<Call>(() => new Promise<WireResult>(() => undefined));
    const { client } = await ready(call);
    for (let id = 1; id <= 5; id++) client.send({ id, tool: 'get_status', args: {} });
    expect(await client.next()).toEqual({ id: 5, error: { code: 'busy', message: 'Too many calls at once. Wait for one to finish.' } });
    expect(call).toHaveBeenCalledTimes(4);
  });

  it('frees a slot when a call finishes', async () => {
    const releases: (() => void)[] = [];
    const call = vi.fn<Call>(() => new Promise<WireResult>(resolve => { releases.push(() => resolve({ text: 'done' })); }));
    const { client } = await ready(call);
    for (let id = 1; id <= 4; id++) client.send({ id, tool: 'get_status', args: {} });
    await vi.waitFor(() => expect(releases).toHaveLength(4));
    releases[0]!();
    expect(await client.next()).toEqual({ id: 1, result: { text: 'done' } });
    client.send({ id: 5, tool: 'get_status', args: {} });
    await vi.waitFor(() => expect(releases).toHaveLength(5));
  });

  it('ends a connection that sends a line over 1 MB', async () => {
    const { client } = await ready();
    client.raw('x'.repeat(MAX_LINE + 1));
    expect(await closesWithin(client)).toBe('closed');
  });

  it('maps errors', async () => {
    const call = vi.fn<Call>(async (tool) => {
      if (tool === 'get_chart_data') throw new McpError('no_data', 'No data for XXXX. Use list_tickers.');
      throw new Error('boom');
    });
    const { client, lines } = await ready(call);
    client.send({ id: 1, tool: 'get_chart_data', args: {} });
    expect(await client.next()).toEqual({ id: 1, error: { code: 'no_data', message: 'No data for XXXX. Use list_tickers.' } });
    client.send({ id: 2, tool: 'get_status', args: {} });
    const answer = await client.next() as { id: number; error: { code: string; message: string } };
    expect(answer.id).toBe(2);
    expect(answer.error.code).toBe('internal');
    expect(answer.error.message).not.toContain('boom');
    expect(lines.some(l => l.includes('boom'))).toBe(true);
  });

  it('drops every connection on close', async () => {
    const call = vi.fn<Call>(() => new Promise<WireResult>(() => undefined));
    const { client, host } = await ready(call);
    client.send({ id: 1, tool: 'get_status', args: {} });
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    expect(host.isOpen()).toBe(true);
    await host.close();
    expect(host.isOpen()).toBe(false);
    expect(await closesWithin(client)).toBe('closed');
  });

  it('is safe to close when not open and to open twice', async () => {
    const s = setup();
    await s.host.close();
    expect(s.host.isOpen()).toBe(false);
    await s.host.open();
    const token = s.token();
    await s.host.open();
    expect(s.host.isOpen()).toBe(true);
    expect(s.token()).toBe(token);
  });

  it('stops listening once close resolves', async () => {
    const s = setup();
    await s.host.open();
    await s.host.close();
    await expect(dial(s.userData)).rejects.toThrow();
  });

  it('survives a client that vanishes before its answer', async () => {
    let release: () => void = () => undefined;
    const call = vi.fn<Call>(() => new Promise<WireResult>(resolve => { release = () => resolve({ text: 'late' }); }));
    const { client, host, lines } = await ready(call);
    client.send({ id: 1, tool: 'get_status', args: {} });
    await vi.waitFor(() => expect(call).toHaveBeenCalled());
    client.socket.destroy();
    await client.closed;
    release();
    await vi.waitFor(() => expect(lines.some(l => l.startsWith('info mcp get_status'))).toBe(true));
    expect(host.isOpen()).toBe(true);
  });

  it('logs each call without its data', async () => {
    const call = vi.fn<Call>(async (tool) => {
      if (tool === 'get_chart_data') throw new McpError('no_data', 'secret message text');
      return { text: 'SECRET RESULT' };
    });
    const { client, lines } = await ready(call);
    client.send({ id: 1, tool: 'get_status', args: { code: 'SECRETARG' } });
    await client.next();
    client.send({ id: 2, tool: 'get_chart_data', args: { code: 'SECRETARG' } });
    await client.next();
    const calls = lines.filter(l => l.includes('get_status') || l.includes('get_chart_data'));
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatch(/get_status \d+ms ok/);
    expect(calls[1]).toMatch(/get_chart_data \d+ms no_data/);
    expect(lines.join('\n')).not.toMatch(/SECRET/i);
  });
});
