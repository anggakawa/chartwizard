// The app's end of the MCP pipe: listens on a local pipe, checks each bridge's hello (token and protocol), and answers its tool
// calls through the injected `call`. No `electron` import: it runs under vitest.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { TOOLS, type ToolName } from '../../mcp/tools';
import {
  LIST_DYNAMIC_TOOLS_WIRE, lineReader, MAX_IN_FLIGHT, PROTOCOL, pipeAddress, tokenFile, writeLine,
  type DynamicToolDef, type ErrorCode, type WireAnswer, type WireRequest, type WireResult,
} from '../../mcp/wire';
import type { Log } from '../log';
import { McpError } from './errors';

/** What the host needs from the app: where to listen, a log, a clock and the tool dispatcher. */
export type McpHostDeps = {
  userData: string;
  log: Log;
  now: () => Date;
  /** Answers one built-in tool call; throws `McpError` for a failure with a code, anything else is reported as `internal`. */
  call: (tool: ToolName, args: unknown) => Promise<WireResult>;
  /** Optional list of active dynamic MCP tools contributed by installed add-ons (SDK v3). */
  listDynamicTools?: () => DynamicToolDef[];
  /** Optional dispatcher for dynamic add-on MCP tools. */
  callDynamicTool?: (tool: string, args: unknown) => Promise<WireResult>;
};

/** The pipe host: `open` starts listening with a fresh token, `close` drops every connection. */
export type McpHost = {
  open(): Promise<void>;
  close(): Promise<void>;
  isOpen(): boolean;
  /** When the last tool call arrived, or null if none has since the app started. */
  lastUsed(): Date | null;
};

const BUSY = 'Too many calls at once. Wait for one to finish.';
const INTERNAL = 'Chartwizard hit an unexpected error. Try again.';
const BAD_REQUEST = 'The request was not understood.';
const TOOL_NAMES: ReadonlySet<string> = new Set(TOOLS.map(t => t.name));

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The token and protocol of a well-formed hello, or null. */
function parseHello(v: unknown): { token: unknown; protocol: unknown } | null {
  if (!isObject(v) || !isObject(v.hello)) return null;
  return { token: v.hello.token, protocol: v.hello.protocol };
}

function sameToken(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Creates the host; nothing listens until `open`. */
export function createMcpHost(d: McpHostDeps): McpHost {
  const address = pipeAddress(d.userData);
  const sockets = new Set<Socket>();
  let server: Server | null = null;
  let opening: Promise<void> | null = null;
  let used: Date | null = null;
  let token = '';

  const send = (socket: Socket, v: unknown): void => {
    if (socket.destroyed || !socket.writable) return;
    writeLine(socket, v);
  };
  const refuse = (socket: Socket, v: { error: 'bad_token' | 'protocol' }): void => {
    send(socket, v);
    // end() only half-closes; destroySoon() also destroys the socket once the answer is flushed.
    socket.destroySoon();
  };

  async function run(socket: Socket, req: WireRequest): Promise<void> {
    const started = performance.now();
    let answer: WireAnswer;
    let outcome: string;
    try {
      if (req.tool === LIST_DYNAMIC_TOOLS_WIRE) {
        answer = { id: req.id, result: { text: JSON.stringify(d.listDynamicTools?.() ?? []) } };
      } else if (TOOL_NAMES.has(req.tool)) {
        answer = { id: req.id, result: await d.call(req.tool as ToolName, req.args) };
      } else if (d.callDynamicTool) {
        answer = { id: req.id, result: await d.callDynamicTool(req.tool, req.args) };
      } else {
        throw new McpError('internal', BAD_REQUEST);
      }
      outcome = 'ok';
    } catch (e) {
      if (e instanceof McpError) {
        answer = { id: req.id, error: { code: e.code, message: e.message } };
        outcome = e.code;
      } else {
        d.log.error(`mcp ${req.tool} failed`, e);
        answer = { id: req.id, error: { code: 'internal', message: INTERNAL } };
        outcome = 'internal';
      }
    }
    d.log.info(`mcp ${req.tool} ${Math.round(performance.now() - started)}ms ${outcome}`);
    send(socket, answer);
  }

  function accept(socket: Socket): void {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', e => d.log.warn('mcp connection error', e));
    let greeted = false;
    let refused = false;
    let inFlight = 0;
    const fail = (id: number, code: ErrorCode, message: string): void => send(socket, { id, error: { code, message } });

    const onLine = (v: unknown, text: string): void => {
      if (refused || text.trim() === '') return;
      if (!greeted) {
        const hello = parseHello(v);
        const refusal = !hello || !sameToken(hello.token, token) ? 'bad_token' : hello.protocol !== PROTOCOL ? 'protocol' : null;
        if (refusal) {
          refused = true;
          return refuse(socket, { error: refusal });
        }
        greeted = true;
        return send(socket, { ok: true });
      }
      const id = isObject(v) ? v.id : undefined;
      if (typeof id !== 'number') return;
      const isDynamic = isObject(v) && typeof v.tool === 'string'
        && (v.tool === LIST_DYNAMIC_TOOLS_WIRE || (d.listDynamicTools?.().some(t => t.name === v.tool) ?? false));
      if (!isObject(v) || typeof v.tool !== 'string' || (!TOOL_NAMES.has(v.tool) && !isDynamic)) {
        return fail(id, 'internal', BAD_REQUEST);
      }
      if (inFlight >= MAX_IN_FLIGHT) return fail(id, 'busy', BUSY);
      used = d.now();
      inFlight++;
      void run(socket, { id, tool: v.tool, args: v.args }).finally(() => { inFlight--; });
    };
    socket.on('data', lineReader(onLine, () => socket.destroy()));
  }

  async function start(): Promise<void> {
    token = randomBytes(32).toString('hex');
    writeFileSync(tokenFile(d.userData), token, { mode: 0o600 });
    // A socket file left by a crash would make `listen` fail with EADDRINUSE; a named pipe on Windows needs no clearing.
    if (process.platform !== 'win32') rmSync(address, { force: true });
    const s = createServer(accept);
    await new Promise<void>((resolve, reject) => {
      s.once('error', reject);
      s.listen(address, () => {
        s.off('error', reject);
        resolve();
      });
    });
    s.on('error', e => d.log.warn('mcp server error', e));
    if (process.platform !== 'win32') chmodSync(address, 0o600);
    server = s;
    d.log.info('mcp host listening');
  }

  return {
    open() {
      if (server) return Promise.resolve();
      opening ??= start().finally(() => { opening = null; });
      return opening;
    },
    async close() {
      if (opening) await opening.catch(() => undefined);
      const s = server;
      if (!s) return;
      server = null;
      const stopped = new Promise<void>(resolve => s.close(() => resolve()));
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await stopped;
      d.log.info('mcp host closed');
    },
    isOpen: () => server !== null,
    lastUsed: () => used,
  };
}
