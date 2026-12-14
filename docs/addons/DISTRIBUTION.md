# Distributing an add-on

This guide is the wire contract between the add-on registry, the public app and the packager. The types are in
`src/shared/addon-registry-v2.ts`; the verifier and installer are in `src/main/addons/signature.ts` and
`src/main/addons/installer.ts`. Writing the add-on itself is covered in [AUTHORING.md](AUTHORING.md).

The app speaks schema v2 only. The old v1 catalog, download and package routes were never released and are not
accepted by this client.

## Keys

Three keys have three jobs. The public halves are in `src/main/license/config.ts`; private halves are never in the app.

| Key | `kid` | Signs | Private half |
|---|---|---|---|
| Add-on signing key | `6e941a91` | Package manifest fields and the package digest | Offline only; never on the registry server |
| Registry key | `11186837` | The catalog document and package-link tokens | The registry server's environment |
| Licence key | `eac98ff4` | Account access tokens and Pro licence tokens | The licence server's environment |

The app keeps three separate trusted sets. A catalog must verify with a registry key; a package must verify with an
add-on key; a licence or account token must verify with the licence key. Possession of one key never substitutes for
another: the registry key cannot sign a package, and the licence key cannot sign a catalog.

## Schema v2

### Catalog

`GET /v2/catalog?appVersion=<semver>&flavor=<community|commercial|arthara>` returns a registry-signed document.

```json
{
  "schema": 2,
  "issuedAt": 1765670400,
  "expiresAt": 1766275200,
  "addons": [
    {
      "id": "example.hello",
      "name": "Hello Example",
      "publisher": "Example Community",
      "description": "A minimal community add-on.",
      "tier": "community",
      "classification": "unofficial-experimental",
      "capabilities": [],
      "markets": ["IDX"],
      "releases": [
        {
          "version": "1.0.0",
          "sdkVersion": 1,
          "minAppVersion": "0.10.0",
          "flavors": ["community"],
          "size": 1234,
          "sha256": "the package file's hex SHA-256",
          "publishedAt": 1765670000,
          "channel": "stable"
        }
      ]
    }
  ],
  "revoked": [],
  "kid": "11186837",
  "sig": "base64url Ed25519 signature"
}
```

| Field | Meaning |
|---|---|
| `schema` | Always 2. |
| `issuedAt`, `expiresAt` | Unix seconds. The catalog is valid for 7 days (`CATALOG_TTL_SEC`). At exactly `expiresAt` it still verifies; one second later it is ignored whole. |
| `addons` | One entry per add-on that has at least one release for this app version and flavor. |
| `revoked` | Every withdrawn release, whether or not the release still appears in `addons`. `reason` is for people; the app acts on `id` and `version`. |
| `kid` | The registry key id. It is inside the signed document. |
| `sig` | Ed25519 signature over `canonicalJson(document without sig)`, base64url. `canonicalJson` sorts object keys at every depth and keeps array order. |

A `CatalogAddonV2` has `id`, `name`, `publisher`, `description`, `tier`, optional `entitlementId` and
`priceIdrMonthly`, `classification`, `capabilities`, `markets` and `releases`. A `CatalogRelease` has `version`,
`sdkVersion`, `minAppVersion`, `flavors`, `size`, `sha256`, `publishedAt` and `channel` (`stable` or `beta`).

The server filters releases before signing: revoked versions are removed, and so is any release whose
`minAppVersion` is above the requested app version or whose `flavors` does not include the requested flavor. Releases
are newest first. An add-on with no release left is omitted from `addons`; its revocations remain in `revoked`. The app
does not filter the signed catalog again, and it does not currently treat `channel` differently, so a `beta` release is
chosen by the same rules as a `stable` one.

The app verifies the signature with its registry keys and rejects a catalog past `expiresAt`. A rejected catalog
installs nothing and applies no revocation; an already installed add-on keeps working.

### Download grant

`POST /v2/addons/{id}/download` asks for one package. The body is:

```json
{
  "version": "2.0.0",
  "appVersion": "0.10.0",
  "sdkVersion": 2,
  "flavor": "commercial",
  "platform": "win32"
}
```

`version` is optional; without it the newest compatible release is chosen. `appVersion` and `sdkVersion` are the
client's; `flavor` is the build flavor; `platform` is `process.platform`.

| Status | Body | Meaning |
|---|---|---|
| 200 | `{ id, version, url, sha256, size, expiresAt }` | A short-lived link to one package. |
| 401 | `{ "error": "unauthorized" }` | No valid bearer token. |
| 403 | `{ "error": "entitlement_required", "entitlementId": "..." }` | Valid token, no active entitlement. |
| 404 | `{ "error": "addon_not_found" }` or `{ "error": "version_not_found" }` | The id or the requested version does not exist, or the version is not built for this flavor. |
| 409 | `{ "error": "app_too_old", "minAppVersion": "..." }` | The app or SDK is too old for the release. |
| 410 | `{ "error": "version_revoked" }` | The registry withdrew that version. |
| 503 | `{ "error": "bundle_unavailable" }` | The release is listed but its package file is missing. |

