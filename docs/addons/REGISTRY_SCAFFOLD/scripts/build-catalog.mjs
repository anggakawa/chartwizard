// Compiles `addons/*.json` + `revoked.json` into `dist/catalog.v3.json` for GitHub Pages.
// Works out of the box with zero signing keys (open self-serve community store). If COMMUNITY_REGISTRY_PRIVATE_KEY
// and COMMUNITY_REGISTRY_KID are optionally set, also attaches an Ed25519 signature.
import { createPrivateKey, sign } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TTL_SEC = 14 * 24 * 3600;

function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v !== null && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

const addonsDir = join(process.cwd(), 'addons');
const addons = existsSync(addonsDir)
  ? readdirSync(addonsDir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(readFileSync(join(addonsDir, f), 'utf8')))
  : [];
const revoked = existsSync(join(process.cwd(), 'revoked.json'))
  ? JSON.parse(readFileSync(join(process.cwd(), 'revoked.json'), 'utf8'))
  : [];

const now = Math.floor(Date.now() / 1000);
const privateKeyPem = process.env.COMMUNITY_REGISTRY_PRIVATE_KEY;
const kid = process.env.COMMUNITY_REGISTRY_KID;

let catalog;
if (privateKeyPem && kid) {
  const unsigned = { schema: 3, issuedAt: now, expiresAt: now + TTL_SEC, addons, revoked, kid };
  const sig = sign(null, Buffer.from(JSON.stringify(sortKeys(unsigned))), createPrivateKey(privateKeyPem)).toString('base64url');
  catalog = { ...unsigned, sig };
} else {
  catalog = { schema: 3, issuedAt: now, addons, revoked };
}

mkdirSync(join(process.cwd(), 'dist'), { recursive: true });
writeFileSync(join(process.cwd(), 'dist', 'catalog.v3.json'), `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
console.log(`Built dist/catalog.v3.json (${addons.length} add-ons, ${revoked.length} revoked, signed=${Boolean(privateKeyPem && kid)}).`);
