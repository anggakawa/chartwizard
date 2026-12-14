# Writing a Chartwizard add-on

This guide describes the add-on contract as the code implements it. The two source files worth reading beside it are
`src/shared/addon-sdk.ts` (manifest, permissions, settings and the `ChartwizardAddon` shape) and
`src/main/addons/context.ts` (the host object an add-on receives). Distribution, signing and updates are covered in
[DISTRIBUTION.md](DISTRIBUTION.md). Where code belongs is in [OPEN_CORE_BOUNDARY.md](../../OPEN_CORE_BOUNDARY.md).

## What an add-on is

An add-on is a small module that declares a manifest and returns an `AddonInstance` from `activate(ctx)`. The instance
supplies status and, optionally, the data-provider factories, live-stream sinks or actions for the capabilities in its
manifest. The app's registry starts it, routes capability requests to it, and stops it when the user disables it or the
entitlement lapses.

There are two ways an add-on reaches the app.

| Kind | How it arrives | Can be removed |
|---|---|---|
| Bundled | Compiled into one build flavor and registered at startup | No; it is part of the build |
| Installed | A package under `<userData>/addons/installed/<id>/` | Yes; external add-ons have an Uninstall button |

Bundled add-ons set `main: "builtin"`. Installed add-ons have a manifest file and a real entry file named by `main`.
Installed packages are checked at load; a broken one is logged and skipped rather than stopping the app.

The manifest's `tier` says who publishes the add-on and what it costs:

| Tier | Meaning | Signature |
|---|---|---|
| `builtin` | Bundled first-party code | Not applicable; it is not a file on disk |
| `community` | Free, usually unofficial and maintained by its author | Required, unless the community build allows unsigned add-ons |
| `official-free` | First-party free adapter (for example a bring-your-own-key provider) | Always required |
| `paid` | The user needs an entitlement (`entitlementId`) | Always required |

