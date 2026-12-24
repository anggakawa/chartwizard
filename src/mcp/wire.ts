// The pipe protocol between the app and the stdio bridge: addresses, message shapes, line framing and the user-facing error
// texts. Both ends import it, and the bridge runs as plain Node, so it imports no `electron` and no main-process module.
import { createHash } from 'node:crypto';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import type { ToolName } from './tools';

/** The protocol version the bridge states in its hello; the app refuses any other. */
export const PROTOCOL = 1;
/** The longest line, in bytes, either end accepts before it drops the connection. */
export const MAX_LINE = 1_048_576;
/** The most calls the app answers at once on one connection; a fifth gets a `busy` error. */
export const MAX_IN_FLIGHT = 4;

/** Where the app listens: a named pipe on Windows, named for the user-data folder, otherwise a socket file in it. */
export function pipeAddress(userData: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return join(userData, 'mcp.sock');
  const hash = createHash('sha256').update(userData.toLowerCase()).digest('hex').slice(0, 16);
  return `\\\\.\\pipe\\chartwizard-mcp-${hash}`;
}

/** The file holding the access token, in the user-data folder. */
export function tokenFile(userData: string): string {
  return join(userData, 'mcp-token');
}

/** Reserved internal wire command used by `mcp/bridge.ts` to discover dynamic add-on MCP tools from the running app. */
export const LIST_DYNAMIC_TOOLS_WIRE = '__list_addon_tools__';

/** Metadata for one dynamic MCP tool contributed by an active SDK v3 add-on. */
export type DynamicToolDef = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly readOnly?: boolean;
};

/** The first line the bridge sends, to prove it may talk to the app and to state which protocol it speaks. */
export type Hello = { hello: { token: string; protocol: number } };
/** One tool call, sent by the bridge (built-in `ToolName`, dynamic add-on tool name, or `LIST_DYNAMIC_TOOLS_WIRE`). */
export type WireRequest = { id: number; tool: ToolName | (string & {}); args: unknown };
/** A tool's answer: the text for the agent, and a base64 PNG when the tool draws a chart. */
export type WireResult = { text: string; png?: string };
/** Why a call failed, as the app tells the bridge. */
export type ErrorCode = 'pro_required' | 'invalid_input' | 'no_data' | 'no_sync' | 'render_failed' | 'bad_token'
  | 'protocol' | 'busy' | 'internal' | 'write_off';
/** The app's answer to a `WireRequest` with the same `id`: a result or an error. */
export type WireAnswer = { id: number; result: WireResult } | { id: number; error: { code: ErrorCode; message: string } };

/**
 * A chunk handler that splits what it is fed into lines on `\n` and calls `onLine` with each line parsed as JSON (a line that
 * is not JSON, a blank one included, arrives as `undefined`) and, as the second argument, the line's raw text, so a caller can
 * tell a blank line from garbage. Once a pending line passes `max` bytes (default `MAX_LINE`) it calls `onTooLong` once and
 * ignores everything after.
 */
export function lineReader(
  onLine: (v: unknown, text: string) => void,
  onTooLong: () => void,
  max: number = MAX_LINE,
): (chunk: Buffer) => void {
  let pending: Buffer = Buffer.alloc(0);
  let dead = false;
  const fail = (): void => {
    dead = true;
    pending = Buffer.alloc(0);
    onTooLong();
  };
  return chunk => {
    if (dead) return;
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
    let start = 0;
    for (let end = pending.indexOf(0x0a, start); end !== -1; end = pending.indexOf(0x0a, start)) {
      if (end - start > max) return fail();
      const text = pending.subarray(start, end).toString('utf8');
      start = end + 1;
      let value: unknown;
      try { value = JSON.parse(text); } catch { value = undefined; }
      onLine(value, text);
    }
    pending = pending.subarray(start);
    if (pending.length > max) fail();
  };
}

/** Sends `v` as one JSON line. */
export function writeLine(socket: Socket, v: unknown): void {
  socket.write(`${JSON.stringify(v)}\n`);
}

/** What the agent reads when a call fails, as the spec's error table words it; `no_data` has `{code}` for the caller to fill. */
export const MESSAGES: Record<'not_running' | 'pro_required' | 'no_data' | 'no_sync' | 'closed' | 'protocol' | 'render_failed' | 'write_off', string> = {
  not_running: 'Chartwizard isn\'t open, or AI agent access is off (Settings → AI agents).',
  pro_required: 'This needs Chartwizard Pro.',
  no_data: 'No data for {code}. Use list_tickers.',
  no_sync: 'No market data yet. Run a sync in Chartwizard first.',
  closed: 'Chartwizard closed while answering. Open it and try again.',
  protocol: 'Chartwizard was updated. Restart your AI client to reconnect.',
  render_failed: 'The chart image could not be drawn; get_chart_data still works.',
  write_off: 'The user has not let AI agents make changes. Only they can turn it on, in Chartwizard: Settings → AI agents → Let AI agents make changes.',
};
