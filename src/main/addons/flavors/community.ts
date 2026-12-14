// Build flavor: `community` (Open Core OSS distribution).
// Bundles official BYOK adapters, local live bridge, Arthara live thin client, AND community client-side add-ons (Yahoo, idx.co.id).
import type { BuildFlavor } from '../../../shared/addon-sdk';
import { artharaByokAddon } from '../../../addons/builtin/arthara-byok';
import { eodhdAddon } from '../../../addons/builtin/eodhd';
import { invezgoByokAddon } from '../../../addons/builtin/invezgo-byok';
import { liveBridgeAddon } from '../../../addons/builtin/live-bridge';
import { idxFlowAddon } from '../../../addons/community/idx-flow';
import { yahooAddon } from '../../../addons/community/yahoo';
import { createArtharaLiveAddon, type ArtharaLiveAddonOptions } from '../../../addons/official/arthara-live';
import type { ChartwizardAddon } from '../context';

export const ACTIVE_BUILD_FLAVOR: BuildFlavor = 'community';

export function createFlavorAddons(artharaOpts?: ArtharaLiveAddonOptions): ChartwizardAddon[] {
  return [
    eodhdAddon,
    yahooAddon,
    idxFlowAddon,
    artharaByokAddon,
    invezgoByokAddon,
    createArtharaLiveAddon(artharaOpts),
    liveBridgeAddon,
  ];
}
