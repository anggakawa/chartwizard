#!/usr/bin/env node
'use strict';

// `chartwizard-mcp` — the stdio MCP bridge for a running Chartwizard service.
// It runs the app's own bridge script under Electron's Node mode, exactly as
// the service's `status` command prints it, against the same data folder.

const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ensureInstalledSync, VENDOR, BIN } = require('../lib/install');

ensureInstalledSync();

const userData =
  process.env.IDX_CHART_USER_DATA ||
  path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'idx-chart');

const bridge = path.join(VENDOR, 'resources', 'app.asar', 'out', 'main', 'mcp-bridge.js');

const child = spawn(BIN, [bridge, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', IDX_CHART_USER_DATA: userData },
});

child.on('error', (err) => {
  console.error(`chartwizard-mcp: ${err.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code === null ? 1 : code);
});
