// The add-on's one WebSocket to the relay's /stream. The protocol is the relay hub's (server/src/relay/stream.ts):
// the first message is {op:'auth', token} with the licence token; then {op:'subscribe'|'unsubscribe', channel, tickers,
// timeframe?} as Arthara takes them. The hub forwards Arthara's frames unchanged and adds its own: `relay_error` before it
// refuses a device or ends a refused account (closed with 4403), and `plan_ended` before it closes with 4008. It pings every
// 25 s; the WebSocket answers by itself.
import type { ChartTf, LiveFocus } from '../../shared/ipc';
import type { ArtharaFrame } from './map';

export type StreamTf = '1m' | '5m' | '15m' | '1h' | '1d';
export type Sub = { channel: 'quote' | 'bars' | 'book' | 'trades' | 'done'; ticker: string; timeframe?: StreamTf };
/**
 * Why the relay ended the stream for good. `account_suspended` and `partner_user_not_linked` come from Arthara refusing the account;
 * `account_ended` is the hub's 4403 close without the `relay_error` before it.
 */
export type AddonEnd = 'plan_ended' | 'licence_required' | 'device_limit' | 'account_suspended' | 'partner_user_not_linked' | 'account_ended';
/** The `relay_error` codes that end the stream rather than retry it. */
const ENDING: ReadonlySet<string> = new Set(['device_limit', 'licence_required', 'account_suspended', 'partner_user_not_linked']);
export type AddonStream = {
  /** Subscribes to exactly `subs`, sending only what changed. */
  want(subs: Sub[]): void;
  /** Stops for good: no reconnect, no more frames, no `onEnd`. */
  close(): void;
  /**
   * Whether a socket is open now: not while it connects or reconnects, nor after close. The hub closes a socket whose token it
   * refuses, so an open one is past auth or waiting on it.
   */
  connected(): boolean;
};

const BACKOFF_MS = [1000, 2000, 5000, 30_000];
/** The relay's cap per user and channel, and per message. */
const MAX_TICKERS = 200;
/** The hub's close code toward devices when Arthara ended the plan. */
const CLOSE_PLAN_ENDED = 4008;
/** The hub's close code toward devices when Arthara refused the account (suspended, or not linked). */
const CLOSE_ACCOUNT_ENDED = 4403;
const CLOSE_NORMAL = 1000;
const CHANNELS = new Set<string>(['quote', 'bars', 'book', 'trades', 'done']);
const TIMEFRAMES = new Set<string>(['1m', '5m', '15m', '1h', '1d']);
/**
 * How long a connection must have stayed open, measured when it closes, for the backoff to start over. A frame alone never
 * resets it: the hub replays the cached book to every socket that subscribes, so a socket evicted at once (another instance on
 * the same licence takes the device's place) would otherwise reconnect every second for ever.
 */
const STABLE_MS = 30_000;

/** The stream's bars for each chart timeframe: its own when the stream has it, else the largest that divides it; a daily chart also gets 1m. */
const BARS_FOR: Record<ChartTf, StreamTf[]> = {
  '1m': ['1m'], '5m': ['5m'], '15m': ['15m'], '30m': ['15m'], '1h': ['1h'], '4h': ['1h'], D: ['1d', '1m'], W: ['1d'],
};

