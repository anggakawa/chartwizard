import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = fileURLToPath(new URL('../../scripts/audit-open-core-boundary.mjs', import.meta.url));

// The audit also verifies the open-core governance files, so every fixture tree needs them.
const GOVERNANCE_FILES = ['LICENSE', 'NOTICE', 'TRADEMARK.md', 'CONTRIBUTING.md', 'THIRD_PARTY_NOTICES.md', 'OPEN_CORE_BOUNDARY.md'];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, rel: string, text = ''): void {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function makeTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'audit-'));
  dirs.push(root);
  for (const file of GOVERNANCE_FILES) write(root, file);
  write(root, 'src/shared/a.ts', 'export const a = 1;\n');
  write(root, 'src/engine/b.ts', 'export const b = 2;\n');
  write(root, 'src/main/c.ts', "import { a } from '../shared/a';\nexport const c = a;\n");
  return root;
}

/** A platform checkout: addons-pro/ exists, so the private engine rules apply too. */
function platformTree(): string {
  const root = makeTree();
  write(
    root,
    'addons-pro/pro-research/engine/x.ts',
    "import { a } from '../../../src/shared/a';\nimport type { C } from '../../../src/main/c';\nexport const x: C = a;\n",
  );
  write(root, 'addons-pro/LICENSE');
  return root;
}

/** The exported public tree: src/ and test/, the governance files, and no private directory at all. */
function publicTree(): string {
  const root = makeTree();
  write(root, 'test/main/c.test.ts', "import { a } from '../../src/shared/a';\nexport const t = a;\n");
  write(root, 'test/fixtures/idx/sample.json', '{}\n');
  return root;
}

/** A platform checkout with the public tree checked out in core/: the private trees sit beside it. */
function submoduleTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'audit-'));
  dirs.push(root);
  for (const file of GOVERNANCE_FILES) write(root, `core/${file}`);
  write(root, 'core/src/shared/a.ts', 'export const a = 1;\n');
  write(root, 'core/src/main/c.ts', "import { a } from '../shared/a';\nexport const c = a;\n");
  write(root, 'addons-pro/LICENSE');
  write(
    root,
    'addons-pro/pro-research/engine/x.ts',
    "import { a } from '../../../core/src/shared/a';\nexport const x = a;\n",
  );
  return root;
}

/** Runs the real audit script with the fixture as its working directory. */
function audit(root: string, args: string[] = []): { status: number | null; output: string } {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: root, encoding: 'utf8' });
  return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

