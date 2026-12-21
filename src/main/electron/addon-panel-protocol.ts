// Serves add-on panels to their sandboxed frames over `cw-panel:` (see `shared/addon-panel.ts` for why they need a scheme).
import { protocol } from 'electron';
import { ADDON_PANEL_SCHEME } from '../../shared/addon-panel';
import { panelResponse, type ActivePanel } from '../addons/panel-page';

/** Electron takes the scheme's privileges only before the app is ready. */
export function registerAddonPanelScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: ADDON_PANEL_SCHEME, privileges: { standard: true, secure: true } }]);
}

export function serveAddonPanels(panels: () => readonly ActivePanel[]): void {
  protocol.handle(ADDON_PANEL_SCHEME, req => panelResponse(req.url, panels()));
}
