# Chartwizard Open-Core Boundary

Chartwizard is open core. The app core lives in the public Apache-2.0 repository `anggakawa/chartwizard`; the paid
platform lives in the private repository `chartwizard-platform`. This document states the rule for placing code, maps
both repositories at folder level, lists the checks CI runs, and explains how a paid add-on reaches the app.

## 1. The placement rule

Put code in the public repository if it is:

- local-first core value — the chart, the pattern engine, the scanner, storage;
- a free data adapter;
- the Add-on SDK;
- UI;
- a thin client to a paid service.

Put it in the private repository if it is:

- paid computation;
- server code;
- signing or keys;
- partner-confidential material;
- payment or billing.

When unsure, private first: moving code public later is easy; the reverse is not.

| Side | Example | Why |
|---|---|---|
| Public | `src/engine/` | Local-first pattern computation: it runs on the user's PC and works offline. |
| Public | `src/addons/builtin/eodhd.ts` | A free BYOK data adapter. |
| Public | `src/main/addons/installer.ts` | A thin client to the paid registry: it verifies and installs a package; the paid computation stays private. |
| Private | `addons-pro/` | Paid computation (the Pro Research add-on). |
| Private | `server/` | Server code, keys and payment/billing. |
| Private | `scripts/addons/` | The private build, sign and publish pipeline. |

## 2. What lives where

The export is an allowlist. `scripts/export/export-public.mjs` copies only the `include` entries of
`scripts/export/public-manifest.json`, leaves out everything matched by `exclude`, and fails if a `denied` path is
selected. The public repository is that export, with a fresh history.

| Path | Repository | What it is |
|---|---|---|
| `src/` | `chartwizard` (public) | App core: Electron main process, preload, renderer, local pattern engine, SQLite storage, Add-on SDK and runtime, bundled free add-ons. |
| `test/` | `chartwizard` (public) | Public tests and synthetic fixtures only; recorded vendor data is private. |
| `scripts/` (the audit, export, synthetic-fixture and icon-render scripts) | `chartwizard` (public) | Boundary and flavor audits, synthetic fixture generators, the export tool, the icon renderer. |
| `docs/addons/` | `chartwizard` (public) | Add-on authoring and distribution guides. |
| `build/` | `chartwizard` (public) | Packaging and icon resources. |
| `.github/workflows/ci.yml`, `.gitleaks.toml` | `chartwizard` (public) | Public CI and secret-scan configuration. |
| Root build config | `chartwizard` (public) | `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `electron-builder.yml`, `electron.vite.config.ts`, `playwright.config.ts`. |
| Root governance files | `chartwizard` (public) | `LICENSE`, `NOTICE`, `TRADEMARK.md`, `CONTRIBUTING.md`, `THIRD_PARTY_NOTICES.md`, `OPEN_CORE_BOUNDARY.md`, `README.md`. |
| `addons-pro/` | `chartwizard-platform` (private) | Private paid add-ons. |
| `server/` | `chartwizard-platform` (private) | Private server code. |
| `scripts/addons/`, `scripts/dev/` and the recorder/local-dev scripts | `chartwizard-platform` (private) | Private add-on build/sign/publish and development scripts. |
| `tools/`, `deploy/` | `chartwizard-platform` (private) | Private tooling and deployment automation. |
| `test-private/` | `chartwizard-platform` (private) | Private tests and recorded vendor fixtures. |
| `docs/` except `docs/addons/` | `chartwizard-platform` (private) | Private documentation. |

The community scrapers in `src/addons/community/` are part of the public tree and ship only in the community flavor;
commercial and arthara builds strip them at compile time. In `chartwizard-platform`, the public tree is checked out as
the core submodule, a folder named core at the platform repository root, so the public paths above appear under it and
the private folders stay beside it.

## 3. Rules CI enforces

`.github/workflows/ci.yml` runs on every push and pull request to main. It typechecks (`npm run typecheck`), runs the
public tests (`npm test`), runs the boundary audit, builds all three flavors and runs the flavor audit, and scans the
full history for secrets.

### Boundary audit

`npm run audit:boundary` runs `scripts/audit-open-core-boundary.mjs`. In the public repository it runs in public mode
(there is no `addons-pro/` folder) and fails on any of these:

1. A private folder exists in the public tree: `server/`, `addons-pro/`, `test-private/`, `tools/`, `deploy/`,
   `scripts/addons/`, `scripts/dev/`.
2. A file under `src/` or `test/` imports a private path. Both static `import`/`export ... from` and a literal
   `import('...')` count; a relative path that resolves inside a private folder and a bare specifier that names one
   both fail. A path assembled at runtime is not an import.
3. A moved private-engine path reappears:

   ```text
   src/backtest/
   src/worker/backtest-job.ts
   src/worker/backtest-read.ts
   src/worker/strategy-read.ts
   src/main/intraday/scan.ts
   ```

4. A recorded vendor OpenAPI document named openapi.json sits under `test/fixtures/`.
5. `src/main/addons/flavors/commercial.ts` or `src/main/addons/flavors/arthara.ts` imports from
   `src/addons/community/`.
6. A required governance file is missing: `LICENSE`, `NOTICE`, `TRADEMARK.md`, `CONTRIBUTING.md`,
   `THIRD_PARTY_NOTICES.md`, `OPEN_CORE_BOUNDARY.md`.
7. A file is marked private. A line that is exactly `// @private` or `/* @private */`, with only whitespace around
   it, within the first 10 lines of a file whose name ends in .ts, .tsx, .mts, .js or .mjs marks that file private
   wherever it lives. A bare import specifier starting `@private/` is private too. The audit fails if a marked file
   is under public `src/` or `test/`, if a file there imports a marked file, or if a file there uses a `@private/`
   specifier. Only a whole line counts; a JSDoc `@private` tag on a member is not a marker.

