// What Settings → AI agents (MCP) shows to paste into Claude Desktop and Claude Code. The client runs the app's own exe as plain
// Node (ELECTRON_RUN_AS_NODE=1) on the bridge script, so no separate Node install is needed. No `electron` import: the paths
// arrive from src/main/index.ts.
import { USER_DATA_ENV } from '../paths';

/** The two snippets: Claude Desktop's `claude_desktop_config.json` and the Claude Code command line. */
export type McpSnippets = { desktopConfig: string; codeCommand: string };

/**
 * The snippets for an exe (`process.execPath`) and its bridge script (out/main/mcp-bridge.js, inside app.asar when packaged).
 * `userDataOverride` is the app's user-data folder when IDX_CHART_USER_DATA moved it, so the bridge finds the same pipe and token.
 */
export function mcpSnippets(o: { execPath: string; bridgeScript: string; userDataOverride: string | null }): McpSnippets {
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1' };
  if (o.userDataOverride !== null) env[USER_DATA_ENV] = o.userDataOverride;
  const desktopConfig = JSON.stringify({ mcpServers: { chartwizard: { command: o.execPath, args: [o.bridgeScript], env } } }, null, 2);
  const override = o.userDataOverride === null ? '' : ` -e ${USER_DATA_ENV}="${o.userDataOverride}"`;
  const codeCommand = `claude mcp add chartwizard -e ELECTRON_RUN_AS_NODE=1${override} -- "${o.execPath}" "${o.bridgeScript}"`;
  return { desktopConfig, codeCommand };
}
