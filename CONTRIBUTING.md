# Contributing to Chartwizard

Thank you for contributing to Chartwizard! This guide covers our contribution rules, open-core boundaries, and verification checks.

## 1. Developer Certificate of Origin (DCO)

Chartwizard uses the **Developer Certificate of Origin (DCO 1.1)** instead of a separate CLA. Every commit submitted to the open-core repository must include a `Signed-off-by:` trailer (`git commit -s`):

```text
Signed-off-by: Your Name <you@example.com>
```

By signing off, you certify that you have the right to submit the contribution under the Apache License, Version 2.0 (`LICENSE`), as defined at https://developercertificate.org/.

## 2. Open-Core & Regulatory Boundaries

Please respect these architectural guardrails when contributing:

- **Core depends on nothing private:** core contributions must not depend on private code — no import from a path outside the public tree, no `@private`-marked file, no `@private/` specifier, and no code that only works with `addons-pro/` present. `npm run audit:boundary` checks this (see `OPEN_CORE_BOUNDARY.md`).
- **Flavor isolation:** Unofficial client-side scrapers (`src/addons/community/yahoo.ts`, `src/addons/community/idx-flow.ts`) may be referenced by `src/main/addons/flavors/community.ts`, `src/main/addons/flavors/commercial.ts` and tests. They run client-side only: never proxy them server-side, and never compile them into the `arthara` build.
- **Permissive dependencies only:** All runtime and build dependencies must use permissive licenses (MIT, Apache-2.0, BSD, ISC, BlueOak-1.0.0) and be documented in `THIRD_PARTY_NOTICES.md`.
- **Neutral research framing (OJK compliance):** All UI copy, scanner/backtest text, and MCP tool descriptions must remain neutral technical research tools — never buy/sell recommendations or investment advice.

## 3. Local Development & Verification

```powershell
# Install dependencies
npm run setup

# TypeScript check
npm run typecheck

# Unit & integration tests
npm test

# Open-core boundary audit (ensures src/ has zero imports from addons-pro/ or server/)
npm run audit:boundary

# Build & audit all three build flavors
$env:BUILD_FLAVOR = 'community';  npm run build; npm run audit:flavor
$env:BUILD_FLAVOR = 'commercial'; npm run build; npm run audit:flavor
$env:BUILD_FLAVOR = 'arthara';    npm run build; npm run audit:flavor
```

## 4. Pull Request Checklist

- [ ] Commits are signed off with DCO (`git commit -s`).
- [ ] `npm run typecheck`, `npm test`, and `npm run audit:boundary` pass.
- [ ] Any new external dependency is permissive-licensed and added to `THIRD_PARTY_NOTICES.md`.
- [ ] Existing user SQLite schemas (`market.sqlite`, `arthara.sqlite`, `orderflow.sqlite`, `backtest.sqlite`) remain backward-compatible.
