// Build flavor: `arthara` (Co-branded "Chartwizard × Arthara" distribution).
// Hard-strips all unofficial scrapers (yahoo, idx.co.id) and third-party competitor sources at compile time.
import type { BuildFlavor } from '../../../shared/addon-sdk';
import { artharaByokAddon } from '../../../addons/builtin/arthara-byok';
import { createArtharaLiveAddon, type ArtharaLiveAddonOptions } from '../../../addons/official/arthara-live';
import type { ChartwizardAddon } from '../context';

export const ACTIVE_BUILD_FLAVOR: BuildFlavor = 'arthara';

export function createFlavorAddons(artharaOpts?: ArtharaLiveAddonOptions): ChartwizardAddon[] {
  return [
    createArtharaLiveAddon(artharaOpts),
    artharaByokAddon,
  ];
}
