# Developer Theme Pack (`community.theme-pack`)

Zero-code declarative SDK v3 theme add-on for Chartwizard shipping three dark palettes:

- **Tokyo Night**
- **Dracula**
- **Nord**

Requires zero permissions and executes no JavaScript.

## Install locally

1. Open **Settings → Add-ons** and enable **Developer Mode**.
2. Click **Install from Local Folder…** and pick this directory.
3. Open the chart **Theme** picker to switch to any of the three palettes.

## Pack & publish to the Community Store

```bash
node core/scripts/cw-addon.mjs validate core/docs/addons/examples/community.theme-pack
node core/scripts/cw-addon.mjs pack core/docs/addons/examples/community.theme-pack
node core/scripts/cw-addon.mjs publish core/docs/addons/examples/community.theme-pack --store https://store.codewizard.id --token <TOKEN>
```
