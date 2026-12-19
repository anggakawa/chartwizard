#!/usr/bin/env node
'use strict';

// `chartwizard` — runs the Chartwizard app installed by lib/install.js.
// On a machine with no display the wrapper adds `--headless`, so the setup
// commands read naturally: `chartwizard status`, `chartwizard activate`, ...

const path = require('node:path');
const { spawn } = require('node:child_process');
const { ensureInstalledSync, VENDOR, BIN } = require('../lib/install');
const { sandboxCapable, SANDBOX_FAILURE } = require('../lib/sandbox');

ensureInstalledSync();

let args = process.argv.slice(2);
if (!args.includes('--headless') && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
  args = ['--headless', ...args];
}

let hintShown = false;
function sandboxHint() {
  if (hintShown) return;
  hintShown = true;
  const helper = path.join(VENDOR, 'chrome-sandbox');
  console.error(
    'chartwizard: Chromium sandbox is off (no setuid chrome-sandbox helper and user namespaces are restricted).\n' +
    `  To turn it on: sudo chown root:root '${helper}' && sudo chmod 4755 '${helper}'`
  );
}

let sandboxOk = sandboxCapable(VENDOR).ok;
if (process.env.CHARTWIZARD_SANDBOX === '0') sandboxOk = false;
if (process.env.CHARTWIZARD_SANDBOX === '1') sandboxOk = true; // force the sandbox path (it falls back on failure)
if (!sandboxOk) sandboxHint();

function run(appArgs, noSandbox) {
  const finalArgs = noSandbox ? ['--no-sandbox', ...appArgs] : appArgs;
  const child = spawn(BIN, finalArgs, { stdio: ['inherit', 'inherit', 'pipe'] });
  const started = Date.now();
  let errText = '';

  child.stderr.on('data', (chunk) => {
    process.stderr.write(chunk);
    if (errText.length < 8192) errText += chunk.toString('utf8');
  });

  child.on('error', (err) => {
    console.error(`chartwizard: ${err.message}`);
    process.exit(1);
  });

  child.on('exit', (code, signal) => {
    // Chromium refused to start because the sandbox could not be set up: run once without it.
    if (!noSandbox && Date.now() - started < 15000 && SANDBOX_FAILURE.test(errText)) {
      console.error('chartwizard: the sandbox could not start — retrying with --no-sandbox.');
      sandboxHint();
      run(appArgs, true);
      return;
    }
    if (signal) process.kill(process.pid, signal);
    else process.exit(code === null ? 1 : code);
  });
}

run(args, !sandboxOk);
