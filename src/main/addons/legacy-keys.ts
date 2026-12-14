// Backward-compatible mapping between namespaced add-on settings (`addon.<addonId>.<field>`)
// and legacy v0.8.0 keys in `market.sqlite`'s `settings` table so existing user databases need zero migration.
import { ADDON_IDS, type AddonId } from '../../shared/addon-sdk';
import { KEYS, noticeKey, tokenKey } from '../settings-keys';

const LEGACY_SETTINGS: Partial<Record<AddonId, Record<string, string>>> = {
  [ADDON_IDS.eodhd]: {
    token: tokenKey('eodhd'),
  },
  [ADDON_IDS.idxFlow]: {
    enabled: KEYS.flowEnabled,
    startDate: KEYS.flowStart,
    lastAttempt: KEYS.flowAttempt,
  },
  [ADDON_IDS.artharaByok]: {
    apiKey: KEYS.artharaKey,
    brokersMode: KEYS.artharaBrokersMode,
    flowMode: KEYS.artharaFlowMode,
    liquidMin: KEYS.artharaLiquidMin,
    history: KEYS.artharaBrokersHistory,
    reserve: KEYS.artharaReserve,
  },
  [ADDON_IDS.invezgoByok]: {
    apiKey: KEYS.invezgoKey,
    mode: KEYS.invezgoMode,
    history: KEYS.invezgoHistory,
    reserve: KEYS.invezgoReserve,
    orderflowMode: KEYS.orderflowMode,
    orderflowLiquidCount: KEYS.orderflowLiquidCount,
  },
  [ADDON_IDS.artharaLive]: {
    enabled: KEYS.artharaAddonEnabled,
    calls: KEYS.artharaAddonCalls,
    decisive: KEYS.artharaAddonDecisive,
    previous: KEYS.artharaAddonPrevious,
  },
  [ADDON_IDS.liveBridge]: {
    enabled: KEYS.liveBridgeEnabled,
    port: KEYS.liveBridgePort,
    token: KEYS.liveBridgeToken,
  },
};

const LEGACY_NOTICES: Partial<Record<AddonId, string>> = {
  [ADDON_IDS.eodhd]: noticeKey('eodhd'),
  [ADDON_IDS.yahoo]: noticeKey('yahoo'),
  [ADDON_IDS.idxFlow]: KEYS.flowNotice,
  [ADDON_IDS.artharaByok]: KEYS.artharaNotice,
  [ADDON_IDS.invezgoByok]: KEYS.invezgoNotice,
};

/** Resolves the SQLite `settings.key` for an add-on's field, preserving v0.8.0 keys when mapped. */
export function resolveAddonSettingKey(addonId: AddonId, field: string): string {
  const mapped = LEGACY_SETTINGS[addonId]?.[field];
  return mapped ?? `addon.${addonId}.${field}`;
}

/** Resolves the SQLite `settings.key` for an add-on's legal notice consent version. */
export function resolveAddonNoticeKey(addonId: AddonId): string {
  return LEGACY_NOTICES[addonId] ?? `addon.${addonId}.noticeAccepted`;
}

/** Resolves the SQLite `settings.key` for an add-on's enabled/disabled toggle. */
export function resolveAddonEnabledKey(addonId: AddonId): string {
  if (addonId === ADDON_IDS.artharaLive) return KEYS.artharaAddonEnabled;
  if (addonId === ADDON_IDS.idxFlow) return KEYS.flowEnabled;
  if (addonId === ADDON_IDS.liveBridge) return KEYS.liveBridgeEnabled;
  return `addon.${addonId}.enabled`;
}

/** Resolves the SQLite `settings.key` for a capability's bound add-on ID. */
export function resolveCapabilityBindingKey(capability: string): string {
  return `addon.binding.${capability}`;
}
