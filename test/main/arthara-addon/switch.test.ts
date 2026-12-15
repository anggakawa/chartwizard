import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyAddonSwitch, createAddonSwitcher, readAddonEnabled } from '../../../src/main/arthara-addon/switch';
import { openDb, type Db } from '../../../src/main/db/open';
import { deleteSetting, getSetting, setSetting } from '../../../src/main/db/settings';
import { readArtharaSettings } from '../../../src/main/arthara/settings';
import { saveInvezgoKey } from '../../../src/main/invezgo/settings';
import { readOrderflowSettings, readOrderflowSource, writeOrderflowSettings } from '../../../src/main/orderflow/settings';
import { KEYS } from '../../../src/main/settings-keys';
import { fakeSafe } from '../../helpers/fake-safe';

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});

const picks = () => ({ brokers: getSetting(db, KEYS.extraSource), orderflow: getSetting(db, KEYS.orderflowSource), intraday: getSetting(db, KEYS.intradaySource) });

describe('applyAddonSwitch', () => {
  it('switches brokers, orderflow and intraday on activation and remembers previous', () => {
    setSetting(db, KEYS.extraSource, 'invezgo');
    setSetting(db, KEYS.intradaySource, 'yahoo');
    const r = applyAddonSwitch(db, fakeSafe, 'none', 'active');
    expect(r).toEqual({ switched: ['brokers', 'orderflow', 'prices'], restored: [] });
    expect(picks()).toEqual({ brokers: 'artharaAddon', orderflow: 'artharaAddon', intraday: 'artharaAddon' });
    expect(JSON.parse(getSetting(db, KEYS.artharaAddonPrevious) ?? 'null')).toEqual({
      brokers: 'invezgo', orderflow: null, intraday: 'yahoo', orderflowMode: null, sweepModes: { brokersMode: null, flowMode: null },
    });
  });

  it('keeps Invezgo order flow when an Invezgo key is saved', () => {
    saveInvezgoKey(db, fakeSafe, 'iz_test_key');
    setSetting(db, KEYS.orderflowSource, 'invezgo');
    const r = applyAddonSwitch(db, fakeSafe, 'none', 'active');
    expect(r.switched).toEqual(['brokers', 'prices']);
    expect(picks()).toEqual({ brokers: 'artharaAddon', orderflow: 'invezgo', intraday: 'artharaAddon' });
    expect(readOrderflowSource(db)).toBe('invezgo');
  });

  it('restores previous picks on expiry', () => {
    setSetting(db, KEYS.extraSource, 'invezgo');
    setSetting(db, KEYS.orderflowSource, 'invezgo');
    setSetting(db, KEYS.intradaySource, 'yahoo');
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    const r = applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(r).toEqual({ switched: [], restored: ['brokers', 'orderflow', 'prices'] });
    expect(picks()).toEqual({ brokers: 'invezgo', orderflow: 'invezgo', intraday: 'yahoo' });
    expect(getSetting(db, KEYS.artharaAddonPrevious)).toBeNull();
  });

  it('a pick that was unset before comes back unset', () => {
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(picks()).toEqual({ brokers: null, orderflow: null, intraday: null });
  });

  it('idempotent on repeated active', () => {
    setSetting(db, KEYS.extraSource, 'invezgo');
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    const saved = getSetting(db, KEYS.artharaAddonPrevious);
    expect(applyAddonSwitch(db, fakeSafe, 'active', 'active')).toEqual({ switched: [], restored: [] });
    expect(applyAddonSwitch(db, fakeSafe, 'active', 'grace')).toEqual({ switched: [], restored: [] });
    expect(getSetting(db, KEYS.artharaAddonPrevious)).toBe(saved);
    applyAddonSwitch(db, fakeSafe, 'grace', 'expired');
    expect(picks().brokers).toBe('invezgo');
  });

  it('a hand-made pick while active is kept if it is not the add-on', () => {
    setSetting(db, KEYS.extraSource, 'arthara');
    setSetting(db, KEYS.intradaySource, 'yahoo');
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    setSetting(db, KEYS.extraSource, 'invezgo');
    const r = applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(r.restored).toEqual(['orderflow', 'prices']);
    expect(picks()).toEqual({ brokers: 'invezgo', orderflow: null, intraday: 'yahoo' });
    expect(getSetting(db, KEYS.artharaAddonPrevious)).toBeNull();
  });

  it('turns order flow on when it moves it to the add-on, and puts the mode back on expiry', () => {
    expect(readOrderflowSettings(db).mode).toBe('off');
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    expect(readOrderflowSettings(db).mode).toBe('daily');
    expect(JSON.parse(getSetting(db, KEYS.artharaAddonPrevious) ?? 'null')).toMatchObject({ orderflowMode: null });
    applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(readOrderflowSettings(db).mode).toBe('off');
    expect(getSetting(db, KEYS.orderflowMode)).toBeNull();
  });

  it('an order flow already on keeps its mode, and expiry leaves it', () => {
    writeOrderflowSettings(db, { mode: 'daily' });
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    expect(JSON.parse(getSetting(db, KEYS.artharaAddonPrevious) ?? 'null')).not.toHaveProperty('orderflowMode');
    applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(readOrderflowSettings(db).mode).toBe('daily');
  });

  it('the mode is put back only while order flow is still the add-on', () => {
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    setSetting(db, KEYS.orderflowSource, 'invezgo');
    applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(readOrderflowSettings(db).mode).toBe('daily');
    expect(readOrderflowSource(db)).toBe('invezgo');
  });

  it('keeping Invezgo order flow leaves its mode alone', () => {
    saveInvezgoKey(db, fakeSafe, 'iz_test_key');
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    expect(readOrderflowSettings(db).mode).toBe('off');
    expect(JSON.parse(getSetting(db, KEYS.artharaAddonPrevious) ?? 'null')).not.toHaveProperty('orderflowMode');
  });

  const modes = () => { const s = readArtharaSettings(db); return { brokers: s.brokersMode, flow: s.flowMode }; };

  it('sweeps the whole market daily: broker summary and foreign flow go to Daily, and come back on expiry', () => {
    expect(modes()).toEqual({ brokers: 'open', flow: 'open' });
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    expect(modes()).toEqual({ brokers: 'daily', flow: 'daily' });
    applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(modes()).toEqual({ brokers: 'open', flow: 'open' });
    expect(getSetting(db, KEYS.artharaBrokersMode)).toBeNull();
    expect(getSetting(db, KEYS.artharaFlowMode)).toBeNull();
  });

  it('a stored open or off mode goes to Daily and is put back as it was', () => {
    setSetting(db, KEYS.artharaBrokersMode, 'off');
    setSetting(db, KEYS.artharaFlowMode, 'open');
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    expect(modes()).toEqual({ brokers: 'daily', flow: 'daily' });
    applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(getSetting(db, KEYS.artharaBrokersMode)).toBe('off');
    expect(getSetting(db, KEYS.artharaFlowMode)).toBe('open');
  });

  it('a sweep the user already chose is kept, and left alone on expiry', () => {
    setSetting(db, KEYS.artharaBrokersMode, 'weekly');
    setSetting(db, KEYS.artharaFlowMode, 'liquidDaily');
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    expect(modes()).toEqual({ brokers: 'weekly', flow: 'liquidDaily' });
    applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(modes()).toEqual({ brokers: 'weekly', flow: 'liquidDaily' });
  });

  it('a mode the user changed while serving is kept on expiry', () => {
    applyAddonSwitch(db, fakeSafe, 'none', 'active');
    setSetting(db, KEYS.artharaBrokersMode, 'weekly');
    applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(modes()).toEqual({ brokers: 'weekly', flow: 'open' });
  });

  it('a subscriber switched before this change gets Daily once, on the next serving state', () => {
    setSetting(db, KEYS.extraSource, 'artharaAddon');
    setSetting(db, KEYS.artharaAddonPrevious, JSON.stringify({ brokers: 'invezgo', orderflow: null, intraday: null }));
    expect(applyAddonSwitch(db, fakeSafe, 'active', 'active')).toEqual({ switched: [], restored: [] });
    expect(modes()).toEqual({ brokers: 'daily', flow: 'daily' });
    expect(JSON.parse(getSetting(db, KEYS.artharaAddonPrevious) ?? 'null')).toEqual({
      brokers: 'invezgo', orderflow: null, intraday: null, sweepModes: { brokersMode: null, flowMode: null },
    });
    // Once applied, a later change by hand is never overridden.
    setSetting(db, KEYS.artharaBrokersMode, 'open');
    applyAddonSwitch(db, fakeSafe, 'active', 'active');
    expect(modes()).toEqual({ brokers: 'open', flow: 'daily' });
    applyAddonSwitch(db, fakeSafe, 'active', 'expired');
    expect(getSetting(db, KEYS.extraSource)).toBe('invezgo');
    expect(modes()).toEqual({ brokers: 'open', flow: 'open' });
  });

  it('an old record whose broker pick the user moved off the add-on gets no Daily', () => {
    setSetting(db, KEYS.extraSource, 'arthara');
    setSetting(db, KEYS.artharaAddonPrevious, JSON.stringify({ brokers: null, orderflow: null, intraday: null }));
    applyAddonSwitch(db, fakeSafe, 'active', 'active');
    expect(modes()).toEqual({ brokers: 'open', flow: 'open' });
  });

  it('does nothing when it leaves nothing to restore', () => {
    deleteSetting(db, KEYS.artharaAddonPrevious);
    expect(applyAddonSwitch(db, fakeSafe, 'none', 'expired')).toEqual({ switched: [], restored: [] });
  });
});

