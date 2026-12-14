import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const electronBin = createRequire(import.meta.url)('electron') as string;

const PROBE = "const D=require('better-sqlite3');const db=new D(':memory:');"
  + "process.stdout.write(process.versions.electron+' '+db.prepare('select sqlite_version() v').get().v)";

it("better-sqlite3's prebuilt binary also loads under Electron's Node (ELECTRON_RUN_AS_NODE)", () => {
  const r = spawnSync(electronBin, ['-e', PROBE], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  expect(r.status, r.stderr).toBe(0);
  expect(r.stdout).toMatch(/^44\.9\.3 3\.\d+\.\d+$/);
}, 60_000);   // a cold electron.exe start under Defender can exceed Vitest's 5 s default