A build flavor controls what is bundled: `community` includes the unofficial Yahoo and idx.co.id add-ons,
`commercial` strips those scrapers, and `arthara` contains only the Arthara add-ons. The flavor is also what decides
whether an unsigned community package may load (see [Unsigned community add-ons](#unsigned-community-add-ons)).

## The manifest

The manifest is validated on every registration and again when an external package is read. Required means the
validator reports an error when it is absent.

| Field | Type | Required | What it does |
|---|---|---|---|
| `sdkVersion` | `1 \| 2` | Yes | The contract the add-on was written against. The app supports 1 and 2. Use 2 when the add-on ships a worker engine. |
| `id` | string | Yes | Reverse-domain or slug identifier, 2–64 characters matching `^[a-z0-9][a-z0-9.-]{1,63}$`. Every `chartwizard.*` id is reserved for signed Chartwizard packages. |
| `name` | string | Yes | Display name; not empty. |
| `version` | string | Yes | Package version. It must be semver in practice: the registry and updater compare it as semver, although the manifest validator itself only checks that it is non-empty. |
| `publisher` | string | Yes | The name shown on the add-on card; not empty. |
| `description` | string | Yes | One or two sentences for the card. It may be empty. |
| `tier` | `builtin \| community \| official-free \| paid` | Yes | Publisher/cost class, as above. |
| `entitlementId` | string | When `tier` is `paid` | The key looked up in the signed entitlement claims. A paid manifest without it is refused. |
| `requiresOnlineAuth` | boolean | No | Declares that the add-on needs an online sign-in. The core records it but does not enforce it today. |
| `capabilities` | array | Yes | What the add-on can supply, from the list in `src/shared/addon-sdk.ts` (for example `prices.daily`, `research.backtest`, `ui.panel`). Unknown entries are refused. |
| `markets` | array | Yes | `IDX`, `US` and/or `CC`. Unknown entries are refused. |
| `permissions` | array | Yes | Host features the add-on may call; see [Permissions](#permissions-and-allowedhosts). Unknown entries are refused. |
| `allowedHosts` | array of strings | No | Exact outbound hostnames for `ctx.fetch`. Each entry must be a hostname, not a URL with a path. |
| `legalNotice` | object | No | The data notice and consent policy. See below. |
| `settingsSchema` | array | Yes | The fields Settings shows for this add-on and the values the registry accepts. It may be empty. |
| `autoSwitchPriority` | number | No | Higher wins when the app chooses between providers of the same capability. Absent reads as 0. |
| `main` | string | Yes | `builtin` for bundled code, otherwise the entry file relative to the package root. |
| `minAppVersion` | string | No | The oldest app version allowed to install the package. It must be semver. Absent means no minimum. The package signature covers it. |
| `signature` | object | No | Added by the packager, never hand-written: `{ alg: "ed25519", kid, sha256, sig }`. See [DISTRIBUTION.md](DISTRIBUTION.md). |

A few fields need more than a table cell:

- `legalNotice` has `version`, `title`, `paragraphs`, `classification` (`official-partner`, `byok-official`,
  `unofficial-experimental` or `local-user-data`), `requiresExplicitConsent`, optional `attributionText` and
  `allowMcpRead`. With `requiresExplicitConsent: true` the add-on stays in `awaiting_consent` until the user accepts
  that notice version, and its providers are not selected before then. `allowMcpRead: false` keeps local AI agents from
  reading data sourced by the add-on. `attributionText` is shown on the add-on's Settings card.
- `settingsSchema` items have `key`, `label`, optional `description`, `type` (`secret`, `select`, `boolean`, `number` or
  `string`), optional `defaultValue`, `options`, `min`, `max`, `sensitive` and a `section` (`credentials`, `options` or
  `quota`). Secret and sensitive values are stored through the OS credential store and the renderer only ever sees a
  mask. The registry validates number bounds and select options when a setting is changed.
- `version` should never be reused for different bytes. The installed version is also the directory name under
  `<userData>/addons/installed/<id>/versions/`, and the updater only moves forward when `compareVersions` says the
  catalog release is newer.

A minimal community manifest that passes the real validator:

```json
{
  "sdkVersion": 1,
  "id": "example.hello",
  "name": "Hello Example",
  "version": "1.0.0",
  "publisher": "Example Community",
  "description": "A minimal community add-on that logs a greeting.",
  "tier": "community",
  "capabilities": [],
  "markets": ["IDX"],
  "permissions": [],
  "settingsSchema": [],
  "main": "index.mjs"
}
```

The entry file it names can be this small:

```js
export default {
  activate(ctx) {
    ctx.log.info('hello from example.hello');
    return {
      deactivate() {},
      getStatus() { return { ready: true, headline: 'Hello' }; },
    };
  },
};
```

A paid add-on adds `"tier": "paid"` and `"entitlementId": "<id from the entitlement claims>"`; the validator refuses a
paid manifest without that field. A signed package also carries a `signature`, which the packager writes after the
manifest and every file are final. Use your own id prefix (not `chartwizard.`) unless Chartwizard signs the package.

## Permissions and `allowedHosts`

The manifest permission list gates these context features:

| Permission | What it gates |
|---|---|
| `network:outbound` | `ctx.fetch`; without it, every call is refused before DNS. |
| `secrets:own` | `ctx.secrets.get`, `set`, `clear` and `mask`. |
| `storage:own` | `ctx.dataDir`, the add-on's private folder under `<userData>/addons/data/<id>/`. |
| `stream:ingest` | `ctx.sinks.liveFeed` (ingest and clear). |
| `browser:open-url` | `ctx.openExternal`; only `https:` URLs are accepted. |

The remaining permissions are declarations: `network:loopback`, `db:write:bars`, `db:write:flow`, `db:write:brokers`,
`db:write:orderflow` and `mcp:expose` are accepted in a manifest, but no host method checks them. They describe what a
bundled adapter or an official package does internally; they do not grant a sandbox capability and they do not limit an
installed add-on.

`allowedHosts` is enforced only by `ctx.fetch`, and it is an exact match, not a pattern:

- the call needs `network:outbound`;
- the URL must parse and be `http:` or `https:`; both pass, and nothing upgrades or rejects plain HTTP;
- `URL.hostname`, lowercased, must equal one of the entries, lowercased.

There are no wildcards, no subdomain matching and no path matching. The port is not part of the comparison: a URL on
any port matches a bare hostname, while an entry that includes a port never matches. `*.example.com` or
`example.com:8443` therefore never matches a real request, because the check compares the hostname alone. The validator
only rejects entries that contain `/`; it does not reject a wildcard or a port, so a wrong entry fails silently at
request time. Redirects are followed by `fetch`, and only the first URL is checked.

What none of this enforces:

- An installed add-on is ordinary Node code running in the app's main process (or its worker). It can import `node:fs`,
  `node:net`, `node:child_process`, call the global `fetch` directly, or read memory and environment variables. There is
  no sandbox and no separate process permission model.
- `allowedHosts` does not constrain those other paths, DNS rebinding, IP addresses, redirect targets or WebSocket
  clients. It is an allowlist for the convenience client `ctx.fetch`, nothing more.
- `ctx.settings` needs no permission: every add-on can read and write its own setting keys. `ctx.auth` is exposed to
  every add-on too, including `getAccessToken()`; no permission gates it.
- `requiresOnlineAuth`, `autoSwitchPriority`, the `db:write:*` permissions and `mcp:expose` are metadata. The registry
  uses `autoSwitchPriority` for provider ordering, but the rest are not runtime gates.
- Consent gates provider selection, not import or activation: the module is imported and `activate` runs before the
  user accepts a notice. Until then the summary stays in `awaiting_consent` and the add-on's providers are not selected.
- A signature proves who built a package, not that its code is safe. Review the source before you install a package you
  did not build. The same is true of an unsigned community add-on.

## The SDK v2 engine/host split

SDK version 1 add-ons have only the main-process part. SDK version 2 adds a worker part so a computation-heavy add-on can
run in the pattern worker (`src/worker/handler.ts`) without importing SQLite or Electron.

| Part | Where it runs | What it exports |
|---|---|---|
| Add-on module | Main process | The default export (or `addon`) with `manifest` and `activate(ctx)`; the returned `AddonInstance` can provide `createPriceProvider`, `createFlowSource`, `createInvezgoClient`, `proResearch`, `setLiveFocus`, `actions`, `deactivate` and `getStatus` |
| Worker engine | Pattern worker | `workerEngine` with `apiVersion: 2`, `backtestVersion` and the six functions `buildBacktest`, `readStats`, `readOccurrences`, `readSummary`, `runStrategy`, `readStrategyTrades` |

The worker imports the package's entry file after main has verified its bytes. It rejects anything that is not an
`apiVersion: 2` engine with all six functions, so the old seven-function v1 object is refused. The engine file must be
self-contained ESM: no native modules and no Electron imports. The app only asks for a `workerEngine` on the
`chartwizard.pro-research` bundle today; other add-ons can stay main-process-only and `sdkVersion: 1`.

The worker calls each engine function with a `ResearchHost` (`src/main/addons/research-contract.ts`). The host is the
engine's whole view of the app:

- every SQLite read and write the engine needs, with the connection argument already bound: universe and sync state,
  final bars and history, ticker names, company snapshots, backtest progress, signals, occurrences, stored stats and
  coverage;
- `sectorOf` and `sectors`, using the stored sector classification when one is loaded;
- `readBars(code)`, the worker's adjusted daily-bar cache;
- `storeKey`, a stable identity for the backtest store connection;
- `log(level, message)`.

The main-process side can also expose a `proResearch` runtime (`apiVersion: 2`, `backtestVersion`,
`createIntradayScan(host)`). Its host supplies the current time, the active provider, the chart detector, engine
overrides, the traded-value map, the db helpers for intraday bars and patterns, `cacheVersion`, `adjustIntraday` and a
log. `createIntradayScan` returns `{ run(tf, minAvgValue, onProgress?), stop(), running }`.

Keep those two parts separate in the source. The worker file must not reach for a database connection or a main-process
singleton; if it needs data, add it to the host contract in the public tree rather than importing private code.

## Testing against a fake host

The contract check is `test/main/addons/research-contract.test.ts`: it builds an object with the six functions and
`apiVersion: 2` and asserts that `isWorkerEngine` accepts it and rejects a v1 object or a missing function. The real
routing test is `test/worker/handler.test.ts`: it writes a small engine module, loads it through `pro-research:load` with
its SHA-256, and asks a backtest read, which proves the engine answers with a `ResearchHost`.

For your own engine, build the same host over two in-memory SQLite databases and pass it to a function directly. This
is the pattern the Pro Research add-on's own tests use (the helper itself is private; the public host factory is
`src/worker/research-host.ts`):

```ts
import { openDb } from '../src/main/db/open';
import { openBacktestDb } from '../src/main/db/backtest';
import { createBarsCache, createResearchHost } from '../src/worker/research-host';
import { workerEngine } from '../src/addons/example/engine';

const db = openDb(':memory:');
const store = openBacktestDb(':memory:');
const host = createResearchHost({
  db,
  store,
  classification: null,
  readBars: createBarsCache(db).get,
  log: () => {},
});
expect(await workerEngine.buildBacktest(host, { version: 'v1', cfg: {} })).toEqual({ built: 0, failed: 0 });
```

For a main-process add-on, `test/main/addons/sdk-and-registry.test.ts` shows the other half: `createAddonRegistry` with
an in-memory database, a fake credential store and a fake `auth`, then assertions on the summary, consent and
entitlement states. `test/main/addons/installer.test.ts` shows a signed format-2 package served by a fake registry and
activated end to end.

Run a focused test from the repository root:

```powershell
npx vitest run test/main/addons/sdk-and-registry.test.ts
npm run typecheck
```

## Unsigned community add-ons

Unsigned packages are a community-flavor feature. The main process sets `allowUnsignedCommunity` from the build flavor
(`src/main/index.ts`); `commercial` and `arthara` builds refuse an unsigned package. In a community build the loader
still refuses an unsigned package when any of these is true:

- `tier` is `paid` or `official-free`;
- it sets `entitlementId`;
- its id is reserved (`chartwizard.*` or a built-in id);
- the build's unsigned switch is off.

So an unsigned third-party add-on must use `tier: "community"`, a non-reserved id such as `example.hello`, and no
entitlement. It is then loaded like any other external add-on. There is no install button for it: copy the add-on folder
into `<userData>/addons/installed/<id>/` with the manifest and the entry at the folder root, or use the versioned
layout (a `versions/<version>/` folder plus a current pointer at the add-on root), then restart the app. The app scans
that folder at startup. The
versioned layout is described in [DISTRIBUTION.md](DISTRIBUTION.md).

Once enabled, an unsigned add-on has the same access as a signed one: it is ordinary Node code in the main process, the
permission list does not sandbox it, and `allowedHosts` only guards `ctx.fetch`. Treat installing one as running a
program from its author with your user account.

The community build currently shows no warning before loading or enabling an unsigned add-on. What the user sees is the
normal Settings card: name, version, state badge, and the tier badge (`community`) when the manifest has no
`legalNotice`, or the notice classification badge when it does. There is no "unsigned" marker and no confirmation step.
If the manifest has a `legalNotice` with `requiresExplicitConsent: true`, the existing notice still keeps the add-on in
`awaiting_consent` and its providers unselected until the user accepts; that is the only consent prompt in the flow.
