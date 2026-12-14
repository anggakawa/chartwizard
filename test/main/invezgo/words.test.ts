// The words that name the active extra-data source, and the headless commands that set it up.
import { describe, expect, it, vi } from 'vitest';
import { parseRunMode } from '../../../src/main/headless/args';
import { runCommand, type CommandDeps } from '../../../src/main/headless/commands';
import { footerText, stateText } from '../../../src/renderer/chart/brokers-text';
import { rotationCredit, unavailableText } from '../../../src/renderer/rotation/unavailable-text';
import { brokersFootnote, flowFootnote, screenerVersion } from '../../../src/renderer/screener/screen';
import type { AppStatus, SettingsView } from '../../../src/shared/ipc';
import type { InvezgoAttempt } from '../../../src/shared/invezgo';

const attempt: InvezgoAttempt = { at: 77, calls: 381, sessions: 2, missing: 0, notReady: null, ended: 'done', message: '2 sessions, 381 calls' };
const idle = { running: false, calls: 0, done: 0, total: 0 };

describe('the words under Invezgo', () => {
  it('name Invezgo where a key is missing, and Arthara by default', () => {
    expect(stateText('noKey', 'invezgo')).toBe('Add your Invezgo key in Settings.');
    expect(stateText('noKey')).toBe('Add your Arthara key in Settings.');
    expect(stateText('off', 'invezgo')).toBe('Broker summary is off. Turn it on in Settings.');
    expect(unavailableText('noKey', 'invezgo')).toBe('Broker flow reads the broker summary Invezgo publishes. Add your Invezgo key to collect it.');
    expect(unavailableText('off', 'invezgo')).toBe('Broker data is switched off. Turn on daily collection under Invezgo to collect it.');
    expect(unavailableText('empty', 'invezgo')).toBe('No broker rows are stored yet. They arrive with the next Invezgo run.');
    expect(unavailableText('off')).toBe('Broker data is switched off. Choose a Brokers mode under Arthara to collect it.');
  });

  it('name Invezgo under the Screener', () => {
    expect(flowFootnote(true, { enabled: true, through: 20261119, missing: 0, arthara: true }, 'invezgo'))
      .toBe('Foreign flow through 2026-11-19; figures from idx.co.id are estimates, figures from Invezgo are exact.');
    expect(brokersFootnote(true, { enabled: false, through: null, stale: 0 }, 'invezgo'))
      .toBe('Broker summary is off: add your Invezgo key in Settings to fill those columns.');
    expect(brokersFootnote(true, { enabled: true, through: 20261119, stale: 0 }, 'invezgo')).toBe('Broker summary from Invezgo through 2026-11-19.');
  });

  it('ask the Screener for its rows again after an Invezgo run', () => {
    const arthara = { ...idle, lastAttempt: null, flowVersion: 2 };
    expect(screenerVersion({ arthara })).toBe('2:0');
    expect(screenerVersion({ arthara, invezgo: { ...idle, lastAttempt: null } })).toBe('2:0');
    expect(screenerVersion({ arthara, invezgo: { ...idle, lastAttempt: attempt } })).toBe('2:0:77');
  });
});

