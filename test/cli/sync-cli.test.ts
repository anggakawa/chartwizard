import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { USAGE } from '../../src/cli/args';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs the real script under tsx. Both failures below end before anything touches the network. */
function runCli(argv: string[], token: string) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/sync-cli.ts', ...argv], {
    cwd: process.cwd(),
    env: { ...process.env, EODHD_API_TOKEN: token },
    encoding: 'utf8',
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe('sync-cli', () => {
  it('prints the usage line and exits 2 on a bad argument', () => {
    const r = runCli(['--tickers', 'BBCA'], 'SECRET123');
    expect(r.code).toBe(2);
    expect(r.stderr.trim()).toBe(USAGE);
    expect(r.stdout).toBe('');
  }, 30_000);

  it('prints the PowerShell hint and exits 1 without a token, before it creates the database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'idxc-cli-'));
    dirs.push(dir);
    const db = join(dir, 'market.sqlite');
    const r = runCli(['--db', db, '--log-dir', join(dir, 'logs')], '');
    expect(r.code).toBe(1);
    expect(r.stderr.trim()).toBe('EODHD_API_TOKEN is not set. PowerShell: $env:EODHD_API_TOKEN = "<token>"');
    expect(existsSync(db)).toBe(false);
    expect(existsSync(join(dir, 'logs'))).toBe(false);
  }, 30_000);
});
