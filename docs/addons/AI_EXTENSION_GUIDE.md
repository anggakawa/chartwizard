# Building & Publishing Chartwizard Extensions (SDK v3 — Human & AI Agent Guide)

Chartwizard is designed like `pi.dev`: a lean, fast local-first core with a clean **SDK v3 extension system** so you (or your AI coding agent) can add custom indicators, pattern detectors, screener presets/metrics, themes, sandboxed UI tabs & chart sidebar panels, `Ctrl+K` commands, lifecycle hooks, data providers, and custom MCP tools — and publish them free to the GitHub-based Community Store.

---

## 1. Quick Start (60 Seconds)

```bash
# 1. Scaffold a full-featured extension (or pick --template indicator|theme|panel|mcp)
node scripts/cw-addon.mjs init ./my-addon --id yourname.my-addon --template full

# 2. Validate manifest, paths & rules
node scripts/cw-addon.mjs validate ./my-addon

# 3. Install directly into Chartwizard for live iteration (no verification gate!)
#    Open Chartwizard → Settings → Add-ons → Install from Local Folder… (or paste owner/repo)
#    OR via CLI:
chartwizard --headless addon-install local:./my-addon
chartwizard --headless addon-install git:yourname/cw-my-addon

# 4. Edit code and hot-reload in place (no app restart!)
#    Click "Reload" on your add-on card in Settings, or run:
chartwizard --headless addon-reload yourname.my-addon
```

---

## 2. What an SDK v3 Extension Can Contribute

Declare everything in `manifest.json` under `contributions`:

| Capability | Where It Runs | What It Extends |
|---|---|---|
| `ui.theme` | Declarative JSON (zero JS) | Header theme picker, chart colors, shell CSS variables |
| `screener.preset` | Declarative JSON (zero JS) | Screener sidebar under **Community** category |
| `chart.indicator` | Isolated Compute VM Sandbox (`computeEntry`) | Chart Indicators dialog + overlays & sub-panes |
| `engine.detector` | Isolated Compute VM Sandbox (`computeEntry`) | Pattern overlays on Chart & Scanner hits |
| `screener.metric` | Isolated Compute VM Sandbox (`computeEntry`) | Custom screener numeric columns |
| `ui.panel` | Sandboxed `<iframe sandbox="allow-scripts">` | Dynamic top-level tab (`placement: "tab"`) or chart right-rail drawer (`placement: "chart-sidebar"`) |
| `ui.command` | Isolated `utilityProcess` host | `Ctrl+K` Command Palette under **Add-ons** |
| `events.hook` | Isolated `utilityProcess` host | Reactive hooks (`ticker:focus`, `sync:complete`, `pattern:hit`, `trade:closed`) |
| `mcp.tools` | Isolated `utilityProcess` host | Automatically exposed to Claude / Antigravity / MCP clients as `<addon_id>__<tool>` |
| `prices.*` / `flow.*` | Runtime adapter | Custom market data providers |

### Security & Sandbox Rules
- **Compute Sandbox (`computeEntry`)**: Pure JS only (no `require`, `process`, `fs`, `fetch`, `eval`); 250 ms hard CPU timeout per call; receives frozen built-in math helpers (`helpers.sma`, `helpers.ema`, `helpers.rsi`, `helpers.atr`, `helpers.stdev`, `helpers.rollMax`, `helpers.rollMin`, `helpers.zigzag`).
- **Isolated Runtime Host (`main`)**: Community runtime add-ons execute in a dedicated Electron `utilityProcess` with **zero access to user account/licence tokens** (`ctx.auth.getAccessToken()` always returns `null`). Every `ctx.fetch` checks `allowedHosts` across redirects and blocks loopback/private IPs unless `network:loopback` is declared.
- **Sandboxed UI Panels (`contributions.panels`)**: Loaded in `<iframe sandbox="allow-scripts">` with strict CSP and a typed `window.chartwizard` bridge (`invokeAction`, `openTicker`, `getContext`, `onThemeChange`) + live Chartwizard CSS theme variables (`--bg`, `--panel`, `--text`, `--accent`, `--bull`, `--bear`).

---

## 3. Publishing to the GitHub Community Store

1. **Pack your extension**:
   ```bash
   node scripts/cw-addon.mjs pack ./my-addon
   ```
   This produces `yourname.my-addon-1.0.0.cwaddon.json` and prints its exact `sha256`, `size`, and release JSON snippet.
2. **Create a GitHub Release** (`v1.0.0`) on your public GitHub repository and attach the `.cwaddon.json` file.
3. **Open a Pull Request** to `anggakawa/chartwizard-registry` adding `addons/yourname.my-addon.json`.
4. **Automated CI** checks manifest/format validity and upon merge publishes `catalog.v3.json` to GitHub Pages (no signing keys required).
5. Every Chartwizard user can search, review requested permissions, and install community extensions directly inside **Settings → Add-ons & Community Store** at their own responsibility — or install directly from your GitHub repo (`yourname/repo`) even before listing!

## Starter Examples

Three ready-to-run SDK v3 reference add-ons live under `docs/addons/examples/`:

- `docs/addons/examples/community.theme-pack/` — Declarative JSON-only theme pack (Tokyo Night, Dracula, Nord).
- `docs/addons/examples/community.squeeze-momentum/` — Sandboxed compute indicator, breakout pattern detector, custom screener columns, and screener preset.
- `docs/addons/examples/community.idx-desk/` — Chart-sidebar sandboxed UI panel, configurable `settingsSchema`, `Ctrl+K` command, `ticker:focus` event hook, and dynamic MCP tools.
