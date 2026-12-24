// The headless setup commands (`chartwizard --headless <command>`), run once over SSH while the service is stopped. The
// licence and AI agent access go through the window's own handlers, so their checks (Pro, the licence server's answers) are
// the same. The provider, its notice and the token go through the controller, whose rules (the snapshot reset on a switch,
// no token for a provider that needs none) apply, but not through their handlers: those start a sync, which the command's
// exit would cut off; the service starts it at its next auto-sync check. Secrets come only from `readSecret` (stdin) and are
// never printed.
import type { AddonSummary } from '../../shared/addon-sdk';
import type { CommunityCatalogV3 } from '../../shared/addon-registry-v2';
import type { Controller } from '../controller';
import type { AccountService } from '../auth/service';
import type { AppStatus, IdxInvoke, SettingsView } from '../../shared/ipc';
import type { LicenseView } from '../../shared/license';
import { isProviderId } from '../../shared/providers';
import type { ExtraSource } from '../../shared/invezgo';
import { RelayError } from '../arthara-addon/relay-client';
import type { HeadlessCommand } from './args';

export type CommandDeps = {
  invoke: Pick<IdxInvoke, 'getStatus' | 'getSettings' | 'saveArtharaKey' | 'saveInvezgoKey' | 'setExtraSource' | 'getLicense' | 'activateLicense' | 'releaseDevice' | 'signOutLicense' | 'getMcp' | 'setMcpEnabled' | 'setMcpWrite'>;
  ctrl: Pick<Controller, 'setProvider' | 'acceptNotice' | 'noticeAccepted' | 'saveToken'>;
  readSecret(): Promise<string>;
  out(line: string): void;
  err(line: string): void;
  /** Where the service's MCP socket lives: `pipeAddress(userData)`. */
  socketPath: string;
  /** A one-time Arthara checkout link for the add-on; null when the developer switch is off. Throws `RelayError` (`licence_required` without Pro). */
  addonLink(): Promise<string | null>;
  /** Optional v2 Account service for `--headless login | logout | whoami`. */
  account?: Pick<AccountService, 'view' | 'startDeviceLogin' | 'pollDeviceLogin' | 'signOut'>;
  /** Optional add-on listing for `--headless addons`. */
  listAddons?: () => Promise<AddonSummary[]>;
  /** Optional community store + dev sideloading helpers for `--headless addon-search|addon-install|addon-uninstall|addon-reload`. */
  addonOps?: {
    fetchCommunityCatalog(): Promise<CommunityCatalogV3>;
    installCommunityAddon(id: string): Promise<AddonSummary>;
    installGitHubAddon(repoSpec: string): Promise<AddonSummary>;
    installLocalAddon(dirPath: string): Promise<AddonSummary | null>;
    uninstallAddon(id: string): Promise<void>;
    reloadAddon(id: string): Promise<AddonSummary>;
  };
  /** Sleep between device-code polls; tests inject an instant stub. */
  sleep?: (ms: number) => Promise<void>;
};

type Code = 0 | 1 | 2;

/** An epoch-seconds time as `YYYY-MM-DD` (UTC). */
const day = (s: number): string => new Date(s * 1000).toISOString().slice(0, 10);

/** The first line of `input`, trimmed (so a trailing \r goes too); '' when it ends with nothing. */
export function readStdinLine(input: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = '';
    const done = (): void => {
      input.off('data', onData);
      input.off('end', done);
      input.off('error', onError);
      // Let go of stdin, so a terminal or pipe left open does not keep the process alive.
      input.pause();
      resolve(buf.split('\n')[0].trim());
    };
    const onData = (chunk: Buffer | string): void => {
      buf += chunk.toString();
      if (buf.includes('\n')) done();
    };
    const onError = (e: Error): void => reject(e);
    input.on('data', onData);
    input.on('end', done);
    input.on('error', onError);
  });
}

function licenseLine(v: LicenseView): string {
  if (v.plan === null || v.paidUntil === null) return `licence: ${v.state}`;
  return `licence: ${v.state}, ${v.plan}, paid until ${day(v.paidUntil)}${v.email ? ` (${v.email})` : ''}`;
}

/** Reads the secret a command needs; null (after saying so) when stdin gave nothing. */
async function secret(d: CommandDeps, what: string): Promise<string | null> {
  const s = await d.readSecret();
  if (s !== '') return s;
  d.err(`no ${what} on stdin: pipe it in, e.g. read -rs K && printf '%s\\n' "$K" | chartwizard --headless …`);
  return null;
}

