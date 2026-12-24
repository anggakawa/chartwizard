# Chartwizard

A Windows desktop app for charting every stock on the Indonesia Stock Exchange (IDX). It downloads daily prices from
EODHD into a local SQLite database, draws candles, volume and RSI, and finds chart patterns automatically: classic
patterns, support/resistance and trendlines, candlestick patterns and RSI divergences. The Scanner tab lists the live
patterns across all tickers, with liquidity and confluence filters and a CSV export. The Sectors tab shows which sectors
are gaining or losing strength against IHSG on a rotation chart, their returns, and each sector's strongest stocks.

**[Download Chartwizard](https://chart.codewizard.id/en/)** for Windows or Apple Silicon macOS (Beta), or read the
[Panduan Chartwizard](https://chart.codewizard.id/TUTORIALS-ID.html) in Bahasa Indonesia.

## Install

Run `dist\Chartwizard-Setup-0.3.0.exe` (built with `npm run dist`). The installer is not signed, so Windows SmartScreen
warns about it: choose **More info → Run anyway**.

## Add your API token

Open **Settings → Data provider**, pick the provider, paste its API token and choose **Save**. Saving starts the first
sync.

Before Chartwizard downloads anything from a provider, it shows that provider's data notice once and asks you to agree:
the data comes from the provider to your PC under your own agreement with it, Chartwizard does not sell data and is not
affiliated with Yahoo or EODHD, and a Pro licence pays for the analysis features, not for data. Until you agree, no sync
runs and a banner says so; **Settings → Data provider → Read the data notice** opens it again.

**Yahoo Finance** is experimental, free and may break: choosing it starts a sync. It is unofficial (the endpoints the
yfinance library uses), so Yahoo may change, block or end it without notice. It has daily bars, live quotes, market cap, EPS and dividend yield, but no
sectors, so the Sectors tab stays empty. It has no bulk download either, so every sync makes one request a stock (about
840), and the first sync after switching refetches each stock's full history. Intraday charts (5m, 15m, 30m, 1h, 4h)
are a Pro feature on the Yahoo provider, fetched for the open chart: 5m to 30m show the last 59 days and 1h and 4h the
last 729. The data is about 10 minutes behind, and an open intraday chart refreshes each minute during the session.
Intraday volume is lower than the daily bar's, and the index has none; the pattern thresholds were tuned on
daily bars, so read intraday hits with that in mind. On the IDX, 4h is two bars a day: the morning session and the
afternoon session. The token is stored encrypted with Windows safeStorage, never in plain text, and
the app shows only a masked form of it. Each provider keeps its own token, so switching back to one finds its token
still saved. After that the
app syncs once a day after the market closes (17:00 WIB by default; change it under **Settings → Auto-sync**), or when
you choose **Sync now**.

**Store intraday history** (Settings → Data) keeps 5m and 1h bars of the stocks above the scanner's traded-value floor on
this PC; it is opt-in, needs Pro Research, and tops them up after each sync. With the Arthara add-on, the first fill
takes everything Arthara holds (about 16 months of 5m and 13 years of 1h) and can take a day or two. The bars are in
the daily backups.

A **Sync now** on a weekday from 09:00 WIB until the day's final data arrives also stores today's bars from EODHD's live
quotes (about 15 minutes delayed; about 920 API calls for the whole market). The chart draws them hollow and labels the
quote time, the Scanner, Screener and Sectors include them, and the end-of-day sync replaces them with the final bars.

## Scanner

The Scanner lists the live pattern hits on 1D and 1W bars, refreshed after each sync. Its 1h and 4h timeframes need Pro
and the Yahoo Finance provider. Both are scanned after each sync, and **Scan 1h** or **Scan 4h** scans one again at any
time: the results are as fresh as the last scan. A scan you start covers the stocks trading at or above the traded-value
box (Rp5B a day by default, and never below Rp1B), and the scans after a sync keep the value of the timeframe's last scan.
A 1h scan of about 190 stocks downloads roughly 40 MB, and a 4h one roughly 15 MB; **Stop** ends a scan early. The pattern
thresholds were tuned on daily bars, and changing them clears the 1h and 4h results until the next scan.

## Your data

Everything lives in `%APPDATA%\idx-chart` (named after the app's old name, IDX Chart, and kept so an update finds the data
and licence):

- `market.sqlite`: prices, tickers, settings and the pattern cache;
- `journal.sqlite`: paper-trading books, closed trades, Journal reviews, playbooks and checklists;
- `intraday.sqlite`: stored 5m and 1h bars of liquid stocks, kept when **Store intraday history** is on;
- `logs\`: the app's log files;
- `backups\`: a daily copy of the databases, keeping the 3 newest.

Uninstalling keeps this folder. Delete it by hand to remove the data.

**Foreign flow** (experimental, off by default): daily foreign buying and selling of each IDX stock, downloaded from
idx.co.id. Turn it on in **Settings → Foreign flow (experimental)** after reading its notice; with it off, Chartwizard makes
no request to idx.co.id. Days can be missing when the website refuses the download. The rupiah amounts are estimates (net
shares × the day's average traded price).

**Settings → Database → Back up…** saves a copy of the database wherever you choose. **Restore…** replaces the database
with a backup you pick; the app restarts to do it.

## Paper trading and Journal

Paper trading is free. Each wallet (IDR or USD) has its own paper book with a starting balance, fee schedule, board rules and
day-trade setting, and a book can be archived to keep its history read-only. Orders fill against the chart's price with the
book's fees, partial closes keep the realised P&L on the open trade, and stops, targets and pending orders follow the live
price when a live feed is on.

The **Journal** tab reads those paper books: KPIs, an equity curve, a calendar heatmap of daily P&L, behaviour breakdowns and
the closed trades, filtered by timeframe (**All**, **Today**, **30D**, **90D**, **YTD**) and by ticker, side, result or
review status. Opening a trade shows its review — setup, thesis, notes, tags, mistakes, emotions, confidence, plan
adherence, process grade and review status — saved beside the trade.

- **Playbooks:** versioned checklists; picking a playbook on a trade snapshots its checklist for that review, so later edits
  leave old reviews as they were.
- **Leak Ledger:** mistakes ranked by their P&L impact.
- **What-If Rule Lab:** replays the closed trades under a maximum trades per day, a daily loss limit in R, or by skipping
  chosen mistake tags, and compares the result with the baseline. It simulates past trades; it is not a prediction.
- **Weekly Review:** the last 7 days: trades, P&L, win rate, average R, best and worst trade, top leak and a suggested
  experiment.
- **Suggestions:** local rule-based hints from the trade's own data (such as `intraday` or `no stop`) that you apply and save
  yourself. Nothing leaves your PC.
- **Share:** export the filtered trades as CSV, or copy a Markdown report at Public (anonymous), Coach (with notes) or Full
  (everything) detail.

## Arthara (extra data)

Arthara is a market-data service for the IDX. With your own Arthara key, Chartwizard adds its **broker summary**: who
bought and who sold a stock each day, with each broker's net value, split into foreign and domestic. It shows in the
**Brokers** panel beside the chart and feeds four Screener metrics (broker accumulation and foreign-desk net). Arthara also
supplies **exact foreign flow**, described below. Chartwizard does not provide a key or sell this data: you need an Arthara
plan, and every download spends that plan's requests. Open **Settings → Arthara**, paste the key and choose **Save**; the
first time, you agree to the Arthara data notice. With no key saved, Chartwizard makes no request to Arthara.

Settings shows your plan and the requests left, and under **Broker summary** it picks how much to collect:

- **Off**: nothing is downloaded, and the Brokers panel stays empty.
- **Open stock only**: nothing in the background; the stock you open on the chart is fetched (the last 60 sessions).
- **Weekly**: after each sync, every stock that is 5 sessions behind is brought up to date.
- **Liquid daily, rest weekly**: stocks trading at or above **Liquid means** are kept current every day, the rest weekly.
- **Daily**: every stock is brought up to date every day.

The setting shows an estimate of the calls each choice makes in a month. A call carries up to 3 stocks, and each call
costs one Market request. The three sweep modes also collect history (60 sessions, 1 or 3 years, by **Broker history**)
for the liquid stocks, using only requests the daily sweeps will not need. **Keep in reserve** (500 by default) is the
number of Market requests a download leaves untouched, so a sweep stops before it uses them. One run makes at most 600
calls and the next run continues.

**Foreign flow** has its own choice beside it, with the same five modes. It is each stock's exact daily foreign buying and
selling in rupiah, where the idx.co.id download only estimates the amounts. It shows in the **Net Foreign** pane, where a
value that is still an idx.co.id estimate is marked `≈`, and it feeds the Screener's four foreign columns. A sweep of the
whole market costs about 280 calls, so the estimate beside the choice follows the same rule as for brokers. The first time a
stock's flow is fetched, its whole history comes in one call. With the flow mode on **Daily**, the idx.co.id switch can be
turned off: Arthara keeps the Screener's foreign columns current by itself. **Liquid daily** keeps the liquid stocks current
every day and the rest weekly, so under it the Screener's foreign columns are current for the liquid stocks only. With
**Weekly**, the Screener's foreign columns are blank for the sessions not yet collected unless the idx.co.id switch stays on.

The data is kept in `arthara.sqlite` beside `market.sqlite`. It is not part of the daily backup or **Back up…**, because
it is large and can be downloaded again. **Remove** on the key stops every download and keeps what was collected.

On a VPS, `chartwizard --headless arthara-key --accept-notice` reads the key from stdin and records the agreement.
The Investor plan allows 3 different addresses a day on one key, so the desktop app and a VPS can share a key, but a
fourth address is refused until the next day.

## AI agents (MCP)

With Pro, Claude Desktop and Claude Code can read what Chartwizard knows through the Model Context Protocol: a chart as a
picture and as numbers, its patterns, the Scanner, the Screener, the Sectors view and the pattern backtest. An agent cannot
sync or edit the watchlist. The one thing it can change is the engine thresholds (`set_engine_settings`), so that it can
tune them and read the backtest that results; that saves them exactly as the Settings tab does, and the rescan and
backtest rebuild that follow take about 25 minutes. Access works only while Chartwizard is open.

Turn on **Settings → AI agents (MCP) → Allow AI agents to read Chartwizard data and change the engine thresholds**. The section then shows the exact
config to copy:

- **Claude Desktop:** paste the JSON into `claude_desktop_config.json`, then restart Claude Desktop.
- **Claude Code:** run the `claude mcp add chartwizard …` command once in a terminal.

Both run the app's own `Chartwizard.exe` as the connector, so nothing else needs installing. Turning the switch off closes
the connection; the agent's next call says Chartwizard isn't open or access is off.

The tools that read (and `set_engine_settings`):

- `get_status`: the latest data date, live bars, the last sync, the app version, and rescan and backtest progress.
- `list_tickers`: tickers with name and last bar date, matched on code or name.
- `get_watchlist`: the codes on your watchlist.
- `list_indicators`: the indicator catalogue with each indicator's params.
- `get_chart_data`: one ticker's latest bars as CSV, with indicators and the patterns found.
- `get_chart_image`: a 1280×720 PNG of the chart as the app draws it, with a caption.
- `scan_patterns`: the Scanner's patterns across the market (Rp 1 bn liquidity floor by default).
- `list_screens`: the Screener's presets, your saved screens and the metric keys.
- `run_screen`: a preset, a saved screen or your own rules run over the market.
- `get_sectors`: sector returns and their rotation quadrant against IHSG.
- `get_engine_settings`: the engine thresholds: defaults, your overrides and which must be whole numbers.
- `set_engine_settings`: replaces your saved thresholds (`{}` resets them), then rescans and rebuilds the backtest.
- `get_backtest`: each pattern's past signals, win rate, returns and target rate on IDX, under the current thresholds.
- `run_strategy`: the same signals as trades under exit rules (stop, target, trailing stop, maximum hold, cost): win rate,
  average win and loss, profit factor, expectancy and how the trades ended.
- `get_broker_flow`: who is buying and selling on IDX from Arthara's broker summary: the market list, one stock's sellers and
  buyers and where they moved, or one broker's report (what it is leaving and entering, and which entries are still held back).
- `get_journal_summary`: a paper book's KPI, open positions and top setups, mistakes and exit reasons for a timeframe.
- `search_trades`: a paper book's closed trades, filtered by ticker, side, win/loss, review status, setup, mistake and timeframe.
- `get_trade_context`: one trade with its review metadata and playbook checklist snapshot.
- `compare_cohorts`: a paper book's closed trades grouped by setup, symbol, side, exit reason, mistake, emotion or weekday.
- `get_review`: a paper book's review sheet: leaks, setup stats, unreviewed count and review queue.

- `list_paper_orders`: the paper accounts, waiting orders and open positions.
- `list_playbooks`: your playbooks and their checklists.
- `list_price_alerts`: your price alerts, waiting and fired.

The Journal tools are free (no Pro licence needed).

The tools that make changes work only after you also turn on **Let AI agents make changes** in the same section. It is off by
default, and an agent cannot turn it on. On a server: `chartwizard mcp-write on`.

- `place_paper_order`: a market, limit or stop order in the paper account, with stop loss, take profit, tags and a note. It can
  wait for a daily candle (`condition`), leave in steps (`targets`, `stopToEntry`), be cancelled by a close below a level
  (`cancelIfCloseBelow`) and expire (`expiresInSessions`, `expiresOn`).
- `modify_paper_order`, `cancel_paper_order`, `update_paper_brackets`, `close_paper_position`: manage orders and positions.
- `update_trade_journal`: a trade's setup, thesis, notes, tags, mistakes, emotions, grade and review status.
- `update_watchlist`: adds and removes codes.
- `save_screen`: saves a screen to the Screener.
- `create_price_alert`, `delete_price_alert`: an alert shows one notification when its price is reached.
- `sync_now`: starts a sync.

Orders are paper trades: simulated money, never a real order. Those an agent places say "AI agent" in the order panel and carry
the tag `AI agent` in the journal. Resetting the account, deleting data, the licence and API keys are not available to agents.

What an agent reads is sent to that agent's AI provider.

## Run on a Linux VPS

Chartwizard can run with no window on a Linux server (Ubuntu or Debian, x64), so a bot on the same machine can use the
tools above around the clock. `chartwizard --headless` syncs on its usual schedule and serves AI agents until it is
stopped. No display is needed: Chromium reads `--headless` as its own headless mode too, and chart images still render.

**1. Build.** Run the **Linux x64 headless** workflow on GitHub (Actions → Run workflow) and download the
`chartwizard-linux-x64` artifact, or build on the VPS itself with Node 22: `npm run setup && npm run dist:linux`. Either
way you get `Chartwizard-<version>-linux-x64.tar.gz`. It is not published to the releases repo.

**2. Install,** as root:

```bash
apt-get install -y libnss3 libnspr4 libasound2t64
useradd --system --create-home --home-dir /var/lib/chartwizard --shell /usr/sbin/nologin chartwizard
chmod 700 /var/lib/chartwizard
mkdir -p /opt/chartwizard && tar -xzf Chartwizard-*-linux-x64.tar.gz -C /opt/chartwizard --strip-components=1
# Ubuntu 24.04's AppArmor forbids the user namespaces Chromium's sandbox would use, so it needs its setuid helper:
chown root:root /opt/chartwizard/chrome-sandbox && chmod 4755 /opt/chartwizard/chrome-sandbox
ldd /opt/chartwizard/chartwizard | grep 'not found'    # should print nothing; apt-get install whatever it names
```

Do the `chown`/`chmod` again after unpacking an update.

**3. Set up,** once, with the service stopped. Each command prints one line and exits; secrets are read from stdin,
never from the command line:

```bash
cw() { sudo -u chartwizard env IDX_CHART_USER_DATA=/var/lib/chartwizard /opt/chartwizard/chartwizard --headless "$@"; }
read -rs KEY && printf '%s\n' "$KEY" | cw activate        # your Pro licence key; the VPS uses one device seat
cw provider eodhd --accept-notice                          # accepts EODHD's data notice, as the app's checkbox does
read -rs TOKEN && printf '%s\n' "$TOKEN" | cw set-token    # the provider's API token
cw mcp on
cw status
```

If every seat is taken, `activate` lists the devices; free one with `printf '%s\n' "$KEY" | cw release <device-id>`.

**4. Run it** under systemd, with the unit from this repository (`deploy/chartwizard.service`; it is not in the tarball):

```bash
cp chartwizard.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now chartwizard
journalctl -u chartwizard -f
```

**5. Connect the bot.** It must run as the `chartwizard` user, because the socket in `/var/lib/chartwizard` is readable by
that user alone. `cw status` prints its MCP config: the command is `/opt/chartwizard/chartwizard` on
`resources/app.asar/out/main/mcp-bridge.js`, with `ELECTRON_RUN_AS_NODE=1` and `IDX_CHART_USER_DATA=/var/lib/chartwizard`.

**Update:** `systemctl stop chartwizard`, unpack the new tarball over `/opt/chartwizard`, redo the `chrome-sandbox` `chown`/`chmod`,
`systemctl start chartwizard`.
Setup commands also need the service stopped; while it runs they say `stop the service first`.

**Secrets on a server.** A VPS has no desktop keyring, so the licence key and the provider token are only obscured in the
database, not truly encrypted as on Windows. The data folder's `0700` is what protects them: the app sets it at every
start and logs when it had to tighten it.

## Development

Run these from this folder:

| Command | What it does |
|---|---|
| `npm run setup` | Installs the dependencies. Use it instead of a plain `npm ci` or `npm install` (see below). |
| `npm test` | All unit tests (Vitest). |
| `npm run typecheck` | Type-checks the whole project. |
| `npm run test:smoke` | Builds the app and runs the Electron smoke test against a seeded database. |
| `npm run dist` | Builds the Windows x64 installer into `dist\`. |
| `npm run sync:cli` | Syncs a database from the command line (default `data\market.sqlite`). |

The logo is `build\icon.svg`; the header draws the same shapes (`LogoIcon` in `src\renderer\icons.tsx`). After changing it,
run `npx electron scripts/render-icon.mjs` to remake `build\icon.png`, which the installer and the dev window use, and
update `LogoIcon` to match.

To try Pro licensing without Lynk.id or Resend, see "Test the licence flow locally" in [`server/README.md`](server/README.md).

`better-sqlite3` ships ready-built binaries (`prebuilds\win32-x64.node`) and needs no compiler, but npm 10 decides
whether to compile it from the lockfile, which does not record that, so a plain `npm ci` tries `node-gyp rebuild` and
fails without Python. `npm run setup` installs without lifecycle scripts, then runs the two that matter: esbuild's
check and Electron's binary download (`node_modules\electron\install.js`, no longer an install script in Electron 44).

`npm run sync:cli` syncs from the provider given with `--provider` (default `eodhd`) and reads its token from that
provider's environment variable in the shell, `EODHD_API_TOKEN` for EODHD (`--provider yahoo` needs none):

```powershell
$env:EODHD_API_TOKEN = "<token>"
npm run sync:cli
```

To add a provider, write an adapter implementing `DataProvider` (`src\main\providers\types.ts`), add it to `PROVIDERS`
in `src\shared\providers.ts`, and register its factory in `src\main\providers\registry.ts`; typecheck fails until all
three agree.

The recorder scripts in `scripts\` (`record-indicators.mjs`, `record-talib.mjs`) regenerate test fixtures from the
research engine in the separate Stocks research repo. They look for it in a sibling checkout, `..\Stocks`; set
`IDX_RESEARCH_DIR` to its `research_notes\SMA hold cross5` folder if it lives elsewhere. The tests themselves need only
the committed fixtures.

To write an add-on, see [`docs/addons/AUTHORING.md`](docs/addons/AUTHORING.md); to ship one, see
[`docs/addons/DISTRIBUTION.md`](docs/addons/DISTRIBUTION.md).

## Releasing

Releases are made by hand on the public repo `anggakawa/chartwizard-releases`. Installed copies check it for updates, so
a release is also an update for everyone who has auto-update on. `npm run dist` builds with `--publish never`: it writes
the files and uploads nothing.

1. Start from a clean install: `npm run setup`. It is `npm ci --ignore-scripts` plus the esbuild rebuild and the Electron
   download, so the audited lockfile is exactly what ships.
2. Empty `dist\` before building. electron-builder never empties it, so old installers and an old `latest.yml` stay there
   and can be attached by mistake.
3. Raise `version` in `package.json`. Never reuse a version number.
4. Run `npm audit --omit=dev`: it must report no vulnerabilities. A full `npm audit` must show nothing beyond build-time
   tools, and a build-time advisory is reviewed rather than ignored. A security fix in Electron is a reason to cut a release.
5. Run `npm run typecheck`, `npm test` and `npm run test:smoke`, then `npm run dist`, then the smoke suite against the
   packaged app, which also checks that the updater starts in an installed build:

   ```powershell
   $env:IDX_CHART_EXE = "dist\win-unpacked\Chartwizard.exe"
   npx playwright test
   ```

6. Create the release on the releases repo with all three files from the `dist` folder attached before it is published,
   all from that one build (for example `gh release create v<version> <exe> <blockmap> latest.yml --title <title>
   --notes-file <file>`, or a draft that is completed before it is published):
   - `Chartwizard-Setup-<version>.exe`, the installer;
   - `Chartwizard-Setup-<version>.exe.blockmap`, which lets the next update download only what changed;
   - `latest.yml`, which names the newest version and records the installer's size and SHA-512.

   A release published without them is invisible to installed copies or breaks their update. Rebuilding changes the
   installer's hash, so after a rebuild upload all three again.
7. Tag the release `v<version>` every time. The differential download finds the blockmap of the installed version by
   swapping the version inside the download URL, so a tag named any other way silently makes every update a full download.
8. Mark the release as Latest and never as a pre-release: the updater reads only `/releases/latest`.
9. Keep every release and its blockmap: a differential download needs the blockmap of the version the user has installed.
   Do not delete old releases.

The app holds no token and makes no GitHub API calls; it reads the public release download URLs. The app is not code-signed,
so an update is trusted through HTTPS to `github.com`, the SHA-512 in `latest.yml` (it catches a corrupted download, not a
malicious release) and the security of the GitHub account that publishes to the releases repo. That account must have
two-factor authentication, and any token used for releases is fine-grained, limited to that repository, and short-lived.
electron-updater sends a random per-install ID (`x-user-staging-id`, stored in the user-data folder's `.updaterId`) with
each feed request to `github.com`: it is a stable identifier but not a secret. An install made for "Anyone who uses this
computer" (per-machine) shows a Windows administrator prompt when Restart now runs the update, because the installer
offers that choice.

---

Personal research tool — not investment advice.
