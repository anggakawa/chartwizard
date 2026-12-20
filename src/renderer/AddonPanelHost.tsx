// Sandboxed iframe host for SDK v3 `ui.panel` add-on views (tabs and chart sidebar widgets).
// Enforces `sandbox="allow-scripts"` (opaque origin, zero parent DOM / window.idx / Node access), injects a typed
// `window.chartwizard` postMessage SDK, and keeps Chartwizard's active CSS theme variables synced live.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AddonId } from '../shared/addon-sdk';
import type { ChartTf } from '../shared/ipc';
import { api } from './api';
import { themeById } from './chart/theme';
import { useThemeId } from './chart/useTheme';
import { errorText } from './format';

type Props = {
  addonId: AddonId;
  panelId: string;
  activeTicker?: string | null;
  onOpenTicker?: (code: string, tf?: ChartTf) => void;
};

type PanelRequest = {
  __cwPanel: true;
  rpcId: number;
  method: 'invokeAction' | 'openTicker' | 'getContext';
  args?: Record<string, unknown>;
};

function buildThemeCss(themeId: string): string {
  const theme = themeById(themeId);
  const vars = Object.entries(theme.ui).map(([k, v]) => `--${k}:${v};`).join('');
  return `:root{color-scheme:${theme.dark ? 'dark' : 'light'};${vars}}body{margin:0;background:var(--bg);color:var(--text);font:13px/1.45 system-ui,-apple-system,sans-serif;}`;
}

/** Injects a strict CSP, live CSS variables, and the `window.chartwizard` postMessage bridge into the panel HTML. */
function wrapPanelHtml(rawHtml: string, themeCss: string, addonId: string, panelId: string): string {
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`;
  const bridge = `<style id="__cw_theme">${themeCss}</style><script>(function(){
    let nextId = 1;
    const pending = new Map();
    const themeListeners = new Set();
    window.addEventListener('message', function(ev) {
      const m = ev.data;
      if (!m || !m.__cwHost) return;
      if (m.type === 'theme' && typeof m.css === 'string') {
        const el = document.getElementById('__cw_theme');
        if (el) el.textContent = m.css;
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

  if (/<head[\s>]/i.test(rawHtml)) {
    return rawHtml.replace(/<head([^>]*)>/i, `<head$1>${csp}${bridge}`);
  }
  return `<!doctype html><html><head><meta charset="utf-8">${csp}${bridge}</head><body>${rawHtml}</body></html>`;
}

export function AddonPanelHost({ addonId, panelId, activeTicker = null, onOpenTicker }: Props) {
  const themeId = useThemeId();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState<{ html: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof api.readAddonPanelHtml !== 'function') return;
    let alive = true;
    setError(null);
    api.readAddonPanelHtml(addonId, panelId).then(
      res => { if (alive) setLoaded(res); },
      e => { if (alive) setError(errorText(e)); },
    );
    return () => { alive = false; };
  }, [addonId, panelId]);

  const initialThemeCss = useMemo(() => buildThemeCss(themeId), []);
  const srcDoc = useMemo(
    () => (loaded ? wrapPanelHtml(loaded.html, initialThemeCss, addonId, panelId) : null),
    [loaded, initialThemeCss, addonId, panelId],
  );

  // Sync theme changes live into the running iframe without reloading it.
  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ __cwHost: true, type: 'theme', themeId, css: buildThemeCss(themeId) }, '*');
  }, [themeId]);

  // Handle typed RPC messages from the sandboxed iframe.
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const msg = ev.data as Partial<PanelRequest> | null;
      if (!msg || msg.__cwPanel !== true || typeof msg.rpcId !== 'number') return;
      const reply = (payload: { ok: true; value: unknown } | { ok: false; error: string }) => {
        iframeRef.current?.contentWindow?.postMessage({ __cwHost: true, type: 'reply', rpcId: msg.rpcId, ...payload }, '*');
      };
      void (async () => {
        try {
          if (msg.method === 'invokeAction') {
            const action = typeof msg.args?.action === 'string' ? msg.args.action : '';
            const res = await api.invokeAddonAction(addonId, action, msg.args?.args);
            reply({ ok: true, value: res });
          } else if (msg.method === 'openTicker') {
            const code = typeof msg.args?.code === 'string' ? msg.args.code : '';
            const tf = msg.args?.tf as ChartTf | undefined;
            if (code && onOpenTicker) onOpenTicker(code, tf ?? 'D');
            reply({ ok: true, value: true });
          } else if (msg.method === 'getContext') {
            reply({ ok: true, value: { addonId, panelId, themeId, activeTicker } });
          } else {
            reply({ ok: false, error: `Unknown panel RPC method: ${String(msg.method)}` });
          }
        } catch (e) {
          reply({ ok: false, error: errorText(e) });
        }
      })();
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [addonId, panelId, themeId, activeTicker, onOpenTicker]);

  if (error) {
    return <div className="addon-panel-error" data-testid={`addon-panel-error-${addonId}-${panelId}`}>Panel error: {error}</div>;
  }
  if (!srcDoc) {
    return <div className="addon-panel-loading">Loading panel…</div>;
  }
  return (
    <iframe
      ref={iframeRef}
      title={loaded?.title ?? panelId}
      sandbox="allow-scripts"
      srcDoc={srcDoc}
      data-testid={`addon-panel-${addonId}-${panelId}`}
      style={{ width: '100%', height: '100%', border: 0, display: 'block', background: 'var(--bg)' }}
    />
  );
}
