// The address of an add-on's panel page: `cw-panel://panel/<addonId>/<panelId>#<theme CSS>`. A panel has a scheme of its own
// because a `srcdoc`, `blob:` or `data:` frame inherits the app page's policy, whose `script-src 'self'` blocks its scripts.
export const ADDON_PANEL_SCHEME = 'cw-panel';
const HOST = 'panel';

/** `themeCss` goes in the fragment, which only the page itself reads: it paints in the theme from its first frame. */
export const addonPanelUrl = (addonId: string, panelId: string, themeCss: string): string =>
  `${ADDON_PANEL_SCHEME}://${HOST}/${encodeURIComponent(addonId)}/${encodeURIComponent(panelId)}#${encodeURIComponent(themeCss)}`;

/** The add-on and panel `url` names, or null when it is not a panel's address. */
export function parseAddonPanelUrl(url: string): { addonId: string; panelId: string } | null {
  try {
    const u = new URL(url);
    const parts = u.pathname.split('/').slice(1).map(decodeURIComponent);
    if (u.protocol !== `${ADDON_PANEL_SCHEME}:` || u.host !== HOST || parts.length !== 2 || parts.includes('')) return null;
    return { addonId: parts[0], panelId: parts[1] };
  } catch {
    return null;
  }
}
