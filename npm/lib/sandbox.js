'use strict';

// Chromium's sandbox on Linux needs one of two things: an unprivileged user
// namespace the kernel lets the app create, or a root-owned setuid
// `chrome-sandbox` helper next to the binary. Ubuntu 24.04 restricts user
// namespaces through AppArmor, and npm cannot chown a file to root — so the
// wrapper asks this module whether the sandbox can stay on and, when it
// cannot, passes --no-sandbox instead of letting Chromium abort.

const fs = require('node:fs');
const path = require('node:path');

function readSysctl(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
}

function hasSetuidHelper(vendorDir) {
  try {
    const st = fs.statSync(path.join(vendorDir, 'chrome-sandbox'));
    return st.uid === 0 && (st.mode & 0o4000) !== 0;
  } catch {
    return false;
  }
}

function usernsAllowed() {
  if (readSysctl('/proc/sys/kernel/apparmor_restrict_unprivileged_userns') === '1') return false;
  if (readSysctl('/proc/sys/kernel/unprivileged_userns_clone') === '0') return false;
  return true;
}

/** `{ ok, reason }` — ok=true means Chromium's sandbox can be left on. */
function sandboxCapable(vendorDir) {
  if (hasSetuidHelper(vendorDir)) return { ok: true, reason: 'setuid chrome-sandbox' };
  if (usernsAllowed()) return { ok: true, reason: 'unprivileged user namespaces' };
  return { ok: false, reason: 'no setuid chrome-sandbox and user namespaces are restricted' };
}

// Chromium's own words when the sandbox cannot start.
const SANDBOX_FAILURE = /SUID sandbox|sandbox helper binary|Failed to move to new namespace|No usable sandbox|CLONE_NEWUSER/i;

module.exports = { sandboxCapable, SANDBOX_FAILURE };
