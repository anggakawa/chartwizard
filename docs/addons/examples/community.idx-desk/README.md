# Trade Desk & Ticker Notes (`community.idx-desk`)

Full-stack SDK v3 reference add-on demonstrating Chartwizard's UI, settings, command, event, and MCP extension points.

## Included extensions

1. **Chart Sidebar Panel (`ui.panel`)** — sandboxed iframe (`panel.html`) with live theme sync, per-ticker notes, an R-multiple / IDX-lot position sizer, pre-trade checklist, and clickable recent tickers.
2. **Per-Add-on Settings (`settingsSchema`)** — click **Configure** in **Settings → Add-ons** to change Default Risk %, Checklist Preset (`swing` / `breakout` / `scalp`), and Recent Ticker tracking.
3. **Command Palette (`ui.command`)** — `Trade Desk: Summarize Saved Notes` in `Ctrl+K`.
4. **Lifecycle Hook (`events.hook`)** — listens to `ticker:focus` to maintain a recent ticker trail in isolated `ctx.dataDir`.
5. **Dynamic MCP Tools (`mcp.tools`)** — exposes `get_ticker_notes` and `save_ticker_note` to local AI agents via Chartwizard's MCP server.

## Install locally

1. Enable **Developer Mode** in **Settings → Add-ons**.
2. Click **Install from Local Folder…** and pick this folder.
3. Open any chart to see the **Trade Desk** sidebar panel, or click **Configure** on the add-on card to adjust defaults.