/** The extra-data line of `status`, for the active source: its key's mask, what it collects and how its last run ended. */
function extraLine(settings: SettingsView, status: AppStatus): string {
  if (settings.extraSource === 'invezgo') {
    const v = settings.invezgo;
    if (v === null) return 'invezgo: not set up';
    return `invezgo: key ${v.keyMask ?? 'none'}, collect ${v.settings.mode}, ${v.settings.history} sessions, last run ${status.invezgo.lastAttempt?.message ?? 'never'}`;
  }
  return artharaLine(settings.arthara, status.arthara);
}

/** The order-flow line of `status`: what is collected, how much is stored and how the last run ended, a failed or stopped one marked. */
export function orderflowLine(view: SettingsView['orderflow'], status: AppStatus['orderflow']): string {
  if (view === null) return 'order flow: not set up';
  const a = status.lastAttempt;
  const last = a === null ? 'never' : `${a.ended === 'failed' || a.ended === 'stopped' ? `${a.ended.toUpperCase()}: ` : ''}${a.message}`;
  return `order flow: collect ${view.settings.mode}, ${view.stored.stockSessions} stock-sessions stored, last run ${last}`;
}

/** The Arthara line of `status`: the key's mask, the brokers mode and how the last run ended. */
function artharaLine(view: SettingsView['arthara'], status: AppStatus['arthara']): string {
  if (view === null) return 'arthara: not set up';
  return `arthara: key ${view.keyMask ?? 'none'}, brokers ${view.settings.brokersMode}, flow ${view.settings.flowMode}, last run ${status.lastAttempt?.message ?? 'never'}`;
}

async function status(d: CommandDeps): Promise<Code> {
  const [license, settings, st, mcp] = await Promise.all([d.invoke.getLicense(), d.invoke.getSettings(), d.invoke.getStatus(), d.invoke.getMcp()]);
  d.out(licenseLine(license));
  d.out(`provider: ${settings.provider} (data notice ${st.noticeAccepted ? 'accepted' : 'not accepted'}), token ${settings.tokenMask ?? 'none'}`);
  d.out(st.lastRun === null ? 'last sync: never' : `last sync: ${st.lastRun.status}${st.lastRun.finished ? ` at ${st.lastRun.finished}` : ''}`);
  d.out(extraLine(settings, st));
  // Shown while order flow is collected, and after it was: a failed run must not read as nothing to say.
  const of = settings.orderflow ?? null;
  if (of !== null && (of.settings.mode !== 'off' || st.orderflow.lastAttempt !== null)) d.out(orderflowLine(of, st.orderflow));
  d.out(`AI agent access: ${mcp.enabled ? 'on' : 'off'}, changes ${mcp.write ? 'on' : 'off'}, last used ${mcp.lastUsed === null ? 'never' : new Date(mcp.lastUsed).toISOString()}`);
  d.out(`socket: ${d.socketPath}`);
  d.out('MCP config for the bot:');
  d.out(mcp.desktopConfig);
  return 0;
}

async function activate(d: CommandDeps): Promise<Code> {
  const key = await secret(d, 'licence key');
  if (key === null) return 2;
  const r = await d.invoke.activateLicense(key);
  if (r.ok) {
    const v = r.license;
    d.out(`activated: ${v.email}, ${v.plan}, paid until ${v.paidUntil === null ? '?' : day(v.paidUntil)}`);
    return 0;
  }
  if (r.error === 'device_limit') {
    d.err('activation failed: every device seat is in use');
    for (const dev of r.devices ?? []) d.err(`  ${dev.deviceId}  ${dev.name}  last seen ${day(dev.lastSeen)}`);
    d.err('free one with: chartwizard --headless release <device-id>');
    return 1;
  }
  d.err(`activation failed: ${r.error}`);
  return 1;
}

async function release(d: CommandDeps, deviceId: string): Promise<Code> {
  const key = await secret(d, 'licence key');
  if (key === null) return 2;
  const r = await d.invoke.releaseDevice(key, deviceId);
  if (!r.ok) {
    d.err(`release failed: ${r.error}`);
    return 1;
  }
  d.out(`released ${deviceId}; ${licenseLine(r.license)}`);
  return 0;
}

