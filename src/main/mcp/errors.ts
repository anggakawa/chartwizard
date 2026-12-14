// The error a tool handler throws when a call fails in a way the agent should be told about. No `electron` import: it runs under vitest.
import type { ErrorCode } from '../../mcp/wire';

/** A failed tool call: `code` is what the bridge turns into an MCP error, `message` is the text the agent reads. */
export class McpError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
    this.name = 'McpError';
  }
}
