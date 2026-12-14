import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../scripts/check-doc-paths.mjs', import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, rel: string, text = ''): void {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A root holding the paths the docs name, and no `core/` submodule. */
function makeTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'doc-paths-'));
  dirs.push(root);
  write(root, 'src/a.ts', 'export const a = 1;\n');
  write(root, 'docs/a.md', '# A\n');
  write(root, 'package.json', '{}\n');
  return root;
}

/** Writes a doc under the root and returns its absolute path, as the script takes it on the command line. */
function docFile(root: string, rel: string, text: string): string {
  write(root, rel, text);
  return join(root, rel);
}

function check(root: string, docs: string[]): { status: number | null; output: string } {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', root, ...docs], { encoding: 'utf8' });
  return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

describe('check-doc-paths', () => {
  it('accepts a backticked path that exists', () => {
    const root = makeTree();
    const doc = docFile(root, 'doc.md', '# Doc\n\nSee `src/a.ts`.\n');
    const r = check(root, [doc]);
    expect(r.status).toBe(0);
    expect(r.output).toContain('checked 1 paths in 1 docs');
  });

  it('reports a missing backticked path with its line', () => {
    const root = makeTree();
    const doc = docFile(root, 'doc.md', '# Doc\n\nSee `src/b.ts`.\n');
    const r = check(root, [doc]);
    expect(r.status).toBe(1);
    expect(r.output).toContain('missing doc.md:3 src/b.ts');
    expect(r.output).toContain('checked 1 paths in 1 docs');
  });

  it('reads a line suffix and a fragment as the same path', () => {
    const root = makeTree();
    const doc = docFile(root, 'doc.md', '# Doc\n\nSee `src/a.ts:12` and `src/a.ts#L4`.\n');
    const r = check(root, [doc]);
    expect(r.status).toBe(0);
    expect(r.output).toContain('checked 2 paths in 1 docs');
  });

  it('skips tokens that are not literal paths', () => {
    const root = makeTree();
    const doc = docFile(
      root,
      'doc.md',
      '# Doc\n\n`src/<name>.ts` `src/*.ts` `src/$HOME/x` `src/{a,b}.ts` `src/a b.ts` `npm run dev`\n',
    );
    const r = check(root, [doc]);
    expect(r.status).toBe(0);
    expect(r.output).toContain('checked 0 paths in 1 docs');
  });

  it('resolves a relative link from the doc folder', () => {
    const root = makeTree();
    const doc = docFile(root, 'docs/guide.md', '# Guide\n\nSee [a](../src/a.ts).\n');
    const r = check(root, [doc]);
    expect(r.status).toBe(0);
    expect(r.output).toContain('checked 1 paths in 1 docs');
  });

  it('reports a missing relative link against the doc folder', () => {
    const root = makeTree();
    const doc = docFile(root, 'docs/guide.md', '# Guide\n\nSee [a](../src/nope.ts).\n');
    const r = check(root, [doc]);
    expect(r.status).toBe(1);
    expect(r.output).toContain('missing docs/guide.md:3 ../src/nope.ts');
  });

  it('skips http and https links', () => {
    const root = makeTree();
    const doc = docFile(
      root,
      'doc.md',
      '# Doc\n\n[a](https://example.com/src/a.ts) [b](http://example.com/docs/x.md)\n',
    );
    const r = check(root, [doc]);
    expect(r.status).toBe(0);
    expect(r.output).toContain('checked 0 paths in 1 docs');
  });

  it('skips fenced code blocks', () => {
    const root = makeTree();
    const doc = docFile(
      root,
      'doc.md',
      ['# Doc', '', '```powershell', 'node scripts/missing.mjs', '```', '', 'See `src/a.ts`.', ''].join('\n'),
    );
    const r = check(root, [doc]);
    expect(r.status).toBe(0);
    expect(r.output).toContain('checked 1 paths in 1 docs');
    expect(r.output).not.toContain('scripts/missing.mjs');
  });

  it('checks a core/ path without the prefix when core/ is absent', () => {
    const root = makeTree();
    const doc = docFile(root, 'doc.md', '# Doc\n\nSee `core/src/a.ts`.\n');
    const r = check(root, [doc]);
    expect(r.status).toBe(0);
    expect(r.output).toContain('checked 1 paths in 1 docs');
  });

  it('checks a root file name', () => {
    const root = makeTree();
    const doc = docFile(root, 'doc.md', '# Doc\n\nSee `package.json`.\n');
    const r = check(root, [doc]);
    expect(r.status).toBe(0);
    expect(r.output).toContain('checked 1 paths in 1 docs');
  });
  it('skips a bare file name the root does not hold', () => {
    const root = makeTree();
    const doc = docFile(root, 'doc.md', '# Doc\n\nThe app writes `current.json`.\n');
    const r = check(root, [doc]);
    expect(r.status).toBe(0);
    expect(r.output).toContain('checked 0 paths in 1 docs');
  });

  it('skips a path the root .gitignore lists', () => {
    const root = makeTree();
    write(root, '.gitignore', 'node_modules/\nserver/addon-store/\n');
    const doc = docFile(root, 'doc.md', '# Doc\n\nThe store defaults to `server/addon-store`; see `server/missing.ts`.\n');
    const r = check(root, [doc]);
    expect(r.status).toBe(1);
    expect(r.output).not.toContain('server/addon-store');
    expect(r.output).toContain('missing doc.md:3 server/missing.ts');
  });
});
