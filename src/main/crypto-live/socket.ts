// One WebSocket to an exchange's public stream: connected while something is wanted, subscribed to exactly the wanted topics,
// reconnected with backoff when it drops, and dropped when it goes silent. What the topics and messages mean is the caller's.

export type TopicSocket = {
  /** Subscribes to exactly `topics`; with none the socket closes until something is wanted again. */
  want(topics: readonly string[]): void;
  close(): void;
};

/** How an exchange spells its requests, and what keeps its connection alive. */
export type TopicProtocol = {
  subscribe: (topics: readonly string[]) => string;
  unsubscribe: (topics: readonly string[]) => string;
  /** Any message the exchange answers. */
  ping: string;
};

const BACKOFF_MS = [1000, 2000, 5000, 30_000];
/** A connection that stayed open this long starts the backoff over. */
const STABLE_MS = 30_000;
/** Changes within this are sent as one message: Binance cuts a connection that sends more than five a second. */
const SEND_MS = 250;
const CHECK_MS = 5000;
/** Silence after which the exchange is asked to answer, and after which the connection counts as dead. */
const PING_AFTER_MS = 15_000;
const DEAD_AFTER_MS = 30_000;
const MAX_TOPICS = 100;
/** A longer message than any the exchanges send is not read. */
const MAX_MESSAGE = 1_000_000;

type SocketLike = {
  send(s: string): void;
  close(code?: number): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
};

export type TopicSocketDeps = {
  name: string;
  /** Tried in turn, one an attempt. */
  urls: readonly string[];
  protocol: TopicProtocol;
  /** A parsed JSON message. */
  onMessage: (m: unknown) => void;
  /** Open and subscribed. */
  onUp: () => void;
  /** An open connection was lost, or an attempt failed. Not called for a close that was asked for. */
  onDown: () => void;
  log?: (s: string) => void;
  WebSocketImpl?: typeof WebSocket;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  now?: () => number;
};

export function createTopicSocket(d: TopicSocketDeps): TopicSocket {
  const Impl = (d.WebSocketImpl ?? globalThis.WebSocket) as unknown as new (url: string) => SocketLike;
  const setTimer = d.setTimer ?? setTimeout, clearTimer = d.clearTimer ?? clearTimeout, now = d.now ?? Date.now;
  type Timer = ReturnType<typeof setTimeout>;
  let wanted = new Set<string>();
  let sent = new Set<string>();
  let ws: SocketLike | null = null;
  let openedAt: number | null = null;
  let heardAt = 0;
  let attempt = 0;
  let retryTimer: Timer | undefined, sendTimer: Timer | undefined, checkTimer: Timer | undefined;

  function send(op: (topics: readonly string[]) => string, topics: readonly string[]): void {
    for (let i = 0; i < topics.length; i += MAX_TOPICS) ws?.send(op(topics.slice(i, i + MAX_TOPICS)));
  }

  function flush(): void {
    sendTimer = undefined;
    if (ws === null || openedAt === null) return;
    send(d.protocol.unsubscribe, [...sent].filter(t => !wanted.has(t)));
    send(d.protocol.subscribe, [...wanted].filter(t => !sent.has(t)));
    sent = new Set(wanted);
  }

  /** Lets go of the socket: nothing it still says is heard. */
  function release(): void {
    const socket = ws;
    ws = null;
    openedAt = null;
    sent = new Set();
    clearTimer(checkTimer);
    clearTimer(sendTimer);
    checkTimer = sendTimer = undefined;
    if (socket === null) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.onerror = () => {};
    try { socket.close(); } catch { /* already gone */ }
  }

  function lost(why: string): void {
    if (openedAt !== null && now() - openedAt >= STABLE_MS) attempt = 0;
    release();
    const ms = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    attempt++;
    d.log?.(`${d.name} stream: ${why}; trying again in ${ms / 1000} s`);
    retryTimer = setTimer(connect, ms);
    d.onDown();
  }

  function check(): void {
    checkTimer = undefined;
    if (ws === null) return;
    const quiet = now() - heardAt;
    if (quiet >= DEAD_AFTER_MS) return lost(openedAt === null ? 'no answer' : 'went silent');
    if (openedAt !== null && quiet >= PING_AFTER_MS) ws.send(d.protocol.ping);
    checkTimer = setTimer(check, CHECK_MS);
  }

  function connect(): void {
    retryTimer = undefined;
    if (wanted.size === 0) return;
    let socket: SocketLike;
    try {
      socket = new Impl(d.urls[attempt % d.urls.length]);
    } catch (e) {
      return lost(`could not open (${e instanceof Error ? e.message : String(e)})`);
    }
    ws = socket;
    heardAt = now();
    socket.onopen = () => {
      openedAt = heardAt = now();
      clearTimer(sendTimer);
      flush();
      d.onUp();
    };
    socket.onmessage = (ev) => {
      heardAt = now();
      if (typeof ev.data !== 'string' || ev.data.length > MAX_MESSAGE) return;
      let m: unknown;
      try { m = JSON.parse(ev.data); } catch { return; }   // OKX answers a ping with the bare word pong
      d.onMessage(m);
    };
    socket.onclose = (ev) => lost(`closed (${ev.code})`);
    // A close follows every error, and decides what happens next.
    socket.onerror = () => {};
    checkTimer = setTimer(check, CHECK_MS);
  }

  function close(): void {
    clearTimer(retryTimer);
    retryTimer = undefined;
    attempt = 0;
    release();
  }

  return {
    want(topics) {
      wanted = new Set(topics);
      if (wanted.size === 0) return close();
      if (ws === null) { if (retryTimer === undefined) connect(); } else if (openedAt !== null) sendTimer ??= setTimer(flush, SEND_MS);
    },
    close() {
      wanted = new Set();
      close();
    },
  };
}
