// The stdio MCP server that Claude Desktop or Claude Code spawns: it lists the tools by itself and forwards each call over the
// token-guarded local pipe to the running app. Runs as plain Node, so it imports no `electron` and no main-process module, and
// writes nothing to stdout but the protocol.
import { readFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { parseArgs, TOOLS, type ToolName } from './tools';
import {
  LIST_DYNAMIC_TOOLS_WIRE, lineReader, MESSAGES, pipeAddress, PROTOCOL, tokenFile, writeLine,
  type DynamicToolDef, type Hello, type WireRequest, type WireResult,
} from './wire';

/** What the bridge needs: the app's user-data folder (where the pipe and token are) and its own version. */
export type BridgeDeps = { userData: string; version: string };

// A base64 PNG answer can pass the 1 MB the app accepts for a line, so the bridge reads far longer ones.
const MAX_ANSWER_LINE = 16 * 1024 * 1024;
const UNREADABLE = 'Chartwizard sent an answer that could not be read. Try again.';

/** A failure whose message is exactly what the agent should read. */
class Refusal extends Error {}

type Connection = {
  socket: Socket;
  pending: Map<number, { resolve: (r: WireResult) => void; reject: (e: Error) => void }>;
  open: boolean;
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Dials the app and says hello with `token`. Resolves with the connection once the app accepts, or throws a `Refusal`/`'bad_token'`. */
function dial(userData: string, token: string): Promise<Connection | 'bad_token'> {
  return new Promise((resolve, reject) => {
    const socket = connect(pipeAddress(userData));
    const conn: Connection = { socket, pending: new Map(), open: true };
    let greeted = false;
    const settle = (fn: () => void): void => { if (!greeted) { greeted = true; fn(); } };

    socket.on('error', () => undefined);
    socket.once('connect', () => {
      const hello: Hello = { hello: { token, protocol: PROTOCOL } };
      writeLine(socket, hello);
    });
    socket.on('close', () => {
      conn.open = false;
      settle(() => reject(new Refusal(MESSAGES.not_running)));
      for (const p of conn.pending.values()) p.reject(new Refusal(MESSAGES.closed));
      conn.pending.clear();
    });
    socket.on('data', lineReader((v, text) => {
      if (text.trim() === '') return;
      if (!greeted) {
        if (isObject(v) && v.ok === true) return settle(() => resolve(conn));
        const reason = isObject(v) ? v.error : undefined;
        socket.destroy();
        return settle(() => (reason === 'protocol' ? reject(new Refusal(MESSAGES.protocol)) : resolve('bad_token')));
      }
      const id = isObject(v) ? v.id : undefined;
      const call = typeof id === 'number' ? conn.pending.get(id) : undefined;
      if (typeof id !== 'number' || !call || !isObject(v)) return;
      conn.pending.delete(id);
      if (isObject(v.result) && typeof v.result.text === 'string') {
        call.resolve({ text: v.result.text, ...(typeof v.result.png === 'string' ? { png: v.result.png } : {}) });
      } else if (isObject(v.error) && typeof v.error.message === 'string') {
        call.reject(new Refusal(v.error.message));
      } else {
        call.reject(new Refusal(UNREADABLE));
      }
    }, () => socket.destroy(), MAX_ANSWER_LINE));
  });
}

/** The access token the app wrote, or null when there is none to read. */
function readToken(userData: string): string | null {
  try { return readFileSync(tokenFile(userData), 'utf8').trim(); } catch { return null; }
}

/**
 * Builds the MCP server for the app whose user-data folder is `userData`. Nothing connects to the app until the first tool
 * call; the pipe is shared by calls made at the same time and dialled again, with the token read again, after it closes.
 */
export function createBridge(d: BridgeDeps): Server {
  const server = new Server({ name: 'chartwizard', version: d.version }, { capabilities: { tools: {} } });
  let current: Connection | null = null;
  let connecting: Promise<Connection> | null = null;
  let nextId = 0;

  async function establish(): Promise<Connection> {
    // One retry on a refused token: the app may have restarted since the file was read.
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = readToken(d.userData);
      if (token === null) throw new Refusal(MESSAGES.not_running);
      const conn = await dial(d.userData, token);
      if (conn !== 'bad_token') return conn;
    }
    throw new Refusal(MESSAGES.not_running);
  }

  function ready(): Promise<Connection> {
    if (current?.open) return Promise.resolve(current);
    connecting ??= establish()
      .then(conn => {
        current = conn;
        return conn;
      })
      .finally(() => { connecting = null; });
    return connecting;
  }

  async function forward(tool: ToolName | string, args: unknown): Promise<WireResult> {
    const conn = await ready();
    const id = ++nextId;
    return new Promise<WireResult>((resolve, reject) => {
      conn.pending.set(id, { resolve, reject });
      const request: WireRequest = { id, tool, args };
      try { writeLine(conn.socket, request); } catch { conn.pending.delete(id); reject(new Refusal(MESSAGES.closed)); }
    });
  }

  const toolError = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

  async function fetchDynamicTools(): Promise<DynamicToolDef[]> {
    try {
      const res = await forward(LIST_DYNAMIC_TOOLS_WIRE, {});
      const parsed = JSON.parse(res.text) as unknown;
      return Array.isArray(parsed) ? (parsed as DynamicToolDef[]) : [];
    } catch {
      // App is closed or MCP pipe is off: still return the built-in tools cleanly.
      return [];
    }
  }

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const builtin = TOOLS.map(t => {
      // `io: 'input'` so a defaulted field is optional: the agent may leave it out.
      const { $schema: _unused, ...inputSchema } = z.toJSONSchema(t.input, { io: 'input' });
      return { name: t.name, description: t.description, inputSchema: { ...inputSchema, type: 'object' as const }, annotations: { readOnlyHint: t.readOnly } };
    });
    const dynamic = (await fetchDynamicTools()).map(t => ({
      name: t.name,
      description: t.description,
      inputSchema: { type: 'object' as const, ...t.inputSchema },
      annotations: { readOnlyHint: t.readOnly !== false },
    }));
    return { tools: [...builtin, ...dynamic] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    const builtin = TOOLS.find(t => t.name === req.params.name)?.name;
    let args: unknown = req.params.arguments ?? {};
    if (builtin) {
      const parsed = parseArgs(builtin, req.params.arguments);
      if (!parsed.ok) return toolError(parsed.message);
      args = parsed.value;
    } else if (!/^[a-z0-9_]+__[a-z][a-z0-9_]{1,47}$/i.test(req.params.name)) {
      return toolError(`Unknown tool ${req.params.name}.`);
    }
    try {
      const result = await forward(builtin ?? req.params.name, args);
      return {
        content: result.png === undefined
          ? [{ type: 'text', text: result.text }]
          : [{ type: 'image', data: result.png, mimeType: 'image/png' }, { type: 'text', text: result.text }],
      };
    } catch (e) {
      return toolError(e instanceof Refusal ? e.message : MESSAGES.not_running);
    }
  });

  server.onclose = () => {
    current?.socket.destroy();
    current = null;
  };
  return server;
}

/** Serves the bridge on stdin and stdout, and exits the process when the client closes its end. */
export async function runBridge(userData: string, version: string): Promise<void> {
  const server = createBridge({ userData, version });
  const stop = (): void => {
    void server.close().finally(() => process.exit(0));
  };
  process.stdin.once('end', stop);
  process.stdin.once('close', stop);
  await server.connect(new StdioServerTransport());
}
