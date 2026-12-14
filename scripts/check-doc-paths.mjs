// Doc path checker (`node scripts/check-doc-paths.mjs [--root <dir>] <file.md>...`).
// A doc that names a path nothing creates is a broken doc. This reads Markdown with a plain scan — backticked spans on one
// line and `](target)` links — skipping fenced code blocks, because a command inside a fence is not a path.
// A backticked token is a path when it starts with a known tree prefix. A bare file name (`package.json`, `current.json`) is
// counted when the root holds it and skipped otherwise: docs also name runtime files and files by their base name. A path the
// root `.gitignore` lists line for line (`server/addon-store/`) is a runtime folder nothing commits, and is skipped too.
// A relative link is resolved from the doc's own folder; http(s) links are external and skipped. A `core/` prefixed path is
// checked with the prefix stripped when the root has no `core/`: the docs name the platform layout, and on the branch that
// writes them the core is the root.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

const args = process.argv.slice(2);
let rootArg = '.';
const docArgs = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--root' && args[i + 1]) {
    rootArg = args[i + 1];
    i += 1;
  } else if (args[i].startsWith('--')) {
    console.error(`Unknown argument: ${args[i]}\nUsage: node scripts/check-doc-paths.mjs [--root <dir>] <file.md>...`);
    process.exit(2);
  } else {
    docArgs.push(args[i]);
  }
}
if (docArgs.length === 0) {
  console.error('Usage: node scripts/check-doc-paths.mjs [--root <dir>] <file.md>...');
  process.exit(2);
}

const root = resolve(rootArg);

// The tree prefixes a doc may name, and the root-level files it may name by bare file name.
const PATH_PREFIXES = [
  'src/',
  'test/',
  'scripts/',
  'server/',
  'addons-pro/',
  'docs/',
  'test-private/',
  'tools/',
  'build/',
  'deploy/',
  'core/',
  '.github/',
];
const ROOT_FILE_RE = /^[^/\\]+\.(md|json|ts|mjs|yml|toml)$/;
// A token with a placeholder, a glob, a variable, or a space is a pattern or a command, not a literal path.
const NOT_LITERAL_RE = /[<*${\s]/;
const BACKTICK_RE = /`([^`]+)`/g;
const LINK_RE = /\]\(([^)\s]+)/g;
const LINE_SUFFIX_RE = /:\d+(?::\d+)?$/;

/** A doc may cite a line or a fragment of a file: `src/a.ts:12` and `src/a.ts#L4` both name `src/a.ts`. */
function stripSuffix(token) {
  return token.replace(/#.*$/, '').replace(LINE_SUFFIX_RE, '').trim();
}

function isPathToken(token) {
  if (!token || NOT_LITERAL_RE.test(token)) return false;
  return PATH_PREFIXES.some(prefix => token.startsWith(prefix)) || ROOT_FILE_RE.test(token);
}

/** Where a backticked path is expected: under the root, with `core/` dropped when the root has no `core/` folder. */
function pathInRoot(token) {
  const normalized = token.replace(/\\/g, '/');
  if (normalized.startsWith('core/') && !existsSync(resolve(root, 'core'))) {
    return resolve(root, normalized.slice('core/'.length));
  }
  return resolve(root, normalized);
}

/** Where a link target is expected: a relative link resolves from the doc's folder. */
function linkInDoc(target, docDir) {
  if (/^https?:\/\//i.test(target)) return undefined;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) return undefined;
  if (target.startsWith('/') || target.startsWith('#')) return undefined;
  const cleaned = target.split('#')[0].split('?')[0].trim();
  return cleaned ? resolve(docDir, cleaned) : undefined;
}

/** Every path the doc names, as `{ line, display, path }`; `display` is how the doc wrote it. */
function mentions(text, docDir) {
  const found = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim().startsWith('```')) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    for (const match of line.matchAll(BACKTICK_RE)) {
      const token = stripSuffix(match[1].trim());
      if (isPathToken(token)) found.push({ line: index + 1, display: token, path: pathInRoot(token), bare: ROOT_FILE_RE.test(token) });
    }
    for (const match of line.matchAll(LINK_RE)) {
      const target = match[1].trim();
      const path = linkInDoc(target, docDir);
      if (path) found.push({ line: index + 1, display: target, path });
    }
  });
  return found;
}

/** Root .gitignore entries that name one path, without a trailing slash: runtime folders and files nothing commits. */
const ignored = new Set(
  existsSync(resolve(root, '.gitignore'))
    ? readFileSync(resolve(root, '.gitignore'), 'utf8').split(/\r?\n/).map(l => l.trim().replace(/\/$/, '')).filter(l => l && !l.startsWith('#') && !/[*!?[]/.test(l))
    : [],
);

let checked = 0;
let missing = 0;
for (const docArg of docArgs) {
  const docPath = resolve(docArg);
  const docLabel = relative(root, docPath).replace(/\\/g, '/');
  let text;
  try {
    text = readFileSync(docPath, 'utf8');
  } catch {
    console.error(`Cannot read doc: ${docLabel}`);
    process.exit(2);
  }
  for (const mention of mentions(text, dirname(docPath))) {
    if (mention.bare && !existsSync(mention.path)) continue;
    if (mention.bare === false && ignored.has(mention.display.replace(/\\/g, '/').replace(/\/$/, ''))) continue;
    checked += 1;
    if (!existsSync(mention.path)) {
      missing += 1;
      console.log(`missing ${docLabel}:${mention.line} ${mention.display}`);
    }
  }
}

console.log(`checked ${checked} paths in ${docArgs.length} docs`);
if (missing > 0) process.exitCode = 1;