/** The relay URL with ws or wss and `/stream`. */
export function addonStreamUrl(base: string): string {
  const u = new URL(base);
  if (u.protocol === 'https:') u.protocol = 'wss:';
  else if (u.protocol === 'http:') u.protocol = 'ws:';
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/stream`;
  return u.toString();
}

/** An IDX stock code the stream can carry; null for indices (`JKSE.INDX`), foreign codes, `*` or junk. */
export function streamTicker(code: string | null): string | null {
  if (code === null) return null;
  const c = code.trim().toUpperCase();
  return /^[A-Z0-9-]{1,16}$/.test(c) ? c : null;
}

/** What the open chart needs. The one place the wanted set is computed from the focus; later sets merge into its result. */
export function focusSubs(f: LiveFocus): Sub[] {
  const out: Sub[] = [];
  const code = streamTicker(f.code);
  if (code !== null) {
    for (const channel of ['quote', 'book', 'trades', 'done'] as const) out.push({ channel, ticker: code });
    for (const timeframe of BARS_FOR[f.tf] ?? ['1d']) out.push({ channel: 'bars', ticker: code, timeframe });
  }
  const book = streamTicker(f.bookCode);
  if (book !== null && book !== code) {
    out.push({ channel: 'book', ticker: book }, { channel: 'trades', ticker: book });
  }
  return out;
}

/**
 * What checking open paper positions needs of tickers no chart shows: the price, and 1m bars for a dip between two quotes. The
 * focused ticker is left to `focusSubs`: a quote carries one timeframe's bars, so 1m bars would mix into a 5m chart's.
 */
export function watchSubs(codes: readonly string[], f: LiveFocus): Sub[] {
  const focused = streamTicker(f.code);
  return codes.map(streamTicker).filter((c): c is string => c !== null && c !== focused)
    .flatMap((ticker): Sub[] => [{ channel: 'quote', ticker }, { channel: 'bars', ticker, timeframe: '1m' }]);
}

/** What following the watchlist needs of each stock, whether or not a chart shows it: the price and the order book. */
export function bookSubs(codes: readonly string[]): Sub[] {
  return codes.map(streamTicker).filter((c): c is string => c !== null)
    .flatMap((ticker): Sub[] => [{ channel: 'quote', ticker }, { channel: 'book', ticker }]);
}

const keyOf = (s: Sub) => `${s.channel}\u0000${s.ticker}\u0000${s.timeframe ?? ''}`;

/** Drops what the relay would refuse (`*`, unknown channels, bars without a stream timeframe) and keeps 200 tickers per channel. */
function normalize(subs: Sub[]): Map<string, Sub> {
  const out = new Map<string, Sub>();
  const perChannel = new Map<string, Set<string>>();
  for (const s of subs) {
    const ticker = streamTicker(s.ticker);
    if (ticker === null || !CHANNELS.has(s.channel)) continue;
    if (s.channel === 'bars' && (s.timeframe === undefined || !TIMEFRAMES.has(s.timeframe))) continue;
    const held = perChannel.get(s.channel) ?? new Set<string>();
    perChannel.set(s.channel, held);
    if (!held.has(ticker) && held.size >= MAX_TICKERS) continue;
    held.add(ticker);
    const n: Sub = s.channel === 'bars' ? { channel: s.channel, ticker, timeframe: s.timeframe } : { channel: s.channel, ticker };
    out.set(keyOf(n), n);
  }
  return out;
}

type SocketLike = {
  send(s: string): void;
  close(code?: number): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
};

function parse(data: unknown): ArtharaFrame | null {
  if (typeof data !== 'string') return null;
  try {
    const v: unknown = JSON.parse(data);
    return v !== null && typeof v === 'object' && !Array.isArray(v) && typeof (v as { type?: unknown }).type === 'string' ? (v as ArtharaFrame) : null;
  } catch {
    return null;
  }
}

/**
 * Connects at once and reconnects with backoff (1 s, 2 s, 5 s, then every 30 s, from the start again after a connection that
 * stayed open 30 s), re-sending auth and the wanted set each time. It never reconnects after `onEnd`.
 */
export function createAddonStream(d: {
  /** `addonStreamUrl(ADDON_RELAY_URL)`. */
  url: string;
  /** The licence or v2 access token (sync or async); with none it waits and asks again at the next attempt. */
  token: () => string | null | Promise<string | null>;
  /** Electron's main process has Node's global WebSocket; tests pass a fake. */
  WebSocketImpl?: typeof WebSocket;
  setTimer: typeof setTimeout;
  /** Epoch milliseconds; how long a connection stayed open is measured with it. */
  now?: () => number;
  onFrame: (f: ArtharaFrame) => void;
  onEnd: (code: AddonEnd) => void;
  /** Each socket that opens subscribes the wanted set anew, so the trades frames that follow repeat the latest trades. */
  onOpen?: () => void;
  log?: (s: string) => void;
}): AddonStream {
  const Impl = (d.WebSocketImpl ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket) as unknown as (new (url: string) => SocketLike) | undefined;
  let wanted = new Map<string, Sub>();
  /** What the current connection is subscribed to; empty until it opens. */
  let sent = new Map<string, Sub>();
  let ws: SocketLike | null = null;
  let open = false;
  let attempt = 0;
  let stopped = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastReadyChannels = '';
  const now = d.now ?? Date.now;

  function sendOps(socket: SocketLike, op: 'subscribe' | 'unsubscribe', subs: Sub[]): void {
    const groups = new Map<string, { channel: Sub['channel']; timeframe?: StreamTf; tickers: string[] }>();
    for (const s of subs) {
      const g = `${s.channel}\u0000${s.timeframe ?? ''}`;
      const group = groups.get(g) ?? { channel: s.channel, timeframe: s.timeframe, tickers: [] };
      groups.set(g, group);
      group.tickers.push(s.ticker);
    }
    for (const { channel, timeframe, tickers } of groups.values()) {
      for (let i = 0; i < tickers.length; i += MAX_TICKERS) {
        socket.send(JSON.stringify({ op, channel, tickers: tickers.slice(i, i + MAX_TICKERS), ...(timeframe ? { timeframe } : {}) }));
      }
    }
  }

  function retry(): void {
    const ms = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    attempt += 1;
    retryTimer = d.setTimer(connect, ms);
  }

  function end(code: AddonEnd): void {
    if (stopped) return;
    stop();
    d.log?.(`add-on stream ended: ${code}`);
    d.onEnd(code);
  }

  function stop(): void {
    stopped = true;
    clearTimeout(retryTimer);
    const socket = ws;
    ws = null;
    open = false;
    socket?.close(CLOSE_NORMAL);
  }

  function openWithToken(token: string | null): void {
    if (stopped) return;
    if (token === null || Impl === undefined) {
      if (Impl === undefined) d.log?.('add-on stream: no WebSocket in this runtime');
      return retry();
    }
    let socket: SocketLike;
    try {
      socket = new Impl(d.url);
    } catch (e) {
      d.log?.(`add-on stream could not open: ${e instanceof Error ? e.message : String(e)}`);
      return retry();
    }
    ws = socket;
    open = false;
    sent = new Map();
    let openedAt: number | null = null;
    const current = () => ws === socket && !stopped;

    socket.onopen = () => {
      if (!current()) return;
      open = true;
      openedAt = now();
      socket.send(JSON.stringify({ op: 'auth', token }));
      // The hub queues these until the token is checked, so they need not wait for an answer.
      sendOps(socket, 'subscribe', [...wanted.values()]);
      sent = new Map(wanted);
      d.onOpen?.();
    };
    socket.onmessage = ev => {
      if (!current()) return;
      const f = parse(ev.data);
      if (f === null) return;
      if (f.type === 'plan_ended') return end('plan_ended');
      if (f.type === 'relay_error') {
        if (typeof f.code === 'string' && ENDING.has(f.code)) return end(f.code as AddonEnd);
        if (typeof f.code === 'string') d.log?.(`add-on stream: relay said ${f.code}`);
      }
      if (f.type === 'error') {
        const code = typeof f.code === 'string' ? f.code : 'unknown';
        const ch = typeof f.channel === 'string' ? ` channel=${f.channel}` : '';
        const tks = Array.isArray(f.tickers) ? ` tickers=${f.tickers.join(',')}` : '';
        const msg = typeof f.message === 'string' ? ` (${f.message})` : '';
        d.log?.(`add-on stream: Arthara error ${code}${ch}${tks}${msg}`);
      }
      if (f.type === 'ready') {
        const ch = Array.isArray(f.channels) ? f.channels.join(',') : '';
        if (ch !== lastReadyChannels) {
          lastReadyChannels = ch;
          d.log?.(`add-on stream ready: channels=[${ch}]`);
        }
      }
      d.onFrame(f);
    };
    socket.onclose = ev => {
      if (!current()) return;
      ws = null;
      open = false;
      if (ev.code === CLOSE_PLAN_ENDED) return end('plan_ended');
      if (ev.code === CLOSE_ACCOUNT_ENDED) return end('account_ended');
      if (openedAt !== null && now() - openedAt >= STABLE_MS) attempt = 0;
      d.log?.(`add-on stream closed (${ev.code}); reconnecting`);
      retry();
    };
    // An error is always followed by a close, which decides what happens next.
    socket.onerror = () => {};
  }

  function connect(): void {
    retryTimer = undefined;
    if (stopped) return;
    let tok: string | null | Promise<string | null>;
    try {
      tok = d.token();
    } catch {
      return retry();
    }
    if (tok !== null && typeof tok !== 'string') {
      void tok.then(
        resolved => openWithToken(resolved),
        () => { if (!stopped) retry(); },
      );
      return;
    }
    openWithToken(tok);
  }

  connect();

  return {
    want(subs) {
      if (stopped) return;
      const next = normalize(subs);
      wanted = next;
      const socket = ws;
      if (socket === null || !open) return;
      const removed = [...sent.values()].filter(s => !next.has(keyOf(s)));
      const added = [...next.values()].filter(s => !sent.has(keyOf(s)));
      // Unsubscribes first, so the relay's per-channel cap is never crossed on the way.
      sendOps(socket, 'unsubscribe', removed);
      sendOps(socket, 'subscribe', added);
      sent = new Map(next);
    },
    close() {
      if (!stopped) stop();
    },
    connected: () => open && !stopped,
  };
}
