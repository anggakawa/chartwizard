import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../scripts/fixtures/synth-orderflow.mjs', import.meta.url));
const ROOT = fileURLToPath(new URL('../fixtures/', import.meta.url));

/** A fixture path relative to `test/fixtures/` and the value the generator writes there. */
type Fixtures = Record<string, unknown>;
const { buildOrderflowFixtures } = (await import(pathToFileURL(SCRIPT).href)) as {
  buildOrderflowFixtures: () => Fixtures;
};

/** The text as Git holds it: the worktree may have checked a file out with CRLF. */
const lf = (text: string): string => text.replace(/\r\n/g, '\n');

describe('the synthetic order-flow fixtures', () => {
  it('builds the same fixtures on every run', () => {
    expect(buildOrderflowFixtures()).toEqual(buildOrderflowFixtures());
  });

  it('equals the committed files, key order and newline included', () => {
    const built = buildOrderflowFixtures();
    expect(Object.keys(built).length).toBeGreaterThan(0);
    for (const [rel, value] of Object.entries(built)) {
      const committed = lf(readFileSync(join(ROOT, rel), 'utf8'));
      expect(committed, rel).toBe(`${JSON.stringify(value, null, 2)}\n`);
    }
  });

  it('leaves nothing else in the two twin folders, so no recording hides beside its twin', () => {
    const built = Object.keys(buildOrderflowFixtures());
    for (const dir of ['invezgo', 'arthara']) {
      const committed = readdirSync(join(ROOT, dir)).filter((name) => name.endsWith('.json')).sort();
      const generated = built.filter((rel) => rel.startsWith(`${dir}/`)).map((rel) => rel.slice(dir.length + 1)).sort();
      expect(generated.length, dir).toBeGreaterThan(0);
      expect(committed, dir).toEqual(generated);
    }
  });
});
