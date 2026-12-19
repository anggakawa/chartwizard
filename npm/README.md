# chartwizard

Headless **Chartwizard** for Linux x64 — IDX charting, scanner and backtest engine that AI agents drive over **MCP**.

`npm install -g chartwizard` installs a small CLI that downloads the Chartwizard app (the same Linux build that ships on the releases page) and runs it with `--headless`: no window, auto-sync, and an MCP server for your AI agent (Claude Code, Cursor, Hermes, …). No browser needed.

## Requirements

- Linux x64 (Ubuntu 22.04+ / Debian 11+)
- Node.js 18+
- Electron's shared libraries, once:

```bash
sudo apt-get install -y libnss3 libnspr4 libasound2t64
```

## Install

```bash
npm install -g chartwizard
```

The postinstall step downloads Chartwizard (linux-x64, ~128 MB) from the public GitHub release and checks its SHA-256 before unpacking. If scripts were skipped (`--ignore-scripts`), the CLI downloads the app on its first run.

## Quick start

```bash
chartwizard --headless activate                     # paste your Pro licence key, then Enter
chartwizard --headless provider yahoo --accept-notice
chartwizard --headless mcp on
chartwizard --headless                              # run the service (foreground)
```

Then, in another shell: `chartwizard --headless status` — licence, provider, last sync and the MCP config.

On a machine with no display the wrapper adds `--headless` by itself, so `chartwizard status` and `chartwizard activate` work too. The full command list: `chartwizard --headless help`.

Newer versions also have: `login` / `logout` / `whoami` (Chartwizard account via device code, with add-on entitlements) and `addons`.

Each installed machine uses one device seat of your licence (3 devices per licence).

## Connect an AI agent (MCP)

While the service is running, register `chartwizard-mcp` as a stdio MCP server:

```json
{
  "mcpServers": {
    "chartwizard": { "command": "chartwizard-mcp" }
  }
}
```

It bridges to the running service over its Unix socket (`mcp.sock` in the data folder), so the service must be up: run `chartwizard --headless` under tmux/screen, or write a small systemd unit for it.

## Data and environment

| | |
|---|---|
| Data folder | `~/.config/idx-chart` (override with `IDX_CHART_USER_DATA=/some/path`) |
| Licence key, provider token, databases | inside the data folder (mode 0700) |
| Upgrade | `npm install -g chartwizard@latest`, then restart the service |
| Uninstall | `npm rm -g chartwizard` (the data folder is left alone) |

## Sandbox

Chromium's sandbox needs either unprivileged user namespaces the kernel allows or a root-owned setuid `chrome-sandbox` helper. Ubuntu 24.04 restricts user namespaces by default and npm cannot chown a file to root — so the CLI detects what is available:

- sandbox available → it runs with the sandbox on;
- otherwise it prints a note and runs with `--no-sandbox` (and retries that way if the sandbox fails to start).

To enable the sandbox on Ubuntu 24.04, once after installing:

```bash
sudo chown root:root "$(npm root -g)/chartwizard/vendor/chrome-sandbox"
sudo chmod 4755 "$(npm root -g)/chartwizard/vendor/chrome-sandbox"
```

## Links

- Site: <https://chart.codewizard.id>
- Releases: <https://github.com/anggakawa/chartwizard-releases>

Apache-2.0
