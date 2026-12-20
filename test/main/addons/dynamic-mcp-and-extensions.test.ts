import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createMcpHost } from '../../../src/main/mcp/host';
import { createBridge } from '../../../src/mcp/bridge';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { allThemes, setAddonThemes, themeById } from '../../../src/renderer/chart/theme';
import {
  addonIndicatorCacheKey, indicatorDef, searchIndicators, setAddonIndicators, setCachedAddonIndicator,
} from '../../../src/renderer/chart/indicators';
import { presetCategoriesFor, presetsFor, setAddonScreenerPresets } from '../../../src/renderer/screener/presets';
import {
  fmtMetric, metricGroups, metricKeysFor, metricMeta, metricOptions, setAddonScreenerMetrics,
} from '../../../src/renderer/screener/metrics-meta';
import { orderedColumns, runScreen, screenCsv, usesBrokers, usesFlow, usesFundamentals } from '../../../src/renderer/screener/screen';
import { emptyHistory, isCommunityMetricKey, isMetricKey, METRIC_KEYS, parseRule, parseScreens, type Metrics, type ScreenerRow } from '../../../src/shared/screener';

const quietLog = { info() {}, warn() {}, error() {} };
const temps: string[] = [];
afterEach(() => {
  setAddonThemes([]);
  setAddonIndicators([]);
  setAddonScreenerMetrics([]);
  setAddonScreenerPresets([]);
  while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('Phase 3 & 4 extensions (themes, indicators, presets, dynamic MCP tools)', () => {
  it('merges community themes, indicators, and screener presets dynamically', () => {
    setAddonThemes([{
      addonId: 'acme.pack',
      id: 'dracula',
      label: 'Dracula',
      hint: 'Purple dark',
      dark: true,
      chart: { bull: '#50fa7b', bear: '#ff5555' },
      ui: { accent: '#bd93f9' },
    }]);
    expect(allThemes().some(t => t.id === 'acme.pack:dracula')).toBe(true);
    expect(themeById('acme.pack:dracula').chart.bull).toBe('#50fa7b');
    expect(themeById('acme.pack:dracula').ui.accent).toBe('#bd93f9');

    setAddonIndicators([{
      addonId: 'acme.pack',
      id: 'vwap_z',
      name: 'VWAP Z-Score',
      category: 'Community',
      placement: 'pane',
      valueFormat: 'number',
      params: [{ kind: 'number', key: 'period', label: 'Period', min: 2, max: 200, step: 1, default: 20 }],
      description: 'Z-score from VWAP',
    }]);
    expect(searchIndicators('vwap z', 'Community').map(d => d.id)).toEqual(['acme.pack:vwap_z']);
    const def = indicatorDef('acme.pack:vwap_z')!;
    const bars = [{ t: 20260101, o: 100, h: 105, l: 95, c: 102, v: 500 }];
    expect(def.compute(bars, { period: 20 }).info).toBe('Computing…');
    const key = addonIndicatorCacheKey('acme.pack', 'vwap_z', bars, { period: 20 });
    setCachedAddonIndicator(key, { lines: [{ label: 'Z', values: [1.5], color: '#50fa7b', kind: 'line' }] });
    expect(def.compute(bars, { period: 20 }).lines[0].values).toEqual([1.5]);

    setAddonScreenerPresets([{
      addonId: 'acme.pack',
      id: 'rocket',
      name: 'Rocket Breakouts',
      description: 'Community breakout preset',
      market: 'IDX',
      filters: [{ metric: 'change1d', op: 'gte', value: 5 }],
      sort: { key: 'change1d', dir: 'desc' },
      columns: ['price', 'change1d'],
    }]);
    expect(presetsFor('IDX').some(p => p.id === 'acme.pack:rocket')).toBe(true);
    expect(presetCategoriesFor('IDX').some(c => c.id === 'community')).toBe(true);
  });

  it('wires community screener.metric columns into metadata, filtering, sorting, CSV, and saved screen parsing', () => {
    setAddonScreenerMetrics([{
      addonId: 'community.squeeze',
      key: 'compression20',
      label: 'Squeeze 20D',
      format: 'percent',
      description: '20-day range compression vs 60-day range',
    }]);

    const key = 'community.squeeze:compression20' as const;
    expect(isCommunityMetricKey(key)).toBe(true);
    expect(isMetricKey(key)).toBe(true);
    expect(metricKeysFor('IDX')).toContain(key);
    expect(metricGroups('IDX')).toContain('Community');
    expect(metricOptions('IDX').find(o => o.group === 'Community')?.keys).toEqual([key]);
    expect(metricMeta('IDX')[key]?.label).toBe('Squeeze 20D');
    expect(fmtMetric(key, 14.25, 'IDX')).toBe('+14.25%');

    const parsedRule = parseRule({ metric: key, op: 'gte', value: 10 });
    expect(parsedRule).toEqual({ metric: key, op: 'gte', value: 10 });
    const parsedScreens = parseScreens([{
      id: 's1', name: 'Squeeze', description: 'Tight stocks',
      filters: [parsedRule!],
      sort: { key, dir: 'desc' },
      columns: ['price', key],
    }]);
    expect(parsedScreens).not.toBeNull();
    expect(orderedColumns([key, 'price'])).toEqual(['price', key]);

    const baseMetrics = Object.fromEntries(METRIC_KEYS.map(k => [k, null])) as Metrics;
    const makeRow = (code: string, price: number, val: number | null): ScreenerRow => ({
      code, name: code, sector: null, industry: null,
      metrics: { ...baseMetrics, price, [key]: val },
      history: emptyHistory(),
    });
    const rows = [
      makeRow('BBCA', 9500, 12.5),
      makeRow('BBRI', 4800, 24.0),
      makeRow('TLKM', 3000, 5.0),
      makeRow('ASII', 5100, null),
    ];
    const screen = { filters: [parsedRule!], sort: { key, dir: 'desc' as const }, columns: ['price' as const, key] };
    expect(usesFundamentals(screen)).toBe(false);
    expect(usesFlow(screen)).toBe(false);
    expect(usesBrokers(screen)).toBe(false);

    const matched = runScreen(rows, screen);
    expect(matched.map(r => r.code)).toEqual(['BBRI', 'BBCA']);
    const csv = screenCsv(matched, screen.columns);
    expect(csv).toContain(`code,name,sector,industry,price,${key}`);
    expect(csv).toContain('BBRI,BBRI,,,4800,24');
  });

  it('discovers and invokes dynamic add-on MCP tools over the local pipe alongside built-in tools', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cw-mcp-dyn-'));
    temps.push(dir);
    const host = createMcpHost({
      userData: dir,
      log: quietLog,
      now: () => new Date(),
      call: async tool => ({ text: JSON.stringify({ builtin: tool }) }),
      listDynamicTools: () => [{
        name: 'acme_alpha__score_ticker',
        description: '[acme.alpha] Score a ticker',
        inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
        readOnly: true,
      }],
      callDynamicTool: async (name, args) => ({
        text: JSON.stringify({ dynamic: name, args }),
      }),
    });
    await host.open();
    const bridge = createBridge({ userData: dir, version: '0.10.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await bridge.connect(serverTransport);
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(clientTransport);

    try {
      const listed = await client.listTools();
      expect(listed.tools.some(t => t.name === 'get_status')).toBe(true);
      expect(listed.tools.some(t => t.name === 'acme_alpha__score_ticker')).toBe(true);

      const dynRes = await client.callTool({ name: 'acme_alpha__score_ticker', arguments: { code: 'BBCA' } });
      expect(dynRes.isError).not.toBe(true);
      const first = (dynRes.content as { type: string; text: string }[])[0];
      expect(JSON.parse(first.text)).toEqual({ dynamic: 'acme_alpha__score_ticker', args: { code: 'BBCA' } });
    } finally {
      await client.close();
      await bridge.close();
      await host.close();
    }
  });
});
