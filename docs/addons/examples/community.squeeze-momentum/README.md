# Squeeze Momentum Suite (`community.squeeze-momentum`)

Pure sandboxed SDK v3 compute add-on for Chartwizard — zero host permissions required.

## Included extensions

1. **Chart Indicator (`chart.indicator`)** — **Squeeze Momentum**: Bollinger Band vs. Keltner Channel compression with a 4-color linear-regression momentum histogram.
2. **Pattern Detector (`engine.detector`)** — **Volatility Squeeze Breakout**: flags releases out of 5+ bar squeezes with ATR-based target and invalidation levels.
3. **Screener Columns (`screener.metric`)** — **Squeeze Ratio %** (negative = active squeeze) and **Squeeze Mom** (ATR-normalized momentum impulse).
4. **Screener Preset (`screener.preset`)** — **Volatility Squeeze Candidates**: finds liquid IDX stocks currently coiled inside a squeeze, sorted tightest first.

## Install locally

1. Enable **Developer Mode** in **Settings → Add-ons**.
2. Click **Install from Local Folder…** and pick this folder.
3. Add **Squeeze Momentum** from the Chart **Indicators** dialog or open the **Community → Volatility Squeeze Candidates** preset in the **Screener** tab.