function provider(d: CommandDeps, id: string, accept: boolean): Code {
  if (!isProviderId(id)) {
    d.err(`unknown provider "${id}"`);
    return 2;
  }
  d.ctrl.setProvider(id);
  if (accept) d.ctrl.acceptNotice(id);
  d.out(`provider: ${id}`);
  if (!d.ctrl.noticeAccepted(id)) d.err(`${id}'s data notice is not accepted, so it will not sync: run provider ${id} --accept-notice`);
  return 0;
}

async function setToken(d: CommandDeps): Promise<Code> {
  const token = await secret(d, 'token');
  if (token === null) return 2;
  d.ctrl.saveToken(token);
  d.out('token saved');
  return 0;
}

/** Stores the Arthara key through the window's handler, which also records the agreement; `--accept-notice` is the user's yes to the notice. */
async function artharaKey(d: CommandDeps, accept: boolean): Promise<Code> {
  if (!accept) {
    d.err('the Arthara data notice is not accepted: run arthara-key --accept-notice');
    return 2;
  }
  const key = await secret(d, 'Arthara API key');
  if (key === null) return 2;
  await d.invoke.saveArtharaKey(key);
  d.out('arthara key saved');
  return 0;
}

/** Stores the Invezgo key as `artharaKey` stores Arthara's. */
async function invezgoKey(d: CommandDeps, accept: boolean): Promise<Code> {
  if (!accept) {
    d.err('the Invezgo data notice is not accepted: run invezgo-key --accept-notice');
    return 2;
  }
  const key = await secret(d, 'Invezgo API key');
  if (key === null) return 2;
  await d.invoke.saveInvezgoKey(key);
  d.out('invezgo key saved');
  return 0;
}

/** Prints the add-on's activation URL, for the owner to open in a browser elsewhere; the URL is printed unchanged, with its # part. */
async function artharaLink(d: CommandDeps): Promise<Code> {
  let url: string | null;
  try {
    url = await d.addonLink();
  } catch (e) {
    if (e instanceof RelayError && e.code === 'licence_required') {
      d.err('Activating needs a sign-in: run `chartwizard --headless login` or activate a licence first');
      return 1;
    }
    throw e;
  }
  if (url === null) {
    d.err('the Arthara live data add-on is not available in this build');
    return 1;
  }
  d.out(url);
  return 0;
}

async function login(d: CommandDeps): Promise<Code> {
  if (!d.account) {
    d.err('account sign-in is not available in this build');
    return 1;
  }
  const sleep = d.sleep ?? (ms => new Promise<void>(r => setTimeout(r, ms)));
  const start = await d.account.startDeviceLogin();
  d.out(`Open ${start.verificationUri} in any browser and enter code: ${start.userCode}`);
  d.out(`Waiting for approval (expires in ${Math.round(start.expiresIn / 60)} minutes)...`);
  const maxPolls = Math.max(1, Math.ceil(start.expiresIn / Math.max(1, start.interval)));
  for (let i = 0; i < maxPolls; i++) {
    await sleep(start.interval * 1000);
    const poll = await d.account.pollDeviceLogin(start.deviceCode);
    if (poll.status === 'approved') {
      const a = poll.account ?? d.account.view();
      d.out(`signed in: ${a.email ?? a.userId ?? 'account'} (device ${a.deviceId})`);
      return 0;
    }
    if (poll.status === 'expired' || poll.status === 'denied') {
      d.err(`sign-in ${poll.status}`);
      return 1;
    }
  }
  d.err('sign-in timed out');
  return 1;
}

function whoami(d: CommandDeps): Code {
  if (!d.account) {
    d.err('account service is not available in this build');
    return 1;
  }
  const a = d.account.view();
  if (!a.signedIn) {
    d.out(`not signed in (device ${a.deviceId})`);
    return 0;
  }
  d.out(`account: ${a.email ?? '(no email)'} (${a.userId ?? 'unknown'})`);
  d.out(`device: ${a.deviceId}`);
  const ents = Object.entries(a.entitlements);
  if (ents.length === 0) {
    d.out('entitlements: none');
  } else {
    for (const [id, ent] of ents) {
      d.out(`entitlement ${id}: ${ent.state} (${ent.plan}, paid until ${day(ent.paidUntil)})`);
    }
  }
  return 0;
}

