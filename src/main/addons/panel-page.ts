// The page of an SDK v3 `ui.panel` add-on view: its HTML with the `window.chartwizard` bridge put in, under a policy of its own.
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { AddonPanelContribution } from '../../shared/addon-sdk';
import { parseAddonPanelUrl } from '../../shared/addon-panel';

export type ActivePanel = AddonPanelContribution & { readonly addonId: string; readonly rootDir?: string };

/** Inline scripts and styles only: no network, no other files. `sandbox` keeps the origin opaque however the page is opened. */
const PANEL_CSP = [
  "default-src 'none'", "style-src 'unsafe-inline'", "script-src 'unsafe-inline'", 'img-src data: blob:', 'font-src data:',
  "base-uri 'none'", "form-action 'none'", 'sandbox allow-scripts',
].join('; ');

/** The panel's own HTML, for an add-on that is active. Throws when there is no such panel or its entry is outside the package. */
export function readPanelHtml(panels: readonly ActivePanel[], addonId: string, panelId: string): { html: string; title: string } {
  const panel = panels.find(p => p.addonId === addonId && p.id === panelId);
  if (!panel || !panel.rootDir) throw new Error(`Panel "${panelId}" not found for active add-on "${addonId}".`);
  const root = resolve(panel.rootDir);
  const file = resolve(root, panel.entry);
  if (!file.startsWith(root + sep)) throw new Error('Panel entry escapes add-on package directory.');
  return { html: readFileSync(file, 'utf8'), title: panel.title };
}

/** Puts the theme's CSS variables and the `window.chartwizard` postMessage bridge first in the panel's head. */
function wrapPanelHtml(rawHtml: string, addonId: string, panelId: string): string {
  const bridge = `<style id="__cw_theme"></style><script>(function(){
    const themeEl = document.getElementById('__cw_theme');
    try { themeEl.textContent = decodeURIComponent(location.hash.slice(1)); } catch {}
    let nextId = 1;
    const pending = new Map();
    const themeListeners = new Set();
    window.addEventListener('message', function(ev) {
      const m = ev.data;
      if (!m || !m.__cwHost) return;
      if (m.type === 'theme' && typeof m.css === 'string') {
        themeEl.textContent = m.css;
        themeListeners.forEach(fn => { try { fn(m.themeId); } catch {} });
        return;
      }
      if (m.type === 'reply' && pending.has(m.rpcId)) {
        const p = pending.get(m.rpcId);
        pending.delete(m.rpcId);
        if (m.ok) p.resolve(m.value);
        else p.reject(new Error(m.error || 'Panel RPC failed'));
      }
    });
    function call(method, args) {
      const rpcId = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(rpcId, { resolve, reject });
        window.parent.postMessage({ __cwPanel: true, rpcId, method, args }, '*');
      });
    }
    window.chartwizard = Object.freeze({
      addonId: ${JSON.stringify(addonId)},
      panelId: ${JSON.stringify(panelId)},
      invokeAction: (action, args) => call('invokeAction', { action, args }),
      openTicker: (code, tf) => call('openTicker', { code, tf }),
      getContext: () => call('getContext', {}),
      onThemeChange: (fn) => { themeListeners.add(fn); return () => themeListeners.delete(fn); },
    });
  })();</script>`;
  const head = /<head(\s[^>]*)?>/i;
  if (head.test(rawHtml)) return rawHtml.replace(head, tag => tag + bridge);
  return `<!doctype html><html><head><meta charset="utf-8">${bridge}</head><body>${rawHtml}</body></html>`;
}

/** The answer to a request for `url`: the panel's page, or a 404 for anything that is not an active add-on's panel. */
export function panelResponse(url: string, panels: readonly ActivePanel[]): Response {
  const headers = { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': PANEL_CSP, 'cache-control': 'no-store' };
  const ref = parseAddonPanelUrl(url);
  try {
    if (ref) return new Response(wrapPanelHtml(readPanelHtml(panels, ref.addonId, ref.panelId).html, ref.addonId, ref.panelId), { headers });
  } catch {
    // gone or unreadable: the 404 below
  }
  return new Response('Panel not found.', { status: 404, headers });
}