describe('the headless commands', () => {
  it('parse invezgo-key and extra-source', () => {
    expect(parseRunMode(['--headless', 'invezgo-key', '--accept-notice'])).toEqual({ kind: 'command', command: { cmd: 'invezgo-key', acceptNotice: true } });
    expect(parseRunMode(['--headless', 'invezgo-key', 'ivz_secret'])).toEqual({ kind: 'usage', message: 'invezgo-key reads the key from stdin, not an argument' });
    expect(parseRunMode(['--headless', 'extra-source', 'invezgo'])).toEqual({ kind: 'command', command: { cmd: 'extra-source', source: 'invezgo' } });
    expect(parseRunMode(['--headless', 'extra-source', 'both'])).toEqual({ kind: 'usage', message: 'extra-source needs arthara, invezgo or artharaAddon' });
    expect(parseRunMode(['--headless', 'extra-source'])).toMatchObject({ kind: 'usage' });
    expect(parseRunMode(['--headless', 'status', '--accept-notice']))
      .toEqual({ kind: 'usage', message: '--accept-notice goes with provider, arthara-key and invezgo-key only' });
  });

  const deps = (over: Partial<CommandDeps['invoke']> = {}, secret = 'ivz_secret') => {
    const out: string[] = [], err: string[] = [];
    const invoke = {
      saveInvezgoKey: vi.fn(async () => ({})), setExtraSource: vi.fn(async (source: string) => ({ extraSource: source })), ...over,
    } as unknown as CommandDeps['invoke'];
    const d = { invoke, ctrl: {}, readSecret: async () => secret, out: (l: string) => out.push(l), err: (l: string) => err.push(l), socketPath: 'sock' } as unknown as CommandDeps;
    return { d, out, err, invoke };
  };

  it('store the Invezgo key only with the notice accepted, and never print it', async () => {
    const no = deps();
    expect(await runCommand({ cmd: 'invezgo-key', acceptNotice: false }, no.d)).toBe(2);
    expect(no.err).toEqual(['the Invezgo data notice is not accepted: run invezgo-key --accept-notice']);
    expect(no.invoke.saveInvezgoKey).not.toHaveBeenCalled();
    const yes = deps();
    expect(await runCommand({ cmd: 'invezgo-key', acceptNotice: true }, yes.d)).toBe(0);
    expect(yes.invoke.saveInvezgoKey).toHaveBeenCalledWith('ivz_secret');
    expect(yes.out).toEqual(['invezgo key saved']);
  });

  it('set the source', async () => {
    const x = deps();
    expect(await runCommand({ cmd: 'extra-source', source: 'invezgo' }, x.d)).toBe(0);
    expect(x.invoke.setExtraSource).toHaveBeenCalledWith('invezgo');
    expect(x.out).toEqual(['extra data source: invezgo']);
  });

  it('print one extra-data line for the active source in status', async () => {
    const settings = {
      provider: 'eodhd', tokenMask: null, arthara: null, extraSource: 'invezgo',
      invezgo: { keyMask: '••••••••_key', settings: { mode: 'daily', history: 60, reserve: 2000 } },
    } as unknown as SettingsView;
    const status = { noticeAccepted: true, lastRun: null, arthara: { lastAttempt: null }, invezgo: { lastAttempt: attempt } } as unknown as AppStatus;
    const x = deps({
      getSettings: vi.fn(async () => settings), getStatus: vi.fn(async () => status),
      getLicense: vi.fn(async () => ({ state: 'none', plan: null, paidUntil: null })), getMcp: vi.fn(async () => ({ enabled: false, lastUsed: null, desktopConfig: '{}' })),
    } as unknown as Partial<CommandDeps['invoke']>);
    expect([await runCommand({ cmd: 'status' }, x.d), x.err]).toEqual([0, []]);
    expect(x.out).toContain('invezgo: key ••••••••_key, collect daily, 60 sessions, last run 2 sessions, 381 calls');
    expect(x.out.some((l) => l.startsWith('arthara:'))).toBe(false);
  });
});

describe('the add-on as a source', () => {
  it('is named like the picker names it', () => {
    expect(stateText('noKey', 'artharaAddon')).toBe('Activate Arthara live (add-on) in Settings.');
    expect(unavailableText('noKey', 'artharaAddon')).toContain('Activate the add-on in Settings');
  });

  it('brokers, screener and rotation footnotes include "Data: Arthara" for both arthara and artharaAddon', () => {
    for (const source of ['arthara', 'artharaAddon'] as const) {
      expect(footerText(20261119, 60, 60, source)).toBe('Through 2026-11-19 · 60 sessions · Data: Arthara');
      expect(brokersFootnote(true, { enabled: true, through: 20261119, stale: 0 }, source)).toMatch(/ Data: Arthara$/);
      expect(flowFootnote(true, { enabled: true, through: 20261119, missing: 0, arthara: true }, source)).toMatch(/ Data: Arthara$/);
      expect(rotationCredit(source)).toBe('Data: Arthara');
    }
    expect(footerText(20261119, 60, 60, 'invezgo')).toBe('Through 2026-11-19 · 60 sessions');
    expect(brokersFootnote(true, { enabled: true, through: 20261119, stale: 0 }, 'invezgo')).not.toContain('Data: Arthara');
    expect(rotationCredit('invezgo')).toBe('');
  });
});