function logout(d: CommandDeps): Code {
  if (!d.account) {
    d.err('account service is not available in this build');
    return 1;
  }
  d.account.signOut();
  d.out('signed out of Chartwizard account on this machine');
  return 0;
}

async function listAddonsCmd(d: CommandDeps): Promise<Code> {
  const items = d.listAddons ? await d.listAddons() : [];
  if (items.length === 0) {
    d.out('no add-ons registered');
    return 0;
  }
  for (const a of items) {
    d.out(`${a.manifest.id} (${a.manifest.tier})  state=${a.state}  mcp=${a.mcpReadAllowed ? 'ok' : 'restricted'}  caps=${a.manifest.capabilities.join(',')}`);
  }
  return 0;
}

/** Runs one command. A thrown handler error (no Pro, offline, no secure storage) prints its message alone and is exit 1. */
export async function runCommand(c: HeadlessCommand, d: CommandDeps): Promise<Code> {
  try {
    switch (c.cmd) {
      case 'status': return await status(d);
      case 'activate': return await activate(d);
      case 'release': return await release(d, c.deviceId);
      case 'provider': return provider(d, c.id, c.acceptNotice);
      case 'set-token': return await setToken(d);
      case 'arthara-key': return await artharaKey(d, c.acceptNotice);
      case 'invezgo-key': return await invezgoKey(d, c.acceptNotice);
      case 'arthara-link': return await artharaLink(d);
      case 'login': return await login(d);
      case 'whoami': return whoami(d);
      case 'logout': return logout(d);
      case 'addons': return await listAddonsCmd(d);
      case 'addon-search': {
        if (!d.addonOps) { d.err('community store is not available'); return 1; }
        const cat = await d.addonOps.fetchCommunityCatalog();
        const q = (c.query ?? '').trim().toLowerCase();
        const matches = cat.addons.filter(a =>
          q === '' || [a.id, a.name, a.publisher, a.description, ...a.tags, ...a.categories].some(s => s.toLowerCase().includes(q)));
        if (matches.length === 0) {
          d.out('no matching community add-ons');
          return 0;
        }
        for (const a of matches) {
          const ver = a.releases[0]?.version ?? '—';
          d.out(`${a.id} v${ver} by ${a.publisher} [${a.categories.join(',')}] — ${a.description}`);
        }
        return 0;
      }
      case 'addon-install': {
        if (!d.addonOps) { d.err('add-on installer is not available'); return 1; }
        const t = c.target;
        const summary = t.startsWith('local:')
          ? await d.addonOps.installLocalAddon(t.slice('local:'.length))
          : (t.startsWith('git:') || t.startsWith('https://github.com/') || t.includes('/'))
            ? await d.addonOps.installGitHubAddon(t)
            : await d.addonOps.installCommunityAddon(t);
        if (!summary) { d.err('install cancelled'); return 1; }
        d.out(`installed ${summary.manifest.id} v${summary.manifest.version} (${summary.state}, ${summary.trustLevel ?? 'local-dev'})`);
        return 0;
      }
      case 'addon-uninstall': {
        if (!d.addonOps) { d.err('add-on installer is not available'); return 1; }
        await d.addonOps.uninstallAddon(c.id);
        d.out(`uninstalled ${c.id}`);
        return 0;
      }
      case 'addon-reload': {
        if (!d.addonOps) { d.err('add-on installer is not available'); return 1; }
        const summary = await d.addonOps.reloadAddon(c.id);
        d.out(`reloaded ${summary.manifest.id} v${summary.manifest.version} (${summary.state})`);
        return 0;
      }
      case 'extra-source': {
        const v = await d.invoke.setExtraSource(c.source as ExtraSource);
        d.out(`extra data source: ${v.extraSource}`);
        return 0;
      }
      case 'mcp-write': {
        const v = await d.invoke.setMcpWrite(c.on);
        d.out(`changes by AI agents: ${v.write ? 'on' : 'off'}`);
        return 0;
      }
      case 'mcp': {
        const v = await d.invoke.setMcpEnabled(c.on);
        d.out(`AI agent access: ${v.enabled ? 'on' : 'off'}`);
        return 0;
      }
      case 'sign-out':
        await d.invoke.signOutLicense();
        d.out('signed out: this machine is on the free plan');
        return 0;
    }
  } catch (e) {
    d.err(e instanceof Error ? e.message : String(e));
    return 1;
  }
}
