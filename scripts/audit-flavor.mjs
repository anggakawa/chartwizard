// CI & release build-flavor artifact auditor.
// Scans compiled `out/` bundles and fails if forbidden scraper domains/endpoints exist in `commercial` or `arthara` builds.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const FORBIDDEN_BY_FLAVOR = {
  community: [],
  commercial: [
    'query1.finance.yahoo.com',
    'fc.yahoo.com',
    'idx.co.id/primary/TradingSummary/GetStockSummary',
  ],
  arthara: [
    'query1.finance.yahoo.com',
    'fc.yahoo.com',
    'idx.co.id/primary/TradingSummary/GetStockSummary',
    'api.invezgo.com',
  ],
};

function walkFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else if (/\.(js|cjs|mjs)$/.test(entry)) out.push(full);
  }
  return out;
}

const flavor = (process.env.BUILD_FLAVOR || 'community').toLowerCase();
if (!Object.hasOwn(FORBIDDEN_BY_FLAVOR, flavor)) {
  console.error(`Unknown BUILD_FLAVOR "${flavor}". Expected: community | commercial | arthara`);
  process.exit(2);
}

const outDir = resolve(process.argv[2] || 'out/main');
const forbidden = FORBIDDEN_BY_FLAVOR[flavor];
const files = walkFiles(outDir);
const violations = [];

for (const file of files) {
  const text = readFileSync(file, 'utf8');
  for (const needle of forbidden) {
    if (text.includes(needle)) {
      violations.push({ file, needle });
    }
  }
}

if (violations.length > 0) {
  console.error(`Flavor audit FAILED for BUILD_FLAVOR=${flavor}:`);
  for (const v of violations) {
    console.error(`  - Forbidden string "${v.needle}" found in ${v.file}`);
  }
  process.exit(1);
}

console.log(`Flavor audit PASSED for BUILD_FLAVOR=${flavor} (${files.length} bundle files checked, 0 forbidden strings).`);
