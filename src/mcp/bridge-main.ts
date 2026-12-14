// The entry point of the stdio bridge, built to out/main/mcp-bridge.js and run as plain Node (ELECTRON_RUN_AS_NODE=1) by Claude
// Desktop or Claude Code. It finds the app's user-data folder without Electron, and serves until the client hangs up.
import { homedir } from 'node:os';
import { join } from 'node:path';
import pkg from '../../package.json';
import { resolveUserData } from '../main/paths';
import { runBridge } from './bridge';

/** Electron's `appData` folder for the platform, which `app.getPath('appData')` would give inside the app. */
function appDataFolder(): string {
  if (process.platform === 'win32') return process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support');
  return process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
}

// Stdout is the protocol, so a failure goes to stderr.
runBridge(resolveUserData(process.env, appDataFolder()), pkg.version).catch((e: unknown) => {
  process.stderr.write(`chartwizard mcp bridge: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
