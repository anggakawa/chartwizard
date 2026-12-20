# Chartwizard Community Registry (`chartwizard-registry`)

This folder is the ready-to-push scaffold for the public GitHub repository `anggakawa/chartwizard-registry` — Chartwizard's open, `pi.dev`-style community extension store.

## How It Works
1. Community authors host their extension source code in their own public GitHub repository and publish a GitHub Release attaching `<id>-<version>.cwaddon.json` (built with `cw-addon pack`).
2. Users can either:
   - **Install directly** right away in Chartwizard using `owner/repo` or a local folder (zero gatekeeping, user's own responsibility), OR
   - **List in the Community Store** by opening a PR here adding `addons/<publisher>.<slug>.json`.
3. `.github/workflows/pr-check.yml` runs basic automated schema & format checks (valid Format-2 bundle, non-reserved ID, `tier: "community"`, valid GitHub Release URL).
4. On merge to `main`, `.github/workflows/publish-catalog.yml` builds `dist/catalog.v3.json` and publishes it straight to GitHub Pages — **no signing keys or secrets needed**!

## Setup Checklist (Once)
1. Create the public repo `anggakawa/chartwizard-registry` on GitHub and push this folder.
2. Enable GitHub Pages (Source: GitHub Actions) in repository settings. That's it!
