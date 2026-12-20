// Runs one sync from the command line: `npm run sync:cli -- [--provider ID] [--cc-provider ID] [--db FILE] [--log-dir DIR] [--codes A,B]`.
// `--cc-provider` picks the provider crypto (CC) codes download from (the app's `provider.CC` setting); the crypto pair needs no token.
// The token comes only from the provider's environment variable (`EODHD_API_TOKEN` for EODHD) and is never printed. With
// `ARTHARA_API_KEY` set and no --codes, an Arthara run follows the sync, on `arthara.sqlite` beside the --db file; when the database's
// extra-data source is Invezgo, an Invezgo run follows instead, with `INVEZGO_API_KEY`.
import { dirname, join, resolve } from 'node:path';
import { createArtharaClient } from '../main/arthara/client';
import { runArthara } from '../main/arthara/run';
import { openArtharaDb } from '../main/db/arthara';
import { openDb } from '../main/db/open';
import type { SyncStatus } from '../main/db/sync-runs';
import { createIdxSummary, flowUserAgent } from '../main/flow/idx-summary';
import { createLogger } from '../main/log';
import { CRYPTO_MAX_PER_MIN } from '../main/providers/crypto';
import { createProvider } from '../main/providers/registry';
import type { FetchFn } from '../main/providers/types';
import { runSync } from '../main/sync/run';
import { ARTHARA_KEY_ENV } from '../shared/arthara';
import { INVEZGO_KEY_ENV } from '../shared/invezgo';
import { createInvezgoClient } from '../main/invezgo/client';
import { runInvezgo } from '../main/invezgo/run';
import { readExtraSource } from '../main/invezgo/settings';
import { DEFAULT_PROVIDER, providerInfo } from '../shared/providers';
import { parseCliArgs, USAGE } from './args';
import type { CliArgs } from './args';

const REQUEST_TIMEOUT_MS = 30_000;

async function main(): Promise<void> {
  let args: CliArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  const providerId = args.provider ?? DEFAULT_PROVIDER;
  const { tokenEnv } = providerInfo(providerId);
  // A provider that needs no token gets ''.
  const token = tokenEnv === null ? '' : (process.env[tokenEnv] ?? '');
  if (tokenEnv !== null && token === '') {
    console.error(`${tokenEnv} is not set. PowerShell: $env:${tokenEnv} = "<token>"`);
    process.exitCode = 1;
    return;
  }

  // Broker summary is collected only for a whole-market sync, never for one limited by --codes.
  const db = openDb(resolve(args.db));
  // Only the active source's run follows the sync, and only its key is read.
  const source = readExtraSource(db);
  const keyOf = (env: string, of: typeof source): string => (args.codes === undefined && source === of ? (process.env[env]?.trim() ?? '') : '');
  const artharaKey = keyOf(ARTHARA_KEY_ENV, 'arthara');
  const invezgoKey = keyOf(INVEZGO_KEY_ENV, 'invezgo');
  let status: SyncStatus;
  try {
    const log = createLogger({ dir: args.logDir, secrets: [token, artharaKey, invezgoKey].filter(s => s !== ''), echo: true });
    // A stalled socket becomes an abort, which the provider retries as a network error.
    const fetchWithTimeout: FetchFn = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    // The crypto market's own provider when asked for: the pair needs no key, so there is nothing to check.
    const ccProvider = args.ccProvider === undefined ? undefined : createProvider(args.ccProvider, { token: '', fetch: fetchWithTimeout, rateLimitPerMinute: CRYPTO_MAX_PER_MIN });
    const result = await runSync(
      {
        db,
        provider: createProvider(providerId, { token, fetch: fetchWithTimeout }),
        ...(ccProvider === undefined ? {} : { ccProvider }),
        now: () => new Date(),
        log,
        flow: createIdxSummary({ fetch, userAgent: flowUserAgent('cli') }),
        onProgress: ({ phase, done, total, apiCalls }) => {
          if (done % 50 === 0 || done === total) console.log(`${phase} ${done}/${total} (${apiCalls} calls)`);
        },
      },
      { codes: args.codes },
    );
    const { kind, apiCalls, latestDate, updatedCodes } = result;
    status = result.status;
    console.log(`status=${status} kind=${kind} apiCalls=${apiCalls} latest=${latestDate} updated=${updatedCodes.length}`);

    const stats = db.prepare(
      'SELECT COUNT(*) n, COALESCE(SUM(suspect), 0) s, MIN(date) first, MAX(date) last FROM bars_daily WHERE code = ?',
    );
    for (const code of args.codes ?? []) {
      const { n, s, first, last } = stats.get(code) as { n: number; s: number; first: number | null; last: number | null };
      console.log(`${code}: ${n} bars (${s} suspect), ${first}..${last}`);
    }

    // The key in the environment is the agreement: no notice is checked here. Nothing here changes the sync's status or the
    // exit code: a failure (arthara.sqlite cannot open, say) is printed and the exit follows the sync alone.
    if (artharaKey !== '') {
      try {
        const ax = openArtharaDb(join(dirname(resolve(args.db)), 'arthara.sqlite'));
        try {
          const client = createArtharaClient({ key: artharaKey, userAgent: 'Chartwizard/cli', fetch: fetchWithTimeout });
          const attempt = await runArthara({ client, ax, db, now: () => new Date(), log, wanted: () => true });
          console.log(`arthara: ${attempt.message}`);
        } finally {
          ax.close();
        }
      } catch (e) {
        console.log(`arthara: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (invezgoKey !== '') {
      try {
        const ax = openArtharaDb(join(dirname(resolve(args.db)), 'arthara.sqlite'));
        try {
          const client = createInvezgoClient({ key: invezgoKey, userAgent: 'Chartwizard/cli', fetch: fetchWithTimeout });
          const attempt = await runInvezgo({ client, ax, db, now: () => new Date(), log, wanted: () => true });
          console.log(`invezgo: ${attempt.message}`);
        } finally {
          ax.close();
        }
      } catch (e) {
        console.log(`invezgo: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } finally {
    db.close();
  }
  // The last step: nothing runs after the exit decision.
  process.exitCode = status === 'ok' || status === 'partial' ? 0 : 1;
}

main().catch((e: unknown) => {
  console.error(`sync-cli failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
