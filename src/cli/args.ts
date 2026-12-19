import { isProviderId, type ProviderId } from '../shared/providers';

export const USAGE = 'Usage: npm run sync:cli -- [--provider ID] [--cc-provider ID] [--db FILE] [--log-dir DIR] [--codes A,B]';

/**
 * `provider` is absent when not given: the CLI then uses `DEFAULT_PROVIDER`. `ccProvider`: the provider crypto (CC) codes
 * download from, absent for the sync's own provider (what the setting `provider.CC` picks in the app).
 */
export type CliArgs = { db: string; logDir: string; codes?: string[]; provider?: ProviderId; ccProvider?: ProviderId };

/** Parses the sync CLI's arguments. Every flag takes one space-separated value; anything else throws `Error(USAGE)`. */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { db: 'data/market.sqlite', logDir: 'data/logs' };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    // A value that looks like a flag means this flag was given none.
    if (value === undefined || value.startsWith('--')) throw new Error(USAGE);
    if (flag === '--db') args.db = value;
    else if (flag === '--log-dir') args.logDir = value;
    else if (flag === '--provider' || flag === '--cc-provider') {
      const id = value.trim().toLowerCase();
      if (!isProviderId(id)) throw new Error(USAGE);
      if (flag === '--provider') args.provider = id;
      else args.ccProvider = id;
    } else if (flag === '--codes') {
      const codes = value
        .split(',')
        .map((code) => code.trim().toUpperCase())
        .filter((code) => code !== '');
      // An empty list would not mean "all codes"; it would silently sync only the index.
      if (codes.length === 0) throw new Error(USAGE);
      args.codes = codes;
    } else throw new Error(USAGE);
  }
  return args;
}
