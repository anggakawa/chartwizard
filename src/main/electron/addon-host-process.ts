// Launches the isolated community add-on host (`src/addon-host/index.ts`) inside an Electron `utilityProcess`.
import { utilityProcess } from 'electron';
import addonHostPath from '../../addon-host/index?modulePath';
import type { AddonHostPort, AddonHostToMain, MainToAddonHost } from '../../addon-host/protocol';
import type { Log } from '../log';

export function spawnAddonHostPort(log?: Log): AddonHostPort {
  const child = utilityProcess.fork(addonHostPath, [], {
    serviceName: 'Chartwizard community add-on host',
    env: { ...process.env },
  });
  const msgListeners: ((msg: AddonHostToMain) => void)[] = [];
  const exitListeners: ((code: number) => void)[] = [];
  let exited = false;
  let ready = false;
  const queued: MainToAddonHost[] = [];

  child.on('spawn', () => {
    ready = true;
    while (queued.length > 0) child.postMessage(queued.shift()!);
  });
  child.on('message', data => {
    for (const fn of msgListeners) fn(data as AddonHostToMain);
  });
  child.on('exit', code => {
    if (exited) return;
    exited = true;
    log?.warn(`community add-on host process exited with code ${code}`);
    for (const fn of exitListeners) fn(code);
  });

  return {
    postMessage(msg) {
      if (exited) return;
      if (!ready) {
        queued.push(msg);
        return;
      }
      child.postMessage(msg);
    },
    onMessage(fn) { msgListeners.push(fn); },
    onExit(fn) { exitListeners.push(fn); },
    dispose() {
      if (!exited) child.kill();
    },
  };
}