describe('open-core boundary audit', () => {
  it('passes a clean platform tree and names the mode', () => {
    const r = audit(platformTree());
    expect(r.status).toBe(0);
    expect(r.output).toContain(
      'Open-core boundary audit (platform mode) PASSED (3 src files checked, 1 private engine files checked, 7 license/governance files verified).',
    );
  });

  it('passes a public tree shaped like the export and names the mode', () => {
    const r = audit(publicTree());
    expect(r.status).toBe(0);
    expect(r.output).toContain(
      'Open-core boundary audit (public mode) PASSED (3 src files checked, 0 private engine files checked, 6 license/governance files verified).',
    );
  });

  it('reads the public tree from the submodule when --core names it', () => {
    const r = audit(submoduleTree(), ['--core', 'core']);
    expect(r.status).toBe(0);
    expect(r.output).toContain(
      'Open-core boundary audit (platform mode) PASSED (2 src files checked, 1 private engine files checked, 7 license/governance files verified).',
    );
  });

  it('fails when a core file imports a private tree beside the submodule', () => {
    const root = submoduleTree();
    write(root, 'core/src/d.ts', "import { x } from '../../addons-pro/pro-research/engine/x';\nexport const d = x;\n");
    const r = audit(root, ['--core', 'core']);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('core/src/d.ts');
    expect(r.output).toContain('addons-pro');
  });

  it('allows server/ in platform mode (check 4 is public-only)', () => {
    const root = platformTree();
    write(root, 'server/LICENSE');
    write(root, 'server/src/index.ts', 'export const x = 1;\n');
    expect(audit(root)).toMatchObject({ status: 0 });
  });

  it('fails in public mode when a private tree exists', () => {
    const root = publicTree();
    write(root, 'server/src/index.ts', 'export const x = 1;\n');
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('(public mode) FAILED');
    expect(r.output).toContain('server');
  });

  it('fails when a public test imports from test-private/', () => {
    const root = publicTree();
    write(root, 'test/main/private.test.ts', "import { x } from '../../test-private/fixtures/x';\nexport const t = x;\n");
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('test/main/private.test.ts');
    expect(r.output).toContain('test-private');
  });

  it('fails when a public test dynamically imports a private path', () => {
    const root = publicTree();
    const spec = '../../tools/check';
    write(root, 'test/main/dyn.test.ts', `export const load = () => import('${spec}');\n`);
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('test/main/dyn.test.ts');
  });

  it('allows a private path built at runtime', () => {
    const root = publicTree();
    write(root, 'test/main/pro.test.ts', "import { resolve } from 'node:path';\nexport const entry = resolve('addons-pro/pro-research');\n");
    expect(audit(root)).toMatchObject({ status: 0 });
  });

  it('fails when a public file imports a @private-marked file', () => {
    const root = publicTree();
    write(root, 'scripts/secret.mjs', '// @private\nexport const secret = 1;\n');
    write(root, 'src/a.ts', "import { secret } from '../scripts/secret.mjs';\nexport const a = secret;\n");
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('src/a.ts');
    expect(r.output).toContain('imports private-marked file');
  });

  it('fails when a @private-marked file sits inside src/', () => {
    const root = publicTree();
    write(root, 'src/x.ts', '// @private\nexport const x = 1;\n');
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('Private-marked file in the public tree: src/x.ts');
  });

  it('fails on a bare @private/ specifier', () => {
    const root = publicTree();
    write(root, 'src/e.ts', "import { engine } from '@private/engine';\nexport const e = engine;\n");
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('public file imports private path "@private/engine"');
  });

  it('does not treat a JSDoc @private on a member as a marker', () => {
    const root = publicTree();
    write(
      root,
      'src/m.ts',
      'export class M {\n  a = 1;\n  b = 2;\n  c = 3;\n  /** @private */\n  secret(): number {\n    return 1;\n  }\n}\n',
    );
    expect(audit(root)).toMatchObject({ status: 0 });
  });

  it('ignores a marker after line 10', () => {
    const root = publicTree();
    const lines = ['export const x = 1;'];
    for (let i = 0; i < 10; i += 1) lines.push(`export const y${i} = ${i};`);
    lines.push('// @private');
    write(root, 'src/late.ts', `${lines.join('\n')}\n`);
    expect(audit(root)).toMatchObject({ status: 0 });
  });

  it('counts the marker lines after a BOM and a shebang', () => {
    const root = publicTree();
    const lines = ['#!/usr/bin/env node'];
    for (let i = 0; i < 9; i += 1) lines.push(`// filler ${i}`);
    lines.push('// @private');
    write(root, 'src/tool.mjs', `\uFEFF${lines.join('\n')}\n`);
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('Private-marked file in the public tree: src/tool.mjs');
  });

  it('fails when test/fixtures carries an openapi.json', () => {
    const root = publicTree();
    write(root, 'test/fixtures/arthara/openapi.json', '{}\n');
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('test/fixtures/arthara/openapi.json');
  });

  it('fails when the moved src/backtest/ tree still exists', () => {
    const root = platformTree();
    write(root, 'src/backtest/x.ts', 'export const x = 1;\n');
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('src/backtest');
  });

  it('fails when an open-core file imports a private engine value', () => {
    const root = platformTree();
    write(root, 'src/main/d.ts', "import { y } from '../../addons-pro/pro-research/engine/x';\nexport const d = y;\n");
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('src/main/d.ts');
  });

  it('fails when an open-core file imports a private engine type', () => {
    const root = platformTree();
    write(root, 'src/main/d.ts', "import type { Y } from '../../addons-pro/pro-research/engine/x';\nexport type D = Y;\n");
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('src/main/d.ts');
  });

  it('fails when the engine imports a value from outside src/shared and src/engine', () => {
    const root = platformTree();
    write(root, 'addons-pro/pro-research/engine/bad.ts', "import { getFinalBars } from '../../../src/main/db/bars';\nexport const bars = getFinalBars;\n");
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('addons-pro/pro-research/engine/bad.ts');
  });

  it('fails when the engine re-exports a value from outside src/shared and src/engine', () => {
    const root = platformTree();
    write(root, 'addons-pro/pro-research/engine/reexport.ts', "export { getFinalBars } from '../../../src/main/db/bars';\n");
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('addons-pro/pro-research/engine/reexport.ts');
  });

  it('treats an export type re-export as a type, not a value', () => {
    const root = platformTree();
    write(root, 'addons-pro/pro-research/engine/type-reexport.ts', "export type { C } from '../../../src/main/c';\n");
    expect(audit(root)).toMatchObject({ status: 0 });
  });

  it('treats a mixed import with an inline type as a value import', () => {
    const root = platformTree();
    write(root, 'addons-pro/pro-research/engine/mixed.ts', "import { a, type T } from '../../../src/main/c';\nexport const mixed = a;\n");
    const r = audit(root);
    expect(r.status).not.toBe(0);
    expect(r.output).toContain('addons-pro/pro-research/engine/mixed.ts');
  });
});
