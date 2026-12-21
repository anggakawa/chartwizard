import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { panelResponse, readPanelHtml } from '../../../src/main/addons/panel-page';
import { ADDON_PANEL_SCHEME, addonPanelUrl, parseAddonPanelUrl } from '../../../src/shared/addon-panel';

const temps: string[] = [];
afterEach(() => { while (temps.length > 0) rmSync(temps.pop()!, { recursive: true, force: true }); });

function panelAt(entry: string, html = '<html><head><title>x</title></head><body>hi</body></html>') {
  const dir = mkdtempSync(join(tmpdir(), 'cw-panel-'));
  temps.push(dir);
  const rootDir = join(dir, 'pkg');
  mkdirSync(rootDir);
  writeFileSync(join(rootDir, 'panel.html'), html);
  writeFileSync(join(dir, 'secret.html'), 'outside the package');
  return { addonId: 'acme.desk', id: 'side', title: 'Desk', placement: 'chart-sidebar' as const, entry, rootDir };
}

describe('add-on panel addresses', () => {
  it('round-trips the add-on, the panel and nothing else, whatever theme CSS it carries', () => {
    const url = addonPanelUrl('acme.desk', 'side', ':root{--bg:#fff;}/*?&#%*/');
    expect(url.startsWith(`${ADDON_PANEL_SCHEME}://`)).toBe(true);
    expect(parseAddonPanelUrl(url)).toEqual({ addonId: 'acme.desk', panelId: 'side' });
  });

  it('refuses an address that does not name one add-on and one panel', () => {
    for (const bad of ['', 'https://panel/a.b/c', 'cw-panel://panel/a.b', 'cw-panel://panel/a.b/c/d', 'cw-panel://other/a.b/c', 'cw-panel://panel/a.b/%E0%A4%A']) {
      expect(parseAddonPanelUrl(bad), bad).toBeNull();
    }
  });
});

describe('add-on panel pages', () => {
  it('serves the panel with the bridge first in its head, under a policy that allows inline scripts and no network', async () => {
    const res = panelResponse(addonPanelUrl('acme.desk', 'side', ''), [panelAt('panel.html')]);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const csp = res.headers.get('content-security-policy')!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'unsafe-inline'");
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toMatch(/connect-src|allow-same-origin|https?:/);
    const html = await res.text();
    expect(html.indexOf('window.chartwizard')).toBeGreaterThan(html.indexOf('<head>'));
    expect(html.indexOf('window.chartwizard')).toBeLessThan(html.indexOf('<title>x</title>'));
  });

  it('wraps a fragment without a head, and leaves a <header> alone', async () => {
    const res = panelResponse(addonPanelUrl('acme.desk', 'side', ''), [panelAt('panel.html', '<header>Top</header>')]);
    const html = await res.text();
    expect(html).toContain('<body><header>Top</header></body>');
    expect(html).toContain('window.chartwizard');
  });

  it('answers 404 for an unknown panel and for one whose entry leaves the package', () => {
    expect(panelResponse(addonPanelUrl('acme.desk', 'nope', ''), [panelAt('panel.html')]).status).toBe(404);
    expect(panelResponse(addonPanelUrl('acme.desk', 'side', ''), [panelAt('../secret.html')]).status).toBe(404);
    expect(() => readPanelHtml([panelAt('../secret.html')], 'acme.desk', 'side')).toThrow('escapes');
  });
});

it('the app page may frame add-on panels and nothing else, and still refuses inline scripts', () => {
  const page = readFileSync(resolve('src/renderer/index.html'), 'utf8');
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(page)![1];
  const rules = csp.split(';').map(s => s.trim());
  expect(rules).toContain(`frame-src ${ADDON_PANEL_SCHEME}:`);
  expect(rules).toContain("script-src 'self'");
});
