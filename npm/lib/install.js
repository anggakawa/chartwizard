'use strict';

// Downloads and unpacks the Chartwizard Linux app (Electron, ~134 MB) that npm
// does not carry: npm ships only these small wrappers. The app tarball is the
// same asset desktop users get, served from the public releases repo, and it is
// checked against the SHA-256 pinned here before it is unpacked.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const https = require('node:https');
const { spawnSync } = require('node:child_process');

const pkg = require('../package.json');

const VERSION = pkg.version;
const ASSET = `Chartwizard-${VERSION}-linux-x64.tar.gz`;
const DOWNLOAD_URL = `https://github.com/anggakawa/chartwizard-releases/releases/download/v${VERSION}/${ASSET}`;
const SHA256 = 'e79ca912e7d9847434158dbcaae542069087d93b49c94bfba9fa03b1e08f53f3';

const VENDOR = path.join(__dirname, '..', 'vendor');
const BIN = path.join(VENDOR, 'chartwizard');
const STAMP = path.join(VENDOR, '.version');

function isInstalled() {
  try {
    return fs.readFileSync(STAMP, 'utf8').trim() === VERSION && fs.existsSync(BIN);
  } catch {
    return false;
  }
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function download(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': `chartwizard-npm/${VERSION}` } }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 10) return reject(new Error('too many redirects'));
        const next = new URL(res.headers.location, url).toString();
        return resolve(download(next, dest, redirects + 1));
      }
      if (status !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${status} for ${url}`));
      }
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve()));
      out.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('download timed out')));
  });
}

async function install() {
  if (isInstalled()) return;
  console.log(`chartwizard: downloading Chartwizard ${VERSION} (linux-x64, ~128 MB)...`);
  fs.mkdirSync(VENDOR, { recursive: true });
  const part = path.join(VENDOR, `${ASSET}.part`);
  try {
    await download(DOWNLOAD_URL, part);
    const got = sha256File(part);
    if (got !== SHA256) throw new Error(`checksum mismatch: expected ${SHA256}, got ${got}`);
    const tar = spawnSync('tar', ['-xzf', part, '-C', VENDOR, '--strip-components=1'], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    if (tar.error) throw new Error(`could not run tar: ${tar.error.message}`);
    if (tar.status !== 0) throw new Error(`tar exited with status ${tar.status}`);
  } finally {
    fs.rmSync(part, { force: true });
  }
  fs.chmodSync(BIN, 0o755);
  fs.writeFileSync(STAMP, `${VERSION}\n`);
  console.log(`chartwizard: installed in ${VENDOR}`);
}

/** Blocks until the app is on disk; downloads it when a previous run never did. */
function ensureInstalledSync() {
  if (isInstalled()) return;
  const r = spawnSync(process.execPath, [__filename], { stdio: 'inherit' });
  if (r.status !== 0 || !isInstalled()) {
    console.error('chartwizard: the app is not installed — check your network and run the command again.');
    process.exit(1);
  }
}

if (require.main === module) {
  install().catch((err) => {
    console.error(`chartwizard: download failed — ${err.message}`);
    if (process.env.npm_lifecycle_event === 'postinstall') {
      // Do not fail `npm install`: the CLI downloads the app on first run instead.
      console.error('chartwizard: the CLI will try again on first run.');
      process.exit(0);
    }
    process.exit(1);
  });
}

module.exports = { VERSION, VENDOR, BIN, isInstalled, ensureInstalledSync, install };