describe('createAddonSwitcher', () => {
  it('an unreachable status between two active ones switches nothing', () => {
    setSetting(db, KEYS.extraSource, 'invezgo');
    const apply = vi.fn(applyAddonSwitch);
    const sw = createAddonSwitcher(db, fakeSafe, 'none', apply);
    sw('active');
    expect(apply).toHaveBeenCalledTimes(1);
    sw('unreachable');
    expect(apply).toHaveBeenCalledTimes(1);
    expect(picks().brokers).toBe('artharaAddon');
    sw('active');
    expect(apply).toHaveBeenLastCalledWith(db, fakeSafe, 'active', 'active');
    expect(picks().brokers).toBe('artharaAddon');
    sw('expired');
    expect(picks().brokers).toBe('invezgo');
  });

  it('a switch that throws is logged, never thrown at the caller (whose status push and stream sync still run)', () => {
    const warn = vi.fn();
    const sw = createAddonSwitcher(db, fakeSafe, 'none', () => { throw new Error('disk full'); }, warn);
    expect(() => sw('active')).not.toThrow();
    expect(warn).toHaveBeenCalledWith('the add-on could not switch the data sources: disk full');
  });

  it('a first active after start-up applies the switch', () => {
    const sw = createAddonSwitcher(db, fakeSafe);
    sw('active');
    expect(picks().brokers).toBe('artharaAddon');
  });
});

describe('readAddonEnabled', () => {
  it('is on by default and off only when stored as 0', () => {
    expect(readAddonEnabled(db)).toBe(true);
    setSetting(db, KEYS.artharaAddonEnabled, '1');
    expect(readAddonEnabled(db)).toBe(true);
    setSetting(db, KEYS.artharaAddonEnabled, '0');
    expect(readAddonEnabled(db)).toBe(false);
    deleteSetting(db, KEYS.artharaAddonEnabled);
    expect(readAddonEnabled(db)).toBe(true);
  });
});
