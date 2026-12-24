import { Readable } from 'node:stream';
import { RelayError } from '../../../src/main/arthara-addon/relay-client';
import { beforeEach, expect, it, vi } from 'vitest';
import { readStdinLine, runCommand, type CommandDeps } from '../../../src/main/headless/commands';
import type { AppStatus, McpView, SettingsView } from '../../../src/shared/ipc';
import type { LicenseResult, LicenseView } from '../../../src/shared/license';

const SOCKET = '/var/lib/chartwizard/mcp.sock';
const PAID_UNTIL = 1798675200;   // 2026-12-31
const LAST_SEEN = 1793491200;    // 2026-11-01

const proView: LicenseView = {
  state: 'active', email: 'a@b.c', plan: 'yearly', paidUntil: PAID_UNTIL, validUntil: PAID_UNTIL, deviceId: 'vps-1', key: 'IDXC-SECRET',
};
const freeView: LicenseView = { state: 'none', email: null, plan: null, paidUntil: null, validUntil: null, deviceId: 'vps-1', key: null };

let outLines: string[];
let errLines: string[];
let invoke: { [K in keyof CommandDeps['invoke']]: ReturnType<typeof vi.fn> };
/** The controller's provider and token rules, recorded: the command must go through them, not around them. */
let ctrl: { [K in keyof CommandDeps['ctrl']]: ReturnType<typeof vi.fn> };
let accepted: boolean;

beforeEach(() => {
  accepted = false;
  ctrl = {
    setProvider: vi.fn(),
    acceptNotice: vi.fn(() => { accepted = true; }),
    noticeAccepted: vi.fn(() => accepted),
    saveToken: vi.fn(),
  };
  outLines = [];
  errLines = [];
  invoke = {
    getStatus: vi.fn(async (): Promise<Partial<AppStatus>> => ({
      provider: 'eodhd', noticeAccepted: true, lastRun: { status: 'ok', message: null, finished: '2026-11-03T10:00:00.000Z' },
      arthara: { running: false, calls: 0, done: 0, total: 0, lastAttempt: null, flowVersion: 0 },
    })),
    getSettings: vi.fn(async (): Promise<Partial<SettingsView>> => ({ provider: 'eodhd', hasToken: true, tokenMask: '••••••••1234', arthara: null })),
    saveArtharaKey: vi.fn(async (): Promise<Partial<SettingsView>> => ({})),
    saveInvezgoKey: vi.fn(async (): Promise<Partial<SettingsView>> => ({})),
    setExtraSource: vi.fn(async (source: string): Promise<Partial<SettingsView>> => ({ extraSource: source as 'arthara' | 'invezgo' })),
    getLicense: vi.fn(async () => proView),
    activateLicense: vi.fn(async (): Promise<LicenseResult> => ({ ok: true, license: proView })),
    releaseDevice: vi.fn(async (): Promise<LicenseResult> => ({ ok: true, license: proView })),
    signOutLicense: vi.fn(async () => freeView),
    getMcp: vi.fn(async (): Promise<McpView> => ({ enabled: true, write: false, lastUsed: null, desktopConfig: '{"mcpServers":{"chartwizard":{}}}', codeCommand: 'claude mcp add …' })),
    setMcpWrite: vi.fn(async (on: boolean): Promise<McpView> => ({ enabled: true, write: on, lastUsed: null, desktopConfig: '{}', codeCommand: '' })),
    setMcpEnabled: vi.fn(async (on: boolean): Promise<McpView> => ({ enabled: on, write: false, lastUsed: null, desktopConfig: '{}', codeCommand: '' })),
  };
});

const URL_WITH_HASH = 'https://arthara.example/partner/link#one-time-token';

function deps(o: { secret?: string; addonLink?: CommandDeps['addonLink'] } = {}): CommandDeps {
  return {
    invoke: invoke as unknown as CommandDeps['invoke'],
    ctrl: ctrl as unknown as CommandDeps['ctrl'],
    readSecret: async () => o.secret ?? '',
    out: line => outLines.push(line),
    err: line => errLines.push(line),
    socketPath: SOCKET,
    addonLink: o.addonLink ?? (async () => URL_WITH_HASH),
  };
}

it('readStdinLine trims, stops at the first line, and gives "" for empty input', async () => {
  expect(await readStdinLine(Readable.from(['IDXC-7KQ2\r\nignored\n']))).toBe('IDXC-7KQ2');
  expect(await readStdinLine(Readable.from(['IDXC-', '7KQ2\n']))).toBe('IDXC-7KQ2');
  expect(await readStdinLine(Readable.from(['  tok  ']))).toBe('tok');
  expect(await readStdinLine(Readable.from([]))).toBe('');
});

it('activate reads the key from stdin and reports the plan', async () => {
  expect(await runCommand({ cmd: 'activate' }, deps({ secret: 'IDXC-7KQ2' }))).toBe(0);
  expect(invoke.activateLicense).toHaveBeenCalledWith('IDXC-7KQ2');
  expect(outLines).toEqual(['activated: a@b.c, yearly, paid until 2026-12-31']);
});

