// Build flavor: `commercial` (Official Chartwizard signed desktop distribution).
// Bundles the same add-ons as community, including the client-side Yahoo and idx.co.id readers: each user's own app fetches
// from those sites directly, for that user, and no Chartwizard server proxies or redistributes their data. Unsigned
// community add-ons stay blocked.
import type { BuildFlavor } from '../../../shared/addon-sdk';
import { artharaByokAddon } from '../../../addons/builtin/arthara-byok';
import { eodhdAddon } from '../../../addons/builtin/eodhd';
import { invezgoByokAddon } from '../../../addons/builtin/invezgo-byok';
import { liveBridgeAddon } from '../../../addons/builtin/live-bridge';
import { idxFlowAddon } from '../../../addons/community/idx-flow';
import { yahooAddon } from '../../../addons/community/yahoo';
import { createArtharaLiveAddon, type ArtharaLiveAddonOptions } from '../../../addons/official/arthara-live';
import type { ChartwizardAddon } from '../context';

export const ACTIVE_BUILD_FLAVOR: BuildFlavor = 'commercial';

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
