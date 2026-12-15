// The add-on stream's life in the main process: one stream while the add-on serves data, subscribed to what the open chart needs
// (`focusSubs`), to the tickers of open paper positions and orders (`watchSubs`), to the watchlist's order books (`bookSubs`) and to
// the closing snapshot's extra subscriptions, which merge after it. Its frames go to the feed (the live store
// and the live order flow) and to every listener `onFrames` added. After the relay ends it (plan ended, device limit) it stays off
// until serving stops and starts again, as after a renewal.
import type { LiveFocus } from '../../shared/ipc';
import type { ArtharaFeed, ArtharaFrame } from './map';
import { bookSubs, focusSubs, watchSubs, type AddonEnd, type AddonStream, type Sub } from './stream';

export type AddonStreamController = {
  /** Starts the stream when the add-on serves, and stops it when it no longer does. */
  sync(): void;
  /** Stops the stream; a later `sync` starts it again. */
  stop(): void;
  /** Whether a stream exists (it may still be connecting). */
  running(): boolean;
  /** Whether the stream's socket is open now. */
  connected(): boolean;
  /** Whether the open chart already subscribes `done` for the ticker. */
  focusDone(code: string): boolean;
  setFocus(f: LiveFocus): void;
  /** The tickers of open paper positions and orders, whose price streams whether or not a chart shows them. */
  setWatch(codes: readonly string[]): void;
  /** The watchlist, whose prices and order books stream whether or not a chart shows them. */
  setBooks(codes: readonly string[]): void;
  /** The closing snapshot's subscriptions. They never take the place of the focus's, which come first. */
  setExtra(subs: Sub[]): void;
  /** Adds a listener for every frame; returns its removal. */
  onFrames(l: (f: ArtharaFrame) => void): () => void;
};

export function createAddonStreamController(d: {
  serves: () => boolean;
  /** `createAddonStream` with the relay's URL and the licence token. */
  open: (h: { onFrame: (f: ArtharaFrame) => void; onEnd: (code: AddonEnd) => void; onOpen: () => void }) => AddonStream;
  /** Takes only the focused and watched tickers: the snapshot's other tickers reach its listener alone. */
  feed: ArtharaFeed;
  /** Clears the live store's add-on data: of these tickers, or all of it. */
  clearStore: (codes?: string[]) => void;
  /** Called before the stream goes: with it gone nothing more would come to fill the live order flow, so it is stored. */
  beforeStop: () => void;
  /** The relay ended the stream; Settings then shows Renew or the licence state. */
  onEnded: () => void;
  /**
   * These tickers' trades were subscribed anew (all of them, without `codes`: a socket opened), so their next trades frame repeats
   * the latest trades: the live order flow counts it as a replay (`LiveOrderflow.expectReplay`).
   */
  replay?: (codes?: readonly string[]) => void;
  log?: (s: string) => void;
}): AddonStreamController {
  let stream: AddonStream | null = null;
  let ended = false;
  let focus: LiveFocus = { code: null, tf: 'D', bookCode: null };
  let watch: readonly string[] = [];
  let books: readonly string[] = [];
  let extra: Sub[] = [];
  const listeners = new Set<(f: ArtharaFrame) => void>();

  /** Subscribes to what is wanted now, and drops the add-on's data for tickers none of them names so it never shadows the bridge's. */
  function apply(): void {
    const subs = [...focusSubs(focus), ...watchSubs(watch, focus), ...bookSubs(books)];
    // The focus first: the stream keeps the first 200 tickers of a channel.
    stream?.want([...subs, ...extra]);
    const dropped = d.feed.keep(subs.map(x => x.ticker), subs.filter(x => x.channel === 'book').map(x => x.ticker));
    // With the stream off the store holds no add-on data (stop cleared it).
    if (dropped.length > 0 && stream !== null) d.clearStore(dropped);
  }

  function frame(f: ArtharaFrame): void {
    d.feed.frame(f);
    for (const l of [...listeners]) {
      try {
        l(f);
      } catch (e) {
        d.log?.(`an add-on frame listener failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  function stop(): void {
    d.beforeStop();
    if (stream === null) return;
    stream.close();
    stream = null;
    d.feed.reset();
    d.clearStore();
  }

  return {
    sync() {
      if (!d.serves()) {
        ended = false;
        stop();
        return;
      }
      if (stream !== null || ended) return;
      stream = d.open({
        onFrame: frame,
        onEnd: () => {
          ended = true;
          stop();
          d.onEnded();
        },
        onOpen: () => d.replay?.(),
      });
      apply();
    },
    stop,
    running: () => stream !== null,
    connected: () => stream?.connected() ?? false,
    focusDone(code) {
      const c = code.toUpperCase();
      return focusSubs(focus).some(s => s.channel === 'done' && s.ticker === c);
    },
    setFocus(f) {
      const trades = (x: LiveFocus): string[] => focusSubs(x).filter(s => s.channel === 'trades').map(s => s.ticker);
      const before = new Set(trades(focus));
      focus = f;
      apply();
      const added = trades(f).filter(t => !before.has(t));
      if (added.length > 0) d.replay?.(added);
    },
    setWatch(codes) {
      watch = [...codes];
      apply();
    },
    setBooks(codes) {
      books = [...codes];
      apply();
    },
    setExtra(subs) {
      extra = subs;
      apply();
    },
    onFrames(l) {
      // A wrapper of its own, so one function added twice is removed once each.
      const own = (f: ArtharaFrame): void => l(f);
      listeners.add(own);
      return () => { listeners.delete(own); };
    },
  };
}