### Flavor audit

`npm run audit:flavor` runs `scripts/audit-flavor.mjs`. It reads `BUILD_FLAVOR` (default `community`) and scans the
compiled bundles in `out/main` for strings that must never appear in that flavor:

| `BUILD_FLAVOR` | Forbidden strings |
|---|---|
| `community` | None. |
| `commercial` | `query1.finance.yahoo.com`, `fc.yahoo.com`, `idx.co.id/primary/TradingSummary/GetStockSummary` |
| `arthara` | The three commercial strings plus `api.invezgo.com` |

CI runs `npm run build` and then `npm run audit:flavor` once per flavor, with `BUILD_FLAVOR` set to that flavor.

### Secret scan

The `secrets` CI job runs gitleaks over the full history with `.gitleaks.toml`. The config extends the gitleaks
default rules, adds rules for the vendor API key and signing key names this project uses, and allowlists only the
public key lines in `src/main/license/config.ts`. There is no npm script for it; run gitleaks itself if you have it
installed.

## 4. Build flavors

`BUILD_FLAVOR` selects a build flavor. It defaults to `community`, and `src/main/addons/flavors/active.ts` uses the
community flavor for TypeScript and tests. The bundled add-ons for each flavor come from
`src/main/addons/flavors/community.ts`, `src/main/addons/flavors/commercial.ts` and
`src/main/addons/flavors/arthara.ts`.

| `BUILD_FLAVOR` | Bundled add-ons | Unsigned community add-ons | Intended distribution |
|---|---|---|---|
| `community` (default) | `eodhd`, `yahoo`, `idx-flow`, `arthara-byok`, `invezgo-byok`, `arthara-live`, `live-bridge` | Allowed for community-tier add-ons | Public open-core / GitHub builds |
| `commercial` | `eodhd`, `arthara-byok`, `invezgo-byok`, `arthara-live`, `live-bridge` | Blocked (signature required) | Official signed Chartwizard installers |
| `arthara` | `arthara-live`, `arthara-byok` | Blocked (signature required) | Co-branded Chartwizard × Arthara partner edition |

In every flavor, paid and official-free packages must carry a valid Ed25519 signature. The community flavor
additionally permits unsigned third-party community-tier bundles; a reserved Chartwizard id or an entitlement still
requires a signature.

## 5. How paid add-ons reach the app

Paid add-ons are built and signed in the private `chartwizard-platform` repository, then published to a registry that
serves a registry-signed catalog. The app reads that catalog, requests a short-lived download grant with the user's
account or licence token, and verifies the Ed25519 signature and SHA-256 digest of the package before installing it
under `<userData>/addons/installed/<id>/versions/<version>/`. The full schema, versioning, update, rollback and
revocation behaviour are in [docs/addons/DISTRIBUTION.md](docs/addons/DISTRIBUTION.md).
