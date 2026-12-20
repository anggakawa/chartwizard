#!/usr/bin/env node
// Chartwizard Community Add-on CLI (`cw-addon`):
//   node scripts/cw-addon.mjs init <dir> [--id <pub.slug>] [--template full|indicator|theme|panel|mcp]
//   node scripts/cw-addon.mjs validate <dir>
//   node scripts/cw-addon.mjs pack <dir> [--out <file.cwaddon.json>]
// Zero-external-runtime CLI using Node 22 built-ins so anyone can scaffold, validate, and pack SDK v3 extensions.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';

const ID_RE = /^[a-z0-9][a-z0-9.-]{1,63}$/;
const RESERVED_PREFIX = 'chartwizard.';
const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;

function fail(msg) {
  console.error(`Error: ${msg}`);
  process.exit(1);
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function walkFiles(rootDir) {
  const out = {};
  const walk = cur => {
    for (const d of readdirSync(cur, { withFileTypes: true })) {
      if (d.name === '.git' || d.name === 'node_modules' || d.name.endsWith('.cwaddon.json')) continue;
      const full = join(cur, d.name);
      if (d.isSymbolicLink()) fail(`Symlinks are not allowed in add-on packages: ${full}`);
      if (d.isDirectory()) { walk(full); continue; }
      if (!d.isFile()) continue;
      const rel = relative(rootDir, full).split(sep).join('/');
      if (rel !== 'manifest.json') out[rel] = readFileSync(full);
    }
  };
  walk(rootDir);
  return out;
}

function isUtf8Text(path) {
  return /\.(mjs|js|cjs|ts|json|html|css|svg|md|txt)$/i.test(path);
}

function validateAddonDir(dir) {
  const root = resolve(dir);
  const manifestPath = join(root, 'manifest.json');
  if (!existsSync(manifestPath)) fail(`Missing manifest.json in ${root}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const errors = [];
  if (![1, 2, 3].includes(manifest.sdkVersion)) errors.push('sdkVersion must be 1, 2 or 3');
  if (typeof manifest.id !== 'string' || !ID_RE.test(manifest.id)) errors.push('id must match /^[a-z0-9][a-z0-9.-]{1,63}$/');
  if (typeof manifest.id === 'string' && manifest.id.startsWith(RESERVED_PREFIX)) errors.push('id cannot start with reserved "chartwizard." prefix');
  if (typeof manifest.name !== 'string' || !manifest.name.trim()) errors.push('name is required');
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+/.test(manifest.version)) errors.push('version must be semver (e.g. 1.0.0)');
  if (typeof manifest.publisher !== 'string' || !manifest.publisher.trim()) errors.push('publisher is required');
  if (manifest.tier !== 'community') errors.push('community store add-ons must set tier: "community"');
  if (manifest.entitlementId !== undefined) errors.push('community add-ons must not declare entitlementId');
  if (!Array.isArray(manifest.capabilities)) errors.push('capabilities must be an array');
  if (!Array.isArray(manifest.markets) || manifest.markets.length === 0) errors.push('markets must list at least one market');
  if (!Array.isArray(manifest.permissions)) errors.push('permissions must be an array');
  if (!Array.isArray(manifest.settingsSchema)) errors.push('settingsSchema must be an array');
  if (typeof manifest.main !== 'string' || !manifest.main.trim()) errors.push('main is required');

  const checkRel = (label, rel) => {
    const abs = resolve(root, rel);
    if (!abs.startsWith(root + sep)) errors.push(`${label} escapes package root: ${rel}`);
    else if (!existsSync(abs)) errors.push(`${label} file not found: ${rel}`);
  };
  if (manifest.main && manifest.main !== 'declarative') checkRel('main', manifest.main);
  if (manifest.computeEntry) checkRel('computeEntry', manifest.computeEntry);
  for (const p of manifest.contributions?.panels ?? []) checkRel(`panel "${p.id}"`, p.entry);

  if (errors.length > 0) fail(`Manifest validation failed:\n  - ${errors.join('\n  - ')}`);
  return { root, manifest };
}

function cmdInit(args) {
  const targetDir = args[0];
  if (!targetDir) fail('Usage: cw-addon init <dir> [--id <publisher.slug>] [--template full|indicator|theme|panel|mcp]');
  const idIdx = args.indexOf('--id');
  const tplIdx = args.indexOf('--template');
  const slug = basename(resolve(targetDir)).toLowerCase().replace(/[^a-z0-9-]/g, '-') || 'my-addon';
  const id = idIdx >= 0 && args[idIdx + 1] ? args[idIdx + 1] : `community.${slug}`;
  const template = tplIdx >= 0 && args[tplIdx + 1] ? args[tplIdx + 1] : 'full';
  const publisher = id.includes('.') ? id.split('.')[0] : 'community';

  const root = resolve(targetDir);
  mkdirSync(root, { recursive: true });

  const isThemeOnly = template === 'theme';
  const manifest = {
    sdkVersion: 3,
    id,
    name: slug.replace(/(^|-)(\w)/g, (_, s, c) => `${s ? ' ' : ''}${c.toUpperCase()}`),
    version: '0.1.0',
    publisher,
    description: `Custom Chartwizard ${template} extension.`,
    tier: 'community',
    categories: isThemeOnly ? ['themes'] : template === 'indicator' ? ['indicators'] : template === 'panel' ? ['panels'] : template === 'mcp' ? ['mcp'] : ['indicators', 'panels', 'themes', 'mcp'],
    tags: [template, 'community'],
    capabilities: isThemeOnly
      ? ['ui.theme']
      : ['ui.theme', 'chart.indicator', 'engine.detector', 'ui.panel', 'ui.command', 'mcp.tools', 'events.hook'],
    markets: ['IDX', 'US', 'CC'],
    permissions: isThemeOnly ? [] : ['data:read:bars', 'ui:panel', 'ui:command', 'events:subscribe', 'mcp:expose'],
    settingsSchema: [],
    main: isThemeOnly ? 'declarative' : 'index.mjs',
    ...(isThemeOnly ? {} : { computeEntry: 'compute.mjs' }),
    minAppVersion: '0.9.10',
    contributions: {
      themes: [{
        id: 'emerald-night',
        label: 'Emerald Night',
        hint: 'Custom community dark palette',
        dark: true,
        chart: { bull: '#10b981', bear: '#f43f5e', bg: '#0b1116' },
        ui: { bg: '#0b1116', panel: '#111921', accent: '#10b981' },
      }],
      ...(isThemeOnly ? {} : {
        indicators: [{
          id: 'ema-ribbon',
          name: 'EMA Midline',
          category: 'Community',
          placement: 'price',
          valueFormat: 'price',
          params: [{ kind: 'number', key: 'period', label: 'Period', min: 2, max: 200, step: 1, default: 21 }],
          description: 'Sample sandboxed EMA indicator.',
        }],
        detectors: [{
          id: 'three-green',
          name: 'Three Green Bars',
          kind: 'candle',
          description: 'Detects 3 consecutive higher closes.',
        }],
        panels: [{
          id: 'workspace',
          title: 'Extension Desk',
          placement: 'chart-sidebar',
          entry: 'panel/index.html',
        }],
        commands: [{
          id: 'ping',
          label: 'Run Sample Add-on Command',
          action: 'ping',
        }],
        mcpTools: [{
          name: 'summary_bars',
          description: 'Summarize recent bar range for a ticker',
          inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
          readOnly: true,
        }],
        events: ['ticker:focus'],
      }),
    },
  };

  writeFileSync(join(root, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  writeFileSync(join(root, 'README.md'), `# ${manifest.name}\n\n${manifest.description}\n\n## Local Dev\n\n1. Enable Developer Mode in Chartwizard → Settings → Add-ons.\n2. Click **Install from Local Folder…** and select this directory.\n3. Edit code and click **Reload** for instant hot-reload.\n`, 'utf8');

  if (!isThemeOnly) {
    writeFileSync(join(root, 'compute.mjs'), `// Pure compute module (runs in Chartwizard's isolated VM sandbox with math helpers).
export const indicators = {
  'ema-ribbon'(bars, params, helpers) {
    const period = Number(params.period ?? 21);
    const values = helpers.ema(bars.map(b => b.c), period);
    return {
      lines: [{ label: \`EMA \${period}\`, values, color: '#10b981', kind: 'line', width: 2 }],
    };
  },
};

export const detectors = {
  'three-green'(bars) {
    const hits = [];
    for (let i = 2; i < bars.length; i++) {
      if (bars[i].c > bars[i - 1].c && bars[i - 1].c > bars[i - 2].c && bars[i].c > bars[i].o) {
        hits.push({
          kind: 'candle',
          name: 'Three Green',
          bias: 'bullish',
          status: 'confirmed',
          startIdx: i - 2,
          endIdx: i,
          score: 0.72,
          points: [{ idx: i, price: bars[i].c, role: 'breakout' }],
        });
      }
    }
    return hits.slice(-10);
  },
};
`, 'utf8');

    writeFileSync(join(root, 'index.mjs'), `// Runtime add-on entry (runs inside Chartwizard's isolated utilityProcess host).
export default {
  activate(ctx) {
    let lastFocused = null;
    ctx.log.info('activated');
    return {
      deactivate() { ctx.log.info('deactivated'); },
      getStatus() { return { ready: true, headline: lastFocused ? \`Focused: \${lastFocused}\` : 'Ready' }; },
      actions: {
        async ping(args) {
          return { ok: true, received: args ?? null, lastFocused };
        },
        async tickerStats(args) {
          const code = typeof args?.code === 'string' ? args.code : (lastFocused ?? 'BBCA');
          const bars = await ctx.marketData.getBars(code, 'D', 20);
          const last = bars[bars.length - 1] ?? null;
          return { code, count: bars.length, lastClose: last?.c ?? null };
        },
      },
      async callMcpTool(name, args) {
        if (name === 'summary_bars') {
          const code = String(args?.code ?? 'BBCA');
          const bars = await ctx.marketData.getBars(code, 'D', 20);
          const closes = bars.map(b => b.c);
          const hi = closes.length ? Math.max(...closes) : null;
          const lo = closes.length ? Math.min(...closes) : null;
          return { text: JSON.stringify({ code, bars: bars.length, high20: hi, low20: lo }) };
        }
        throw new Error(\`Unknown tool: \${name}\`);
      },
      onEvent(ev) {
        if (ev.kind === 'ticker:focus' && typeof ev.payload.code === 'string') {
          lastFocused = ev.payload.code;
          ctx.emitStatusChange();
        }
      },
    };
  },
};
`, 'utf8');

    mkdirSync(join(root, 'panel'), { recursive: true });
    writeFileSync(join(root, 'panel', 'index.html'), `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Extension Desk</title></head>
<body style="padding:12px">
  <h3 style="margin:0 0 8px">Extension Desk</h3>
  <p style="color:var(--muted);margin:0 0 10px">Sandboxed iframe panel synced with Chartwizard theme.</p>
  <button id="btn" style="padding:6px 10px;border:1px solid var(--border);background:var(--accent);color:var(--on-accent);border-radius:6px;cursor:pointer">Fetch Active Ticker Stats</button>
  <pre id="out" style="margin-top:10px;padding:8px;background:var(--panel-2);border-radius:6px;overflow:auto">Click button above…</pre>
  <script>
    document.getElementById('btn').onclick = async () => {
      const ctx = await window.chartwizard.getContext();
      const stats = await window.chartwizard.invokeAction('tickerStats', { code: ctx.activeTicker || 'BBCA' });
      document.getElementById('out').textContent = JSON.stringify(stats, null, 2);
    };
  </script>
</body>
</html>
`, 'utf8');
  }

  console.log(`Scaffolded Chartwizard SDK v3 add-on "${id}" in ${root}`);
}

function cmdValidate(args) {
  const dir = args[0] ?? '.';
  const { root, manifest } = validateAddonDir(dir);
  const files = walkFiles(root);
  console.log(`VALID: ${manifest.id}@${manifest.version} (SDK v${manifest.sdkVersion}, ${Object.keys(files).length} files)`);
}

function buildPackageBytes(dir) {
  const { root, manifest } = validateAddonDir(dir);
  const rawFiles = walkFiles(root);
  const files = {};
  for (const [rel, buf] of Object.entries(rawFiles)) {
    files[rel] = isUtf8Text(rel)
      ? { encoding: 'utf8', data: buf.toString('utf8') }
      : { encoding: 'base64', data: buf.toString('base64') };
  }
  const pkg = { format: 2, manifest, files };
  const bytes = Buffer.from(JSON.stringify(pkg), 'utf8');
  if (bytes.byteLength > MAX_PACKAGE_BYTES) {
    fail(`Package exceeds max size (${bytes.byteLength} > ${MAX_PACKAGE_BYTES} bytes)`);
  }
  return { root, manifest, bytes };
}

function cmdPack(args) {
  const dir = args[0] ?? '.';
  const outIdx = args.indexOf('--out');
  const { root, manifest, bytes } = buildPackageBytes(dir);
  const outPath = outIdx >= 0 && args[outIdx + 1]
    ? resolve(args[outIdx + 1])
    : join(root, `${manifest.id}-${manifest.version}.cwaddon.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, bytes);
  const digest = sha256Hex(bytes);
  console.log(`Packed ${outPath}`);
  console.log(`  size:   ${bytes.byteLength} bytes`);
  console.log(`  sha256: ${digest}`);
}

async function cmdPublish(args) {
  const dir = args[0] ?? '.';
  const opt = flag => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
  };
  const storeUrl = (opt('--store') ?? process.env.CHARTWIZARD_STORE_URL ?? 'https://store.codewizard.id').replace(/\/+$/, '');
  const token = opt('--token') ?? process.env.CHARTWIZARD_STORE_TOKEN;
  if (!token) fail('Missing --token <session-token> (or CHARTWIZARD_STORE_TOKEN). Sign in on the store web app to get your token.');
  const channel = opt('--channel') ?? 'stable';
  const repo = opt('--repo');

  const { manifest, bytes } = buildPackageBytes(dir);
  const qs = new URLSearchParams({ channel });
  if (repo) qs.set('repo', repo);
  const res = await fetch(`${storeUrl}/v3/publish?${qs.toString()}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/vnd.chartwizard.addon+json',
    },
    body: bytes,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = Array.isArray(body.errors) ? body.errors.join('; ') : (body.error ?? `HTTP ${res.status}`);
    fail(`Publish failed: ${detail}`);
  }
  console.log(`Published ${manifest.id}@${manifest.version} to ${storeUrl}`);
  console.log(`  assetUrl: ${body.assetUrl}`);
  console.log(`  sha256:   ${body.sha256}`);
}

const [sub, ...rest] = process.argv.slice(2);
if (sub === 'init') cmdInit(rest);
else if (sub === 'validate') cmdValidate(rest);
else if (sub === 'pack') cmdPack(rest);
else if (sub === 'publish') await cmdPublish(rest);
else {
  console.log('Usage:\n  node scripts/cw-addon.mjs init <dir> [--id <pub.slug>] [--template full|indicator|theme|panel|mcp]\n  node scripts/cw-addon.mjs validate <dir>\n  node scripts/cw-addon.mjs pack <dir> [--out <file>]\n  node scripts/cw-addon.mjs publish <dir> --store <url> --token <token> [--channel stable|beta]');
  process.exit(sub ? 1 : 0);
}
