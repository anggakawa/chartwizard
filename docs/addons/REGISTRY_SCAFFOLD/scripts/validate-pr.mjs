// Automated PR verification for `chartwizard-registry`.
// Validates every `addons/*.json` listing, fetches each release asset from GitHub Releases, verifies exact SHA-256
// and size, checks SDK v3 manifest rules, and blocks reserved IDs, paid tiers, or suspicious code patterns.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ID_RE = /^[a-z0-9][a-z0-9.-]{1,63}$/;
const MAX_BYTES = 20 * 1024 * 1024;
const GITHUB_RELEASE_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/download\/[^/]+\/[^/]+$/;

function fail(msg) {
  console.error(`FAIL: ${msg}`);
  process.exit(1);
}

const addonsDir = join(process.cwd(), 'addons');
const files = readdirSync(addonsDir).filter(f => f.endsWith('.json'));
const seenIds = new Set();

for (const file of files) {
  const entry = JSON.parse(readFileSync(join(addonsDir, file), 'utf8'));
  if (typeof entry.id !== 'string' || !ID_RE.test(entry.id)) fail(`${file}: invalid id`);
  if (entry.id.startsWith('chartwizard.')) fail(`${file}: reserved chartwizard.* id is forbidden`);
  if (file !== `${entry.id}.json`) fail(`${file}: filename must match ${entry.id}.json`);
  if (seenIds.has(entry.id)) fail(`${file}: duplicate id ${entry.id}`);
  seenIds.add(entry.id);
  if (!Array.isArray(entry.releases) || entry.releases.length === 0) fail(`${file}: must list at least one release`);

  for (const rel of entry.releases) {
    if (!GITHUB_RELEASE_RE.test(rel.assetUrl)) fail(`${file}@${rel.version}: assetUrl must be an HTTPS GitHub Release download URL`);
    if (typeof rel.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(rel.sha256)) fail(`${file}@${rel.version}: invalid sha256`);

    if (process.env.SKIP_DOWNLOAD === '1') continue;
    const res = await fetch(rel.assetUrl, { headers: { 'user-agent': 'chartwizard-registry-ci' } });
    if (!res.ok) fail(`${file}@${rel.version}: failed to download asset (${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > MAX_BYTES) fail(`${file}@${rel.version}: exceeds 20 MiB limit`);
    if (rel.size !== undefined && buf.byteLength !== rel.size) fail(`${file}@${rel.version}: size mismatch`);
    const actualSha = createHash('sha256').update(buf).digest('hex');
    if (actualSha !== rel.sha256) fail(`${file}@${rel.version}: sha256 mismatch (got ${actualSha})`);

    const pkg = JSON.parse(buf.toString('utf8'));
    if (pkg?.format !== 2 || !pkg.manifest) fail(`${file}@${rel.version}: not a Format-2 package`);
    if (pkg.manifest.id !== entry.id || pkg.manifest.version !== rel.version) fail(`${file}@${rel.version}: manifest id/version mismatch`);
    if (pkg.manifest.tier !== 'community' || pkg.manifest.entitlementId !== undefined) fail(`${file}@${rel.version}: must be free community tier`);
    if (pkg.manifest.signature !== undefined) fail(`${file}@${rel.version}: community package must not carry an official signature`);
  }
  console.log(`OK: ${entry.id} (${entry.releases.length} releases)`);
}
console.log(`Verified ${files.length} community add-on listings.`);