it('an empty secret is a usage error and calls nothing', async () => {
  expect(await runCommand({ cmd: 'activate' }, deps({ secret: '' }))).toBe(2);
  expect(await runCommand({ cmd: 'set-token' }, deps({ secret: '' }))).toBe(2);
  expect(invoke.activateLicense).not.toHaveBeenCalled();
  expect(errLines).toHaveLength(2);
});

it('a full device limit lists the devices and suggests release', async () => {
  invoke.activateLicense.mockResolvedValue({
    ok: false, error: 'device_limit', devices: [{ deviceId: 'd1', name: 'laptop', lastSeen: LAST_SEEN }], license: freeView,
  } satisfies LicenseResult);
  expect(await runCommand({ cmd: 'activate' }, deps({ secret: 'K' }))).toBe(1);
  expect(errLines.join('\n')).toMatch(/d1\s+laptop\s+last seen 2026-11-01/);
  expect(errLines.at(-1)).toBe('free one with: chartwizard --headless release <device-id>');
});

it('any other activation failure names the error', async () => {
  invoke.activateLicense.mockResolvedValue({ ok: false, error: 'key_not_found', license: freeView } satisfies LicenseResult);
  expect(await runCommand({ cmd: 'activate' }, deps({ secret: 'K' }))).toBe(1);
  expect(errLines).toEqual(['activation failed: key_not_found']);
});

it('release passes the stdin key and the device id', async () => {
  expect(await runCommand({ cmd: 'release', deviceId: 'd1' }, deps({ secret: 'K' }))).toBe(0);
  expect(invoke.releaseDevice).toHaveBeenCalledWith('K', 'd1');
});

it('sign-out drops the licence', async () => {
  expect(await runCommand({ cmd: 'sign-out' }, deps())).toBe(0);
  expect(invoke.signOutLicense).toHaveBeenCalled();
  expect(outLines).toEqual(['signed out: this machine is on the free plan']);
});

it('provider goes through the controller and warns while the notice is not accepted', async () => {
  expect(await runCommand({ cmd: 'provider', id: 'eodhd', acceptNotice: false }, deps())).toBe(0);
  expect(ctrl.setProvider).toHaveBeenCalledWith('eodhd');
  expect(ctrl.acceptNotice).not.toHaveBeenCalled();
  expect(errLines.join()).toMatch(/--accept-notice/);
});

it('provider --accept-notice accepts it through the controller; an unknown id is usage', async () => {
  expect(await runCommand({ cmd: 'provider', id: 'eodhd', acceptNotice: true }, deps())).toBe(0);
  expect(ctrl.acceptNotice).toHaveBeenCalledWith('eodhd');
  expect(errLines).toEqual([]);
  expect(await runCommand({ cmd: 'provider', id: 'nope', acceptNotice: false }, deps())).toBe(2);
  expect(ctrl.setProvider).toHaveBeenCalledTimes(1);
});

it('set-token saves through the controller and never prints the token', async () => {
  expect(await runCommand({ cmd: 'set-token' }, deps({ secret: 'tok-1234' }))).toBe(0);
  expect(ctrl.saveToken).toHaveBeenCalledWith('tok-1234');
  expect([...outLines, ...errLines].join()).not.toContain('tok-1234');
});

it("set-token for a provider that needs none fails with the controller's message", async () => {
  ctrl.saveToken.mockImplementation(() => { throw new Error('Yahoo Finance needs no API token.'); });
  expect(await runCommand({ cmd: 'set-token' }, deps({ secret: 'tok-1234' }))).toBe(1);
  expect(errLines).toEqual(['Yahoo Finance needs no API token.']);
});

it("mcp on without Pro fails with the handler's message", async () => {
  invoke.setMcpEnabled.mockRejectedValue(new Error('This needs Chartwizard Pro'));
  expect(await runCommand({ cmd: 'mcp', on: true }, deps())).toBe(1);
  expect(errLines).toEqual(['This needs Chartwizard Pro']);
});

it('mcp on reports the new state', async () => {
  expect(await runCommand({ cmd: 'mcp', on: true }, deps())).toBe(0);
  expect(invoke.setMcpEnabled).toHaveBeenCalledWith(true);
  expect(outLines).toEqual(['AI agent access: on']);
});

it('status prints the bot config and never the licence key or token', async () => {
  expect(await runCommand({ cmd: 'status' }, deps())).toBe(0);
  const all = outLines.join('\n');
  expect(all).not.toContain('IDXC-SECRET');
  expect(all).toContain('••••••••1234');
  expect(all).toContain('"mcpServers"');
  expect(all).toContain(SOCKET);
  expect(all).toContain('paid until 2026-12-31');
});

it('arthara-key without the flag stores nothing and exits 2', async () => {
  expect(await runCommand({ cmd: 'arthara-key', acceptNotice: false }, deps({ secret: 'ak_live_abc1b2' }))).toBe(2);
  expect(invoke.saveArtharaKey).not.toHaveBeenCalled();
  expect(errLines).toEqual(['the Arthara data notice is not accepted: run arthara-key --accept-notice']);
  expect(outLines).toEqual([]);
});

