import { appendFileSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export type Log = {
  info(msg: string, err?: unknown): void;
  warn(msg: string, err?: unknown): void;
  error(msg: string, err?: unknown): void;
};

export type LoggerOptions = {
  dir: string;
  secrets?: readonly string[];
  /** Size at which the current file is rotated. Default 1_048_576. */
  maxBytes?: number;
  /** Total files kept, the current one included. Default 5. */
  maxFiles?: number;
  now?: () => Date;
  /** Also print each scrubbed line with console.log. */
  echo?: boolean;
};

export type Logger = Log & {
  readonly file: string;
  setSecrets(secrets: readonly string[]): void;
};

const MIN_SECRET_LENGTH = 4;
const API_TOKEN = /api_token=[^&\s"']+/g;

/** Masks `api_token=` query values and every secret of at least 4 characters (shorter ones would mask ordinary text). */
export function scrubSecrets(text: string, secrets: readonly string[]): string {
  let out = text.replace(API_TOKEN, 'api_token=***');
  // Longest first, so a secret that contains another is masked whole.
  const masked = secrets.filter((s) => s.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length);
  for (const secret of masked) out = out.split(secret).join('***');
  return out;
}

function ignoreMissing(op: () => void): void {
  try {
    op();
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'ENOENT') throw e;
  }
}

function sizeOf(file: string): number {
  try {
    return statSync(file).size;
  } catch (e) {
    if ((e as { code?: unknown }).code === 'ENOENT') return 0;
    throw e;
  }
}

/** Creates a logger that appends scrubbed, timestamped lines to `<dir>/idx-chart.log` and rotates it by size. */
export function createLogger(o: LoggerOptions): Logger {
  const maxBytes = o.maxBytes ?? 1_048_576;
  const maxFiles = Math.max(1, o.maxFiles ?? 5);
  const now = o.now ?? (() => new Date());
  let secrets = o.secrets ?? [];
  mkdirSync(o.dir, { recursive: true });
  // Slot 0 is the live file; slot n is idx-chart.n.log, older the higher n is.
  const slot = (n: number) => join(o.dir, n === 0 ? 'idx-chart.log' : `idx-chart.${n}.log`);
  const file = slot(0);

  function rotate(): void {
    ignoreMissing(() => unlinkSync(slot(maxFiles - 1)));
    for (let n = maxFiles - 2; n >= 0; n--) ignoreMissing(() => renameSync(slot(n), slot(n + 1)));
  }

  function write(level: string, msg: string, err: unknown): void {
    let line = `${now().toISOString()} ${level} ${msg}`;
    if (err !== undefined) line += `: ${err instanceof Error ? err.message : String(err)}`;
    line = scrubSecrets(line, secrets);
    const data = `${line}\n`;
    const size = sizeOf(file);
    // An empty file is never rotated, so a single oversize line cannot churn the history.
    if (size > 0 && size + Buffer.byteLength(data) > maxBytes) rotate();
    appendFileSync(file, data);
    if (o.echo) console.log(line);
  }

  return {
    file,
    info: (msg, err) => write('INFO', msg, err),
    warn: (msg, err) => write('WARN', msg, err),
    error: (msg, err) => write('ERROR', msg, err),
    setSecrets(next) {
      secrets = next;
    },
  };
}