The grant response itself is not a signed document. The `url` in it carries a registry-signed token, and the package
route accepts only that token. The link is valid for 5 minutes (`GRANT_TTL_SEC`). The app checks the response before
using it: `id` must be the id it asked for, `version` must be the requested version when it named one, `sha256` and
`size` must be present, and `size` must not exceed 20 MiB (`MAX_PACKAGE_BYTES`). The important values are repeated in
the package itself and in the catalog, so a corrupted link cannot silently swap a package for a different version.

### Package format 2

`GET <grant.url>` returns the stored bytes with `Content-Type: application/vnd.chartwizard.addon+json`. The registry
never builds or signs a package; it serves what the offline signing step wrote.

```json
{
  "format": 2,
  "manifest": {
    "sdkVersion": 2,
    "id": "chartwizard.pro-research",
    "name": "Pro Research (Scanner & Backtest)",
    "version": "2.0.0",
    "publisher": "Chartwizard",
    "description": "Scanner and backtest engine.",
    "tier": "paid",
    "entitlementId": "pro_research",
    "capabilities": ["research.scanner", "research.backtest"],
    "markets": ["IDX", "US", "CC"],
    "permissions": [],
    "settingsSchema": [],
    "main": "index.mjs",
    "minAppVersion": "0.9.0",
    "signature": {
      "alg": "ed25519",
      "kid": "6e941a91",
      "sha256": "the package digest",
      "sig": "base64url Ed25519 signature"
    }
  },
  "files": {
    "index.mjs": { "encoding": "utf8", "data": "export default ..." }
  }
}
```

| Field | Meaning |
|---|---|
| `format` | Always 2. |
| `manifest` | The add-on's manifest with its `signature` added. |
| `files` | Every file except the manifest, keyed by package-relative path. `encoding` is `utf8` or `base64`; `data` is the file's text or base64 bytes. |

The package digest is SHA-256 over the JSON text of the sorted list of `[path, sha256(file)]` pairs, with paths
normalized to forward slashes. Every shipped file is in that list, so an import cannot be swapped and a file cannot be
added after signing. The signature covers this fixed JSON payload, with `null` for an absent `entitlementId` or
`minAppVersion`:

```json
{
  "sdkVersion": 2,
  "id": "chartwizard.pro-research",
  "version": "2.0.0",
  "tier": "paid",
  "entitlementId": "pro_research",
  "main": "index.mjs",
  "minAppVersion": "0.9.0",
  "sha256": "the package digest"
}
```

`kid` is not in that payload; it names the key that signed it, and the app looks the key up in its add-on trust set.
Package signing is done with the add-on key whose kid is `6e941a91`; the private half stays offline. A package signed
by the registry key, the licence key or an unknown kid is refused.

Paths in `files` are relative to the package root. After normalizing backslashes to `/`, the app rejects an empty path,
an absolute path, a drive letter or any `:` character, and any `..` segment. It also rejects a bundled manifest file;
the manifest travels only as the `manifest` field. Files are written under a staging directory and the entry named by
`main` must resolve inside the package root and exist.

## Versioning

| Field | Where | Meaning and effect |
|---|---|---|
| `version` | Manifest and every catalog release | Semver package version. It names the install directory. The package's version must equal the granted version. The updater compares catalog versions to decide whether a release is newer. Never publish different bytes under a version that has already shipped. |
| `sdkVersion` | Manifest and every catalog release | 1 or 2. The app supports both (`SUPPORTED_SDK_VERSIONS` is `[1, 2]`). The grant refuses a release whose SDK is above the SDK the client asked for, and the installer refuses a package whose `sdkVersion` is not supported. |
| `minAppVersion` | Optional in the manifest, required in every release | Semver. The catalog hides a release the app is too old for; a direct grant answers 409 with the release's `minAppVersion`; the installer refuses a package whose `minAppVersion` is above the running app. Absent in the manifest means no minimum. It is signed, so it cannot be lowered after signing. |
| `flavors` | Catalog release only | Which build flavors may see the release. A version not built for the client's flavor answers `version_not_found`. |
| `channel` | Catalog release only | `stable` or `beta`. Informational today: the app applies the same selection rules to both. |

The manifest validator only checks that `version` is a non-empty string. Treat it as semver anyway: the registry,
the installer's directory names and the updater's `compareVersions` comparisons all assume it, and a malformed version
will not update reliably.

## Compatibility promise

> An SDK version is supported for at least two minor app releases after the next one ships.

Plan a major SDK change around that window. The code currently enforces only that a package's `sdkVersion` is one of
`SUPPORTED_SDK_VERSIONS`; the promise is the policy that keeps that list from shrinking faster than the window allows.
Removing a version from the list is a breaking change for every add-on that declares it.

## Install, update, rollback and revocation

### Where files land

```text
<userData>/addons/installed/<id>/
  current.json
  versions/
    <version>/
      manifest.json
      <entry and every other package file>
```

The current pointer is:

```json
{ "version": "2.0.0", "previous": null }
```

