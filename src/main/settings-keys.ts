import type { ProviderId } from '../shared/providers';

/** Keys in the `settings` table owned by the app. (`patterns.scan.*` belongs to the sync layer.) */
export const KEYS = {
  /** The `ProviderId` syncs download from. */
  provider: 'provider.active',
  /** The `ProviderId` crypto (CC) syncs download from; '' or unknown: the active provider. */
  cryptoProvider: 'provider.CC',
  /** 'HH:MM' in WIB, 17:00 or later. */
  autoTime: 'sync.autoTime',
  /** JSON `Partial<EngineConfig>`. */
  engineOverrides: 'engine.overrides',
  /** JSON `string[]`. */
  watchlist: 'watchlist',
  /** JSON `Screen[]`: the user's own screener screens. */
  savedScreens: 'screener.saved',
  /** The Sectors tab's liquidity threshold in rupiah, one of `SECTOR_MIN_VALUES`, as a decimal string. */
  sectorMinValue: 'sectors.minValue',
  /** The Sectors tab's IDX-IC level, one of `SECTOR_LEVELS`. */
  sectorLevel: 'sectors.level',
  /** The signed Pro licence token the server issued for this device. */
  licenseToken: 'license.token',
  /** This device's id for licensing: a UUID made on first use, stored as base64 of its safeStorage ciphertext (plain text only without encryption). */
  licenseDeviceId: 'license.deviceId',
  /** The newest time the app has seen, in Unix seconds as a decimal string; a clock set back before it is caught. */
  licenseLastSeen: 'license.lastSeen',
  /** The licence key this PC activated with, stored like `licenseDeviceId`; deleted with the token. */
  licenseKey: 'license.key',
  /** 'off' when the user turned automatic update checks off; any other value, or none, is on. */
  autoUpdate: 'update.auto',
  /** 'off' when the user turned automatic add-on updates off; any other value, or none, is on. */
  addonAutoUpdate: 'addons.autoUpdate',
  /** 'on' when Developer Mode is enabled (local folder & direct GitHub sideloading + hot-reload); off by default. */
  addonDevMode: 'addons.devMode',
  /** 'on' when AI agents may read the app's data over MCP (Pro only to turn on); any other value, or none, is off. */
  mcpEnabled: 'mcp.enabled',
  /** 'on' when AI agents may also change things: paper orders, journal, watchlist, screens, alerts, sync; any other value, or none, is off. */
  mcpWrite: 'mcp.write',
  /** JSON `PriceAlert[]`. */
  priceAlerts: 'alerts.price',
  /** 'on' when foreign flow is turned on; any other value, or none, is off. */
  flowEnabled: 'flow.enabled',
  /** The `FLOW_NOTICE_VERSION` the user agreed to; any other value, or none, is not agreed. */
  flowNotice: 'flow.noticeAccepted',
  /** The first date (`yyyymmdd`) foreign flow is wanted from, as a decimal string. */
  flowStart: 'flow.startDate',
  /** JSON `FlowAttempt`: the newest sync step's outcome. */
  flowAttempt: 'flow.lastAttempt',
  /** The Arthara API key: base64 of its safeStorage ciphertext. */
  artharaKey: 'arthara.key',
  /** The `ARTHARA_NOTICE_VERSION` the user agreed to; any other value, or none, is not agreed. */
  artharaNotice: 'arthara.noticeAccepted',
  /** An `ArtharaMode` for broker summary; any other value, or none, is `open`. */
  artharaBrokersMode: 'arthara.brokers.mode',
  /** An `ArtharaMode` for foreign flow; any other value, or none, is `open`. */
  artharaFlowMode: 'arthara.flow.mode',
  /** The rupiah a day that makes a stock liquid, one of `SECTOR_MIN_VALUES`, as a decimal string. */
  artharaLiquidMin: 'arthara.liquidMin',
  /** The sessions of broker history to collect, one of `BROKER_HISTORIES`, as a decimal string. */
  artharaBrokersHistory: 'arthara.brokers.history',
  /** The Market requests a sweep must leave untouched, as a decimal string. */
  artharaReserve: 'arthara.reserve',
  /** A `FundamentalsSource`; any other value, or none, is `prices`. */
  fundamentalsSource: 'fundamentals.source',
  /** The `ExtraSource` that collects broker summary and exact foreign flow; any other value, or none, is `arthara`. */
  extraSource: 'extra.source',
  /** The Invezgo API key: base64 of its safeStorage ciphertext. */
  invezgoKey: 'invezgo.key',
  /** The `INVEZGO_NOTICE_VERSION` the user agreed to; any other value, or none, is not agreed. */
  invezgoNotice: 'invezgo.noticeAccepted',
  /** An `InvezgoMode`; any other value, or none, is `off`. */
  invezgoMode: 'invezgo.mode',
  /** The newest sessions to keep stored, one of `INVEZGO_HISTORIES`, as a decimal string. */
  invezgoHistory: 'invezgo.history',
  /** The requests of the month's quota a run must leave untouched, as a decimal string. */
  invezgoReserve: 'invezgo.reserve',
  /** An `OrderflowMode`; any other value, or none, is `off`. */
  orderflowMode: 'orderflow.mode',
  /** How many of the most traded stocks order flow is collected for, one of `ORDERFLOW_LIQUID_COUNTS`, as a decimal string. */
  orderflowLiquidCount: 'orderflow.liquidCount',
  /** 'on' when the local 127.0.0.1 HTTP live feed is enabled; any other value, or none, is off. */
  liveBridgeEnabled: 'liveBridge.enabled',
  /** Localhost TCP port for the HTTP live feed, as a decimal string. */
  liveBridgePort: 'liveBridge.port',
  /** Random shared token required in `X-Bridge-Token` by the HTTP live feed. */
  liveBridgeToken: 'liveBridge.token',
  /** '0' to hide the Arthara live data add-on; any other value, or none, is on. */
  artharaAddonEnabled: 'artharaAddon.enabled',
  /** The JSON of the brokers, order-flow and intraday picks that were in use before the add-on took over, restored when it stops serving. */
  artharaAddonPrevious: 'artharaAddon.previous',
  /** The JSON `{ day, calls }` of the add-on's relay calls in the WIB day `day` (YYYY-MM-DD): its daily cap survives a restart. */
  artharaAddonCalls: 'artharaAddon.calls',
  /** The add-on's last state from the relay that was not `unreachable`: a restart during a relay outage serves as before it. */
  artharaAddonDecisive: 'artharaAddon.decisive',
  /** The intraday source in use: 'artharaAddon' for the add-on; any other value, or none, is the provider's own. */
  intradaySource: 'intraday.source',
  /** 'on' when 5m and 1h intraday bars are kept on this PC; the key is deleted (or any other value) when off. */
  intradayStore: 'intraday.store',
  /** The order-flow source: 'artharaAddon' for the add-on; any other value, or none, is Invezgo. */
  orderflowSource: 'orderflow.source',
  /** Encrypted v2 platform refresh token (safeStorage ciphertext base64). */
  accountRefreshToken: 'account.refreshToken',
  /** Signed Ed25519 v2 multi-addon entitlement token. */
  accountEntitlementToken: 'account.entitlementToken',
  /** Display email of the signed-in Chartwizard account. */
  accountEmail: 'account.email',
} as const;

/**
 * A provider's API token: base64 of the safeStorage ciphertext. EODHD's is `eodhd.token`, the key its token had before
 * providers were pluggable, so a stored token needs no migration.
 */
export const tokenKey = (id: ProviderId): string => `${id}.token`;

/** The `DATA_NOTICE_VERSION` the user agreed to for the provider; any other value, or none, is not agreed. */
export const noticeKey = (id: ProviderId): string => `${id}.noticeAccepted`;
