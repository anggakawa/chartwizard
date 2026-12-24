// How this start was asked to run: the desktop app, the headless service (`--headless`), or one headless setup command
// (`--headless <command> …`). Read from argv before Electron is ready, so it needs no Electron.

import { isExtraSource } from '../../shared/invezgo';

export const HEADLESS_FLAG = '--headless';

export type HeadlessCommand =
  | { cmd: 'status' } | { cmd: 'activate' } | { cmd: 'release'; deviceId: string }
  | { cmd: 'provider'; id: string; acceptNotice: boolean } | { cmd: 'set-token' }
  | { cmd: 'arthara-key'; acceptNotice: boolean }
  | { cmd: 'invezgo-key'; acceptNotice: boolean } | { cmd: 'extra-source'; source: string }
  | { cmd: 'mcp'; on: boolean } | { cmd: 'mcp-write'; on: boolean } | { cmd: 'sign-out' } | { cmd: 'arthara-link' }
  | { cmd: 'login' } | { cmd: 'logout' } | { cmd: 'whoami' } | { cmd: 'addons' }
  | { cmd: 'addon-search'; query?: string }
  | { cmd: 'addon-install'; target: string }
  | { cmd: 'addon-uninstall'; id: string }
  | { cmd: 'addon-reload'; id: string };

export type RunMode =
  | { kind: 'desktop' } | { kind: 'service' }
  | { kind: 'command'; command: HeadlessCommand } | { kind: 'usage'; message: string };

export const HEADLESS_USAGE = [
  'Usage: chartwizard --headless [command]',
  '  (no command)                    run the service: no window, AI agent access, auto-sync',
  '  status                          licence, provider, last sync, AI agent access and the bot\'s MCP config',
  '  activate                        activate this machine with the licence key read from stdin',
  '  release <device-id>             free a device seat, with the licence key read from stdin',
  '  provider <id> [--accept-notice] choose the data provider, accepting its data notice',
  '  set-token                       save the provider token read from stdin',
  '  arthara-key [--accept-notice]   save the Arthara API key read from stdin, accepting its data notice',
  '  invezgo-key [--accept-notice]   save the Invezgo API key read from stdin, accepting its data notice',
  '  extra-source arthara|invezgo|artharaAddon',
  '                                  choose which service collects broker summary and exact foreign flow (artharaAddon:',
  '                                  the Arthara live data add-on, when it is active)',
  '  mcp on|off                      turn AI agent access on or off (on needs Pro)',
  '  mcp-write on|off                let AI agents make changes: paper orders, journal, watchlist, screens, alerts, sync',
  '  arthara-link                    print the Arthara live data activation URL to open in a browser (needs Pro)',
  '  sign-out                        drop the licence from this machine',
  '  login                           sign in to your Chartwizard account via browser device code (RFC 8628)',
  '  whoami                          show the signed-in Chartwizard account and active add-on entitlements',
  '  logout                          sign out of your Chartwizard account on this machine',
  '  addons                          list installed/bundled add-ons, capabilities and status',
  '  addon-search [query]            search the GitHub-based community add-on catalog',
  '  addon-install <target>          install an add-on (<id>, git:owner/repo[@tag], or local:/path)',
  '  addon-uninstall <id>            uninstall an external add-on',
  '  addon-reload <id>               hot-reload an installed external add-on',
].join('\n');

const ACCEPT_NOTICE = '--accept-notice';

export const isHeadless = (m: RunMode): boolean => m.kind === 'service' || m.kind === 'command';

const usage = (message: string): RunMode => ({ kind: 'usage', message });
const command = (c: HeadlessCommand): RunMode => ({ kind: 'command', command: c });

/**
 * The run mode for `argv` (`process.argv.slice(1)`). The words after `--headless` that do not start with `--`, and the one
 * flag `--accept-notice`, are the command; every other switch (a relaunch's `--restore-from=…`, Chromium's own) and the
 * app path before the flag are left alone.
 */
export function parseRunMode(argv: readonly string[]): RunMode {
  const at = argv.indexOf(HEADLESS_FLAG);
  if (at === -1) return { kind: 'desktop' };
  const rest = argv.slice(at + 1);
  const words = rest.filter(a => !a.startsWith('--'));
  const acceptNotice = rest.includes(ACCEPT_NOTICE);
  if (words.length === 0 && !acceptNotice) return { kind: 'service' };

  const [name, ...args] = words;
  if (acceptNotice && name !== 'provider' && name !== 'arthara-key' && name !== 'invezgo-key') {
    return usage(`${ACCEPT_NOTICE} goes with provider, arthara-key and invezgo-key only`);
  }
  const noArgs = (c: HeadlessCommand): RunMode => (args.length === 0 ? command(c) : usage(`${name} takes no arguments`));
  switch (name) {
    case 'status':
    case 'sign-out':
    case 'arthara-link':
    case 'login':
    case 'logout':
    case 'whoami':
    case 'addons':
      return noArgs({ cmd: name });
    case 'activate':
    case 'set-token':
      // The rejected word is not repeated in the message: it may be the secret itself.
      return args.length === 0 ? command({ cmd: name }) : usage(`${name} reads the secret from stdin, not an argument`);
    case 'release':
      return args.length === 1 ? command({ cmd: 'release', deviceId: args[0] }) : usage('release needs one device id');
    case 'provider':
      return args.length === 1 ? command({ cmd: 'provider', id: args[0], acceptNotice }) : usage('provider needs one provider id');
    case 'arthara-key':
      return args.length === 0 ? command({ cmd: 'arthara-key', acceptNotice }) : usage('arthara-key reads the key from stdin, not an argument');
    case 'invezgo-key':
      return args.length === 0 ? command({ cmd: 'invezgo-key', acceptNotice }) : usage('invezgo-key reads the key from stdin, not an argument');
    case 'extra-source':
      return args.length === 1 && isExtraSource(args[0]) ? command({ cmd: 'extra-source', source: args[0] }) : usage('extra-source needs arthara, invezgo or artharaAddon');
    case 'mcp-write':
      return args.length === 1 && (args[0] === 'on' || args[0] === 'off') ? command({ cmd: 'mcp-write', on: args[0] === 'on' }) : usage('mcp-write needs on or off');
    case 'mcp':
      return args.length === 1 && (args[0] === 'on' || args[0] === 'off') ? command({ cmd: 'mcp', on: args[0] === 'on' }) : usage('mcp needs on or off');
    case 'addon-search':
      return args.length <= 1 ? command({ cmd: 'addon-search', ...(args[0] ? { query: args[0] } : {}) }) : usage('addon-search takes at most one query');
    case 'addon-install':
      return args.length === 1 ? command({ cmd: 'addon-install', target: args[0] }) : usage('addon-install needs an add-on id, git:owner/repo, or local:/path');
    case 'addon-uninstall':
      return args.length === 1 ? command({ cmd: 'addon-uninstall', id: args[0] }) : usage('addon-uninstall needs one add-on id');
    case 'addon-reload':
      return args.length === 1 ? command({ cmd: 'addon-reload', id: args[0] }) : usage('addon-reload needs one add-on id');
    default:
      return usage(`unknown command "${name}"`);
  }
}
