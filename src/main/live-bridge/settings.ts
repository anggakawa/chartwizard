// Persistent settings for the local 127.0.0.1 HTTP live feed (enabled flag, port, pairing token).
import { randomBytes } from 'node:crypto';
import {
  DEFAULT_LIVE_BRIDGE_PORT,
  LIVE_BRIDGE_PORT_MAX,
  LIVE_BRIDGE_PORT_MIN,
} from '../../shared/live-feed';
import type { Db } from '../db/open';
import { getSetting, setSetting } from '../db/settings';
import { KEYS } from '../settings-keys';

export type LiveBridgeConfig = {
  enabled: boolean;
  port: number;
  token: string;
};

export function generateBridgeToken(): string {
  return randomBytes(20).toString('hex');
}

export function isValidBridgePort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= LIVE_BRIDGE_PORT_MIN && port <= LIVE_BRIDGE_PORT_MAX;
}

/** Reads the bridge configuration from SQLite, creating and persisting a pairing token on first access. */
export function readLiveBridgeConfig(db: Db): LiveBridgeConfig {
  const enabled = getSetting(db, KEYS.liveBridgeEnabled) === 'on';
  const rawPort = Number(getSetting(db, KEYS.liveBridgePort));
  const port = isValidBridgePort(rawPort) ? rawPort : DEFAULT_LIVE_BRIDGE_PORT;
  let token = getSetting(db, KEYS.liveBridgeToken) ?? '';
  if (token.length < 16) {
    token = generateBridgeToken();
    setSetting(db, KEYS.liveBridgeToken, token);
  }
  return { enabled, port, token };
}

export function writeLiveBridgeConfig(
  db: Db,
  patch: { enabled?: boolean; port?: number; regenerateToken?: boolean },
): LiveBridgeConfig {
  const cur = readLiveBridgeConfig(db);
  const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled;
  let port = cur.port;
  if (patch.port !== undefined) {
    if (!isValidBridgePort(patch.port)) {
      throw new Error(`Port must be a whole number between ${LIVE_BRIDGE_PORT_MIN} and ${LIVE_BRIDGE_PORT_MAX}.`);
    }
    port = patch.port;
  }
  const token = patch.regenerateToken ? generateBridgeToken() : cur.token;

  setSetting(db, KEYS.liveBridgeEnabled, enabled ? 'on' : 'off');
  setSetting(db, KEYS.liveBridgePort, String(port));
  setSetting(db, KEYS.liveBridgeToken, token);
  return { enabled, port, token };
}
