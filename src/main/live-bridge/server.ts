// Localhost-only (127.0.0.1) one-way HTTP ingest server for user-supplied real-time order books, tape prints, and alerts.
// Zero Electron imports so it runs directly under Vitest.
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  DEFAULT_LIVE_BRIDGE_PORT,
  type AlertConfluence,
  type LiveBridgeIngest,
  type LiveBridgeSnapshot,
  type LiveBridgeUpdate,
  type LiveBridgeView,
  type LiveOrderbook,
  type LiveRadarAlert,
  type LiveTick,
  type OrderbookEvent,
  type OrderbookLevel,
  type OrderbookStats,
  type OrderbookSummary,
  type OrderbookTotals,
} from '../../shared/live-feed';
import type { Log } from '../log';
import type { ConfluenceLiveContext } from './confluence';
import type { LiveBridgeConfig } from './settings';
import { createLiveStore, MAX_LEVELS, type LiveStore } from './store';

const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 1_048_576; // 1 MB
const MAX_EVENTS = 16;
const TICKER_RE = /^[A-Z]{4}(?:-[A-Z0-9]{1,3})?$/;

export type LiveBridgeDeps = {
  appVersion: string;
  log: Log;
  now?: () => number;
  onUpdate: (update: LiveBridgeUpdate) => void;
  /** Optional local SQLite + live technical confluence enricher (watchlist, trend, levels, indicators, pattern, 5D flow). */
  lookupConfluence?: (code: string, live?: ConfluenceLiveContext) => AlertConfluence;
};

export type LiveBridgeServer = {
  /** Applies config: starts/restarts or stops the HTTP listener as needed. */
  applyConfig(cfg: LiveBridgeConfig): Promise<LiveBridgeView>;
  close(): Promise<void>;
  view(): LiveBridgeView;
  snapshot(): LiveBridgeSnapshot;
  /** Actual bound port (useful in tests with port 0). */
  boundPort(): number | null;
  /** The live state this server ingests into with source 'bridge'. Other live sources feed the same instance. */
  readonly store: LiveStore;
  /** In-process request dispatcher matching the HTTP server (lets unit tests run without opening sockets). */
  dispatch(req: { method: string; url: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; json: unknown }>;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finNum = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const optNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function sameToken(given: string | null, expected: string): boolean {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function extractToken(req: IncomingMessage): string | null {
  const header = req.headers['x-bridge-token'];
  if (typeof header === 'string' && header.trim() !== '') return header.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const t = auth.slice(7).trim();
    if (t !== '') return t;
  }
  return null;
}

function sanitizeCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase();
  return TICKER_RE.test(code) ? code : null;
}

function sanitizeLevels(raw: unknown, descending: boolean): OrderbookLevel[] {
  if (!Array.isArray(raw)) return [];
  const out: OrderbookLevel[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_LEVELS; i++) {
    const r = raw[i];
    if (!isRecord(r)) continue;
    const price = Math.round(finNum(r.price));
    const lot = Math.round(finNum(r.lot));
    const freq = Math.round(finNum(r.freq));
    if (price <= 0 || lot <= 0) continue;
    out.push({ price, lot, freq: Math.max(0, freq), pct: optNum(r.pct) });
  }
  out.sort((a, b) => (descending ? b.price - a.price : a.price - b.price));
  return out;
}

function sanitizeStats(raw: unknown): OrderbookStats {
  const s = isRecord(raw) ? raw : {};
  return {
    open: finNum(s.open),
    high: finNum(s.high),
    low: finNum(s.low),
    prev: finNum(s.prev),
    ara: finNum(s.ara),
    arb: finNum(s.arb),
    lot: finNum(s.lot),
    val: finNum(s.val),
    avg: finNum(s.avg),
    fBuy: optNum(s.fBuy),
    fSell: optNum(s.fSell),
    freq: finNum(s.freq),
  };
}

function sanitizeTotals(raw: unknown): OrderbookTotals {
  const t = isRecord(raw) ? raw : {};
  return {
    bidFreq: finNum(t.bidFreq),
    bidLot: finNum(t.bidLot),
    offerLot: finNum(t.offerLot),
    offerFreq: finNum(t.offerFreq),
    bidSharePct: optNum(t.bidSharePct),
    offerSharePct: optNum(t.offerSharePct),
  };
}

function sanitizeEvents(raw: unknown, fallbackCode: string, nowMs: number): OrderbookEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: OrderbookEvent[] = [];
  for (let i = 0; i < raw.length && out.length < MAX_EVENTS; i++) {
    const e = raw[i];
    if (!isRecord(e)) continue;
    const kind = typeof e.kind === 'string' ? e.kind.slice(0, 40) : '';
    const side = e.side === 'BID' || e.side === 'OFFER' ? e.side : null;
    const price = Math.round(finNum(e.price));
    if (!kind || !side || price <= 0) continue;
    out.push({
      kind,
      side,
      code: sanitizeCode(e.code) ?? fallbackCode,
      price,
      value: finNum(e.value),
      tradedLot: finNum(e.tradedLot),
      ...(typeof e.cancelledLot === 'number' && Number.isFinite(e.cancelledLot) ? { cancelledLot: e.cancelledLot } : {}),
      ...(typeof e.reloadedLot === 'number' && Number.isFinite(e.reloadedLot) ? { reloadedLot: e.reloadedLot } : {}),
      label: typeof e.label === 'string' ? e.label.slice(0, 40) : kind,
      sentiment: e.sentiment === 'bearish' ? 'bearish' : 'bullish',
      ts: finNum(e.ts, nowMs),
    });
  }
  return out;
}