it('arthara-key with the flag saves the key read from stdin and never prints it', async () => {
  expect(await runCommand({ cmd: 'arthara-key', acceptNotice: true }, deps({ secret: 'ak_live_abc1b2' }))).toBe(0);
  expect(invoke.saveArtharaKey).toHaveBeenCalledWith('ak_live_abc1b2');
  expect(outLines).toEqual(['arthara key saved']);
  expect([...outLines, ...errLines].join()).not.toContain('ak_live_abc1b2');
});

it('arthara-key with an empty stdin is a usage error and saves nothing', async () => {
  expect(await runCommand({ cmd: 'arthara-key', acceptNotice: true }, deps({ secret: '' }))).toBe(2);
  expect(invoke.saveArtharaKey).not.toHaveBeenCalled();
});

it('a rejected arthara key prints the handler message and not the key', async () => {
  invoke.saveArtharaKey.mockRejectedValue(new Error('The API key holds a space or a control character.'));
  expect(await runCommand({ cmd: 'arthara-key', acceptNotice: true }, deps({ secret: 'ak live' }))).toBe(1);
  expect(errLines).toEqual(['The API key holds a space or a control character.']);
});

it('status names the Arthara key and the last run', async () => {
  await runCommand({ cmd: 'status' }, deps());
  expect(outLines).toContain('arthara: not set up');
  outLines.length = 0;
  invoke.getSettings.mockResolvedValue({
    provider: 'eodhd', hasToken: true, tokenMask: '••••••••1234',
    arthara: { keyMask: '••••••••c1b2', settings: { brokersMode: 'open', flowMode: 'weekly' } },
  });
  invoke.getStatus.mockResolvedValue({
    provider: 'eodhd', noticeAccepted: true, lastRun: null,
    arthara: { running: false, calls: 0, done: 0, total: 0, lastAttempt: { message: 'done: 12 stocks' } },
  });
  await runCommand({ cmd: 'status' }, deps());
  expect(outLines).toContain('arthara: key ••••••••c1b2, brokers open, flow weekly, last run done: 12 stocks');
  invoke.getStatus.mockResolvedValue({ provider: 'eodhd', noticeAccepted: true, lastRun: null, arthara: { lastAttempt: null } });
  invoke.getSettings.mockResolvedValue({ provider: 'eodhd', hasToken: true, tokenMask: null, arthara: { keyMask: null, settings: { brokersMode: 'open', flowMode: 'off' } } });
  outLines.length = 0;
  await runCommand({ cmd: 'status' }, deps());
  expect(outLines).toContain('arthara: key none, brokers open, flow off, last run never');
});

it('status names how the last order-flow run ended, and marks one that failed', async () => {
  const view = { settings: { mode: 'daily', liquidCount: 150 }, stored: { stockSessions: 0, stocks: 0, first: null, through: null } };
  const message = 'order flow refused: Invezgo rejects the limit of the request';
  invoke.getSettings.mockResolvedValue({ provider: 'eodhd', hasToken: true, tokenMask: null, arthara: null, orderflow: view });
  invoke.getStatus.mockResolvedValue({ provider: 'eodhd', noticeAccepted: true, lastRun: null, arthara: { lastAttempt: null }, orderflow: { lastAttempt: { ended: 'failed', message } } });
  await runCommand({ cmd: 'status' }, deps());
  expect(outLines).toContain(`order flow: collect daily, 0 stock-sessions stored, last run FAILED: ${message}`);
  outLines.length = 0;
  invoke.getStatus.mockResolvedValue({ provider: 'eodhd', noticeAccepted: true, lastRun: null, arthara: { lastAttempt: null }, orderflow: { lastAttempt: { ended: 'done', message: '180 stocks of 2026-11-19, 540 calls' } } });
  await runCommand({ cmd: 'status' }, deps());
  expect(outLines).toContain('order flow: collect daily, 0 stock-sessions stored, last run 180 stocks of 2026-11-19, 540 calls');
});

it('arthara-link prints the link URL unchanged', async () => {
  expect(await runCommand({ cmd: 'arthara-link' }, deps())).toBe(0);
  expect(outLines).toEqual([URL_WITH_HASH]);
  expect(errLines).toEqual([]);
});

it('arthara-link exits non-zero with a plain message when the licence is missing or the switch is off', async () => {
  const licence = deps({ addonLink: async () => { throw new RelayError('licence_required'); } });
  expect(await runCommand({ cmd: 'arthara-link' }, licence)).toBe(1);
  expect(errLines).toEqual(['Activating needs a sign-in: run `chartwizard --headless login` or activate a licence first']);
  expect(outLines).toEqual([]);
  errLines = [];
  const off = deps({ addonLink: async () => null });
  expect(await runCommand({ cmd: 'arthara-link' }, off)).toBe(1);
  expect(errLines).toEqual(['the Arthara live data add-on is not available in this build']);
  expect(outLines).toEqual([]);
});