After a successful update to 2.0.1 it is `{ "version": "2.0.1", "previous": "2.0.0" }`. After a rollback it names the
previous version again and sets `previous` to `null`, so a rollback cannot bounce back and forth.

A new version is written to `versions/.stage-<random>` and renamed into place; the current pointer is written to a
temporary file and renamed over the old one. A crash therefore leaves either the old pointer or the new one, never half
a file.
Only the current version and the one a rollback would use are kept; older directories are pruned.

An add-on's private data is separate: `ctx.dataDir` is `<userData>/addons/data/<id>/`. Updating or removing an add-on
does not delete that folder.

### Install

1. Read the catalog and verify its registry signature and expiry.
2. Request a grant with the account token (or the licence token, below), the app version, SDK 2, flavor and platform.
3. Refuse a grant over 20 MiB. Stream the package, stop reading once the total passes the granted size, and check the
   downloaded bytes against the grant's SHA-256.
4. Parse the JSON, require `format: 2`, and require `manifest.id` and `manifest.version` to equal the requested and
   granted values.
5. Decode every file, rejecting an unsafe path, an unknown encoding or a bundled manifest.
6. Verify the package signature with an add-on key. Require a supported `sdkVersion` and a `minAppVersion` no higher
   than the running app.
7. Stage the version, verify the staged directory once more (manifest, entry inside the root, no links, signature), then
   switch the current pointer.
8. Load and activate the add-on. If activation throws, switch back to the previous version, reload it, and put the
   failure on the add-on's Settings card as an install note. With no previous version the note is the failure alone.

A failure before the pointer switch leaves the old pointer in place, and no half-installed version is activated.
`test/main/addons/installer.test.ts` pins this sequence and the rollback path.

### Update

The updater reads the catalog at startup and every 24 hours (`UPDATE_INTERVAL_MS` is 86,400,000 ms), one check at a
time. The install and update path acts only on paid add-ons with an `entitlementId` the user currently holds. The
revocation pass separately reaches any installed add-on whose version is listed.

- Not installed and entitled: install the newest compatible release. This also happens with automatic updates off,
  because it is the first install rather than an update.
- Installed, a newer compatible release exists and `addons.autoUpdate` is on: install it. The setting defaults to on;
  `off` leaves an installed add-on alone.
- Installed version is revoked: install the newest release that is not revoked or blocked, whatever the auto-update
  setting says. If that install fails, roll back; if there is no previous version, disable the add-on and set an
  install note saying the version was withdrawn and could not be replaced.
- A version the app already rejected (the worker refused its engine) is blocked and is not chosen again.

A catalog that is expired or badly signed is ignored whole, so it installs nothing and revokes nothing. A catalog read
that fails for another reason leaves installed add-ons untouched; an add-on that is missing and known to be wanted
shows the `offline` install state instead.

### Rollback

A rollback switches the current pointer to the recorded `previous` version and activates it. The app performs it when a
newly installed version fails to start, when a revoked version has a working predecessor, or when an engine load is
rejected. There is only one fallback: after the rollback `previous` is `null`. If there is no previous version, or its
directory is missing, the installer returns null and the caller disables the add-on with an install note.

### Revocation

The `revoked` array is the registry's withdrawal list. A revoked installed version is replaced, rolled back or disabled
as described under Update. Revocation is applied only from a catalog that verifies and is still inside its expiry; a
catalog the app ignores cannot revoke anything, and an installed add-on keeps running until a valid catalog says
otherwise.

### Uninstall

Uninstalling an external add-on unregisters it and deletes its `<userData>/addons/installed/<id>/` folder. Bundled
add-ons cannot be uninstalled; the registry refuses that operation.

## Licence-key holders

The grant accepts either kind of bearer token:

1. an account access token, whose entitlement is looked up by the signed-in user;
2. a Pro licence token, for a user who activated a licence key and has no account access token.

The app sends the account access token when signed in. When it is not, `account.getAccessToken()` falls back to the
stored licence token, so an existing Pro user installs Pro Research without a separate sign-in step.

A licence token can open `pro_research` only, and only while both of these hold: the token is inside its own offline
window (`validUntil`) and the paid date plus the 7-day grace (`PAID_GRACE` in `src/shared/license.ts`) has not passed.
For an account token the server requires an entitlement whose status is not `revoked` and whose paid date plus the same
7-day grace has not passed. A licence token never opens a different paid add-on.

The app maps the grant failures to these messages:

| Status | Message |
|---|---|
| 401 | `Sign in to Chartwizard to install add-ons.` |
| 403 | `An active subscription is required to install "<id>".` |
| 409 | `Update Chartwizard to <minAppVersion> or later to install this add-on.` |
| 410 | `That version was withdrawn.` |
| other | `The add-on registry is unavailable (<status>).` |

For the implementation details of the installed layout and the update loop, see
`src/main/addons/install-layout.ts` and `src/main/addons/updater.ts`; for where public and private code belong, see
[OPEN_CORE_BOUNDARY.md](../../OPEN_CORE_BOUNDARY.md).
