import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const srcDir = fileURLToPath(new URL('../../src/', import.meta.url));
const files = [
  ...readdirSync(join(srcDir, 'engine'), { recursive: true, encoding: 'utf8' })
    .filter(f => f.endsWith('.ts'))
    .map(f => join(srcDir, 'engine', f)),
  join(srcDir, 'shared', 'types.ts'),
];
const specifiers = (src: string) => [...src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(m => m[1]);

it('engine and shared types import only relative modules', () => {
  for (const f of files) for (const s of specifiers(readFileSync(f, 'utf8'))) expect(s, `${f} imports ${s}`).toMatch(/^\.\.?\//);
});
it('engine never reads the clock or randomness', () => {
  for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/Date\.now\(|Math\.random\(/);
});
