// Standalone open-core export check: exports the public tree to a folder outside this repository, installs it from scratch
// (the documented `npm run setup`, so nothing points at this checkout's node_modules), then runs the public checks and a
// build + flavor audit per build flavor. Steps 1-3 of the export plan; the Free Electron smoke test is a manual step that
// needs a display. `--keep` leaves the folder in place for inspection.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const FLAVORS = ['community', 'commercial', 'arthara'];
const TAIL_LINES = 40;

function stamp() {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
    + `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

/** One command line for the Windows shell, which concatenates instead of escaping: quote the parts that need it. */
function commandLine(command, args) {
  return [command, ...args].map((part) => (/[\s"]/.test(part) ? `"${part}"` : part)).join(' ');
}

function run(command, args, { cwd = REPO_ROOT, env = {} } = {}) {
  const options = { cwd, env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
  // npm and npx are `.cmd` shims on Windows, which Node cannot spawn without a shell; git and node spawn directly.
  const result = process.platform === 'win32' && (command === 'npm' || command === 'npx')
    ? spawnSync(commandLine(command, args), { ...options, shell: true })
    : spawnSync(command, args, options);
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}` || (result.error?.message ?? '');
  return { status: result.status ?? 1, output };
}

function steps(outDir) {
  return [
    { name: 'export', run: () => run('node', ['scripts/export/export-public.mjs', '--out', outDir]) },
    {
      // `ls-files`-based tools need a repository; nothing is committed.
      name: 'git init',
      run: () => {
        const init = run('git', ['init', '-q'], { cwd: outDir });
        return init.status === 0 ? run('git', ['add', '-A'], { cwd: outDir }) : init;
      },
    },
    { name: 'setup', run: () => run('npm', ['run', 'setup'], { cwd: outDir }) },
    { name: 'typecheck', run: () => run('npm', ['run', 'typecheck'], { cwd: outDir }) },
    { name: 'test', run: () => run('npm', ['test'], { cwd: outDir }) },
    { name: 'audit:boundary', run: () => run('npm', ['run', 'audit:boundary'], { cwd: outDir }) },
    ...FLAVORS.flatMap((flavor) => [
      { name: `build ${flavor}`, run: () => run('npm', ['run', 'build'], { cwd: outDir, env: { BUILD_FLAVOR: flavor } }) },
      {
        name: `audit:flavor ${flavor}`,
        run: () => run('npm', ['run', 'audit:flavor'], { cwd: outDir, env: { BUILD_FLAVOR: flavor } }),
      },
    ]),
  ];
}

function tail(text) {
  const trimmed = text.replace(/\r\n?/g, '\n').trimEnd();
  return trimmed ? trimmed.split('\n').slice(-TAIL_LINES) : [];
}

function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--keep');
  if (unknown.length > 0) throw new Error(`Unknown argument: ${unknown[0]}`);
  const keep = args.includes('--keep');

  const outDir = join(tmpdir(), `cw-export-${stamp()}`);
  console.log(`export folder: ${outDir}`);

  const failed = [];
  let ok = 0;
  for (const step of steps(outDir)) {
    if (failed.length > 0) {
      console.log(`skip ${step.name}`);
      continue;
    }
    const { status, output } = step.run();
    if (status === 0) {
      ok += 1;
      console.log(`ok ${step.name}`);
      continue;
    }
    failed.push(step.name);
    console.log(`FAIL ${step.name}`);
    for (const line of tail(output)) console.log(`  | ${line}`);
  }

  console.log(`summary: ${ok} ok, ${failed.length} failed${failed.length > 0 ? ` (${failed.join(', ')})` : ''}`);
  if (keep) {
    console.log(`kept: ${outDir}`);
  } else {
    rmSync(outDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    console.log('removed the export folder');
  }
  if (failed.length > 0) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