function sanitizeSummary(raw: unknown): OrderbookSummary | undefined {
  if (!isRecord(raw)) return undefined;
  const numArr = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0).slice(0, 8) : []);
  return {
    top3BidShare: finNum(raw.top3BidShare, 0.5),
    totalBidShare: finNum(raw.totalBidShare, 0.5),
    pressureLabel: typeof raw.pressureLabel === 'string' ? raw.pressureLabel.slice(0, 48) : '',
    whaleBidPrices: numArr(raw.whaleBidPrices),
    whaleOfferPrices: numArr(raw.whaleOfferPrices),
    clearBestOfferVal: finNum(raw.clearBestOfferVal),
    clearBestBidVal: finNum(raw.clearBestBidVal),
    ...(typeof raw.liveTapeMode === 'string' ? { liveTapeMode: raw.liveTapeMode.slice(0, 24) } : {}),
    ...(typeof raw.buyVal60s === 'number' && Number.isFinite(raw.buyVal60s) ? { buyVal60s: raw.buyVal60s } : {}),
    ...(typeof raw.sellVal60s === 'number' && Number.isFinite(raw.sellVal60s) ? { sellVal60s: raw.sellVal60s } : {}),
    ...(typeof raw.netVal60s === 'number' && Number.isFinite(raw.netVal60s) ? { netVal60s: raw.netVal60s } : {}),
    ...(typeof raw.prints60s === 'number' && Number.isFinite(raw.prints60s) ? { prints60s: raw.prints60s } : {}),
  };
}

function sanitizeOrderbook(raw: unknown, nowMs: number): LiveOrderbook | null {
  if (!isRecord(raw)) return null;
  const code = sanitizeCode(raw.code);
  if (!code) return null;
  const bids = sanitizeLevels(raw.bids, true);
  const offers = sanitizeLevels(raw.offers, false);
  if (bids.length === 0 && offers.length === 0) return null;
  const stats = sanitizeStats(raw.stats);
  const lastPrice = finNum(raw.lastPrice) || bids[0]?.price || offers[0]?.price || 0;
  if (lastPrice <= 0) return null;
  const prevClose = finNum(raw.prevClose) || stats.prev || 0;
  const change = finNum(raw.change, prevClose > 0 ? lastPrice - prevClose : 0);
  const changePct = optNum(raw.changePct) ?? (prevClose > 0 ? ((lastPrice - prevClose) / prevClose) * 100 : null);

  return {
    code,
    ts: finNum(raw.ts, nowMs),
    lastPrice,
    change,
    changePct,
    prevClose,
    ara: finNum(raw.ara) || stats.ara || 0,
    arb: finNum(raw.arb) || stats.arb || 0,
    vwap: finNum(raw.vwap) || stats.avg || 0,
    stats,
    bids,
    offers,
    totals: sanitizeTotals(raw.totals),
    summary: sanitizeSummary(raw.summary),
    events: sanitizeEvents(raw.events, code, nowMs),
  };
}

function sanitizeTick(raw: unknown, nowMs: number): LiveTick | null {
  if (!isRecord(raw)) return null;
  const code = sanitizeCode(raw.code);
  const price = finNum(raw.price);
  if (!code || price <= 0) return null;
  const lot = Math.max(0, finNum(raw.lot));
  const value = Math.max(0, finNum(raw.value, price * lot * 100));
  const sideRaw = typeof raw.side === 'string' ? raw.side.toUpperCase() : '';
  const side: LiveTick['side'] = sideRaw === 'BUY' ? 'BUY' : sideRaw === 'SELL' ? 'SELL' : 'UNKNOWN';
  const ts = finNum(raw.ts, nowMs);
  return { code, price, lot, value, side, ts: ts > 0 ? ts : nowMs };
}

