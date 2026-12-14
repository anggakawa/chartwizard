// Build flavor: `commercial` (Official Chartwizard signed desktop distribution).
// Strictly excludes unofficial scrapers (yahoo, idx.co.id) at compile time; users keep official BYOK APIs + Arthara Live Data.
import type { BuildFlavor } from '../../../shared/addon-sdk';
import { artharaByokAddon } from '../../../addons/builtin/arthara-byok';
import { eodhdAddon } from '../../../addons/builtin/eodhd';
import { invezgoByokAddon } from '../../../addons/builtin/invezgo-byok';
import { liveBridgeAddon } from '../../../addons/builtin/live-bridge';
import { createArtharaLiveAddon, type ArtharaLiveAddonOptions } from '../../../addons/official/arthara-live';
import type { ChartwizardAddon } from '../context';

export const ACTIVE_BUILD_FLAVOR: BuildFlavor = 'commercial';

export function createFlavorAddons(artharaOpts?: ArtharaLiveAddonOptions): ChartwizardAddon[] {
  return [
    eodhdAddon,
    artharaByokAddon,
    invezgoByokAddon,
    createArtharaLiveAddon(artharaOpts),
    liveBridgeAddon,
  ];
}