function sanitizeAlert(raw: unknown, nowMs: number): LiveRadarAlert | null {
  if (!isRecord(raw)) return null;
  const code = sanitizeCode(raw.code);
  if (!code) return null;
  const label = typeof raw.label === 'string' && raw.label.trim() !== '' ? raw.label.trim().slice(0, 48) : '';
  if (!label) return null;
  const rule = typeof raw.rule === 'string' ? raw.rule.trim().slice(0, 48) : label;
  const sentiment = raw.sentiment === 'bullish' || raw.sentiment === 'bearish' ? raw.sentiment : 'neutral';
  const severity = raw.severity === 'high' || raw.severity === 'info' ? raw.severity : 'medium';
  const ts = finNum(raw.ts, nowMs);
  const idRaw = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim().slice(0, 96) : `${code}-${rule}-${ts}`;
  return {
    id: idRaw,
    code,
    rule,
    label,
    sentiment,
    severity,
    price: Math.max(0, finNum(raw.price)),
    value: Math.max(0, finNum(raw.value)),
    lot: Math.max(0, finNum(raw.lot)),
    changePct: optNum(raw.changePct),
    timeStr: typeof raw.timeStr === 'string' ? raw.timeStr.slice(0, 16) : '',
    summary: typeof raw.summary === 'string' ? raw.summary.slice(0, 240) : '',
    ts: ts > 0 ? ts : nowMs,
    confluenceCount: Math.max(1, Math.round(finNum(raw.confluenceCount, 1))),
    araBadge: typeof raw.araBadge === 'string' && raw.araBadge.trim() !== '' ? raw.araBadge.trim().slice(0, 24) : null,
    quiet: Boolean(raw.quiet),
  };
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Bridge-Token');
  res.setHeader('Access-Control-Max-Age', '600');
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  setCorsHeaders(res);
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function readJsonBody(req: IncomingMessage): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  return new Promise(resolve => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (res: { ok: true; data: unknown } | { ok: false; status: number; error: string }) => {
      if (done) return;
      done = true;
      resolve(res);
    };
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        finish({ ok: false, status: 413, error: 'Payload too large' });
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        finish({ ok: true, data: raw.trim() === '' ? {} : JSON.parse(raw) });
      } catch {
        finish({ ok: false, status: 400, error: 'Invalid JSON body' });
      }
    });
    req.on('error', () => finish({ ok: false, status: 400, error: 'Request stream error' }));
  });
}

export function createLiveBridgeServer(d: LiveBridgeDeps): LiveBridgeServer {
  const now = d.now ?? Date.now;
  let config: LiveBridgeConfig = { enabled: false, port: DEFAULT_LIVE_BRIDGE_PORT, token: '' };
  let server: Server | null = null;
  let listenError: string | null = null;
  let lastSeenAt: number | null = null;

  const store = createLiveStore({
    emit: d.onUpdate,
    now,
    lookupConfluence: d.lookupConfluence,
    viewBase: () => ({
      enabled: config.enabled,
      port: config.port,
      token: config.token,
      listening: server !== null,
      error: listenError,
      lastSeenAt,
    }),
  });
  let pruneTimer: ReturnType<typeof setInterval> | null = null;

  function handleParsed(method: string, rawUrl: string, token: string | null, rawBody?: string): { status: number; json: unknown } {
    const url = rawUrl.split('?')[0];
    if (!sameToken(token, config.token)) {
      return { status: 401, json: { ok: false, error: 'Unauthorized: invalid or missing bridge token' } };
    }

    if (method === 'GET' && url === '/health') {
      lastSeenAt = now();
      store.touchView();
      return {
        status: 200,
        json: {
          ok: true,
          app: 'chartwizard',
          version: d.appVersion,
          activeOrderbooks: store.view().activeOrderbooks,
          ticksReceived: store.view().ticksReceived,
          booksReceived: store.view().booksReceived,
        },
      };
    }

    if (method === 'POST' && url === '/ingest') {
      let data: unknown;
      try {
        data = !rawBody || rawBody.trim() === '' ? {} : JSON.parse(rawBody);
      } catch {
        return { status: 400, json: { ok: false, error: 'Invalid JSON body' } };
      }
      if (!isRecord(data)) {
        return { status: 400, json: { ok: false, error: 'Expected JSON object' } };
      }

      const body = data as LiveBridgeIngest;
      const nowMs = now();
      lastSeenAt = nowMs;

      const removedBooks: string[] = [];
      if (Array.isArray(body.removedBooks)) {
        for (const rawCode of body.removedBooks) {
          const code = sanitizeCode(rawCode);
          if (code) removedBooks.push(code);
        }
      }

      const orderbooks: LiveOrderbook[] = [];
      if (Array.isArray(body.orderbooks)) {
        for (const rawBook of body.orderbooks) {
          const book = sanitizeOrderbook(rawBook, nowMs);
          if (book) orderbooks.push(book);
        }
      }

      const ticks: LiveTick[] = [];
      if (Array.isArray(body.ticks)) {
        for (const rawTick of body.ticks) {
          const tick = sanitizeTick(rawTick, nowMs);
          if (tick) ticks.push(tick);
        }
      }

      const alerts: LiveRadarAlert[] = [];
      if (Array.isArray(body.alerts)) {
        for (const rawAlert of body.alerts) {
          const alert = sanitizeAlert(rawAlert, nowMs);
          if (alert) alerts.push(alert);
        }
      }

      const { acceptedAlerts } = store.ingest('bridge', { removedBooks, orderbooks, ticks, alerts });
      return { status: 200, json: { ok: true, acceptedBooks: orderbooks.length, acceptedTicks: ticks.length, acceptedAlerts } };
    }

    return { status: 404, json: { ok: false, error: 'Not found' } };
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'OPTIONS') {
      setCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    const token = extractToken(req);
    const method = req.method ?? 'GET';
    const url = req.url ?? '/';
    if (method === 'POST' && url.split('?')[0] === '/ingest') {
      if (!sameToken(token, config.token)) {
        sendJson(res, 401, { ok: false, error: 'Unauthorized: invalid or missing bridge token' });
        return;
      }
      const parsed = await readJsonBody(req);
      if (!parsed.ok) {
        sendJson(res, parsed.status, { ok: false, error: parsed.error });
        return;
      }
      const out = handleParsed(method, url, token, JSON.stringify(parsed.data));
      sendJson(res, out.status, out.json);
      return;
    }

    const out = handleParsed(method, url, token);
    sendJson(res, out.status, out.json);
  }

  async function stopServer(): Promise<void> {
    store.cancelFlush();
    if (pruneTimer !== null) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }
    const s = server;
    if (!s) return;
    server = null;
    await new Promise<void>(resolve => {
      s.close(() => resolve());
      s.closeAllConnections?.();
    });
    d.log.info('live bridge stopped');
  }

  async function startServer(port: number): Promise<void> {
    listenError = null;
    const s = createServer((req, res) => {
      void handleRequest(req, res).catch(e => {
        d.log.warn('live bridge request error', e);
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'Internal error' });
      });
    });

    try {
      await new Promise<void>((resolve, reject) => {
        s.once('error', reject);
        s.listen(port, HOST, () => {
          s.off('error', reject);
          resolve();
        });
      });
      s.on('error', e => d.log.warn('live bridge server error', e));
      server = s;
      pruneTimer = setInterval(() => store.pruneStale(), 15_000);
      d.log.info(`live bridge listening on http://${HOST}:${port}`);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      listenError = code === 'EADDRINUSE'
        ? `Port ${port} is already in use. Pick another port in Settings.`
        : `Could not listen on ${HOST}:${port}: ${e instanceof Error ? e.message : String(e)}`;
      d.log.warn(listenError);
      try { s.close(); } catch { /* ignore */ }
    }
  }

  return {
    async applyConfig(next) {
      const needRestart = server !== null && (next.port !== config.port || !next.enabled);
      const needStart = next.enabled && (server === null || next.port !== config.port);
      config = { ...next };

      if (needRestart) await stopServer();
      if (!next.enabled) {
        listenError = null;
      } else if (needStart) {
        await startServer(next.port);
      }

      const v = store.view();
      d.onUpdate({ view: v });
      return v;
    },

    async close() {
      await stopServer();
    },

    view: store.view,

    store,

    snapshot: store.snapshot,

    boundPort() {
      const addr = server?.address();
      return addr && typeof addr === 'object' ? addr.port : null;
    },

    async dispatch(req) {
      const lowered: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers ?? {})) lowered[k.toLowerCase()] = v;
      const token = lowered['x-bridge-token']?.trim()
        || (lowered.authorization?.toLowerCase().startsWith('bearer ') ? lowered.authorization.slice(7).trim() : null)
        || null;
      return handleParsed(req.method.toUpperCase(), req.url, token, req.body);
    },
  };
}
