// External AppStatus store scoped per App mount: decouples high-frequency progress ticks
// (`sync.done`, `scan.done`, `backtest.done`, `orderflowLive`, `callsToday`) from root `App` re-renders
// so only `StatusBar` and the currently active progress consumer re-render on ticks.
import { createContext, createElement, useContext, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { AppStatus } from '../shared/ipc';
import { api } from './api';
import { errorText } from './format';

/**
 * Fingerprint of every `AppStatus` field that tabs react to, omitting high-frequency progress counters
 * (`sync.done`, `scan.done`, `backtest.done`, `arthara.done`, `invezgo.done`, `orderflow.done`, `callsToday`, `orderflowLive`).
 */
export function tabStatusKey(s: AppStatus | null): string {
  if (s === null) return 'null';
  return [
    s.provider, s.noticeAccepted ? 1 : 0, s.latestDate ?? '', s.engineVersion,
    s.addonIntraday ? 1 : 0, s.addonServes ? 1 : 0,
    s.live?.date ?? '', s.live?.asOf ?? '', s.live?.count ?? '',
    s.sync.running ? 1 : 0, s.scan.running ? 1 : 0, s.backtest.running ? 1 : 0,
    s.intradayScan.running ? 1 : 0, s.intradayScan.tf ?? '',
    s.lastRun?.status ?? '', s.lastRun?.finished ?? '',
    s.license.state, s.license.paidUntil ?? '', s.proResearch ? 1 : 0,
    s.flow.enabled ? 1 : 0, s.flow.stored, s.flow.wanted, s.flow.through ?? '', s.flow.lastAttempt?.at ?? '',
    s.arthara.running ? 1 : 0, s.arthara.flowVersion, s.arthara.lastAttempt?.at ?? '',
    s.extraSource,
    s.invezgo.running ? 1 : 0, s.invezgo.lastAttempt?.at ?? '',
    s.orderflow.running ? 1 : 0, s.orderflow.version, s.orderflow.lastAttempt?.at ?? '',
    s.update.state,
  ].join('|');
}

function shellStatusKey(s: AppStatus | null): string {
  if (s === null) return 'null';
  return `${tabStatusKey(s)}|${s.banner?.kind ?? ''}|${s.banner?.text ?? ''}`;
}

type Listener = () => void;

export type StatusStore = {
  getRaw(): AppStatus | null;
  getTab(): AppStatus | null;
  getShell(): AppStatus | null;
  getError(): string | null;
  getOrderflowLive(): number;
  subscribeRaw(cb: Listener): () => void;
  subscribeTab(cb: Listener): () => void;
  subscribeShell(cb: Listener): () => void;
  subscribeError(cb: Listener): () => void;
  subscribeOrderflowLive(cb: Listener): () => void;
  push(s: AppStatus): void;
  pushError(err: string): void;
};

function createStatusStore(): StatusStore {
  let raw: AppStatus | null = null;
  let tab: AppStatus | null = null;
  let tabKey = 'null';
  let shell: AppStatus | null = null;
  let shellKey = 'null';
  let error: string | null = null;
  let orderflowLive = 0;

  const rawListeners = new Set<Listener>();
  const tabListeners = new Set<Listener>();
  const shellListeners = new Set<Listener>();
  const errorListeners = new Set<Listener>();
  const ofLiveListeners = new Set<Listener>();

  const emit = (set: Set<Listener>): void => { for (const fn of set) fn(); };
  const sub = (set: Set<Listener>) => (cb: Listener): (() => void) => {
    set.add(cb);
    return () => { set.delete(cb); };
  };

  return {
    getRaw: () => raw,
    getTab: () => tab,
    getShell: () => shell,
    getError: () => error,
    getOrderflowLive: () => orderflowLive,
    subscribeRaw: sub(rawListeners),
    subscribeTab: sub(tabListeners),
    subscribeShell: sub(shellListeners),
    subscribeError: sub(errorListeners),
    subscribeOrderflowLive: sub(ofLiveListeners),
    push(s: AppStatus): void {
      raw = s;
      if (error !== null) {
        error = null;
        emit(errorListeners);
      }
      const nextTabKey = tabStatusKey(s);
      if (nextTabKey !== tabKey) {
        tabKey = nextTabKey;
        tab = s;
        emit(tabListeners);
      }
      const nextShellKey = shellStatusKey(s);
      if (nextShellKey !== shellKey) {
        shellKey = nextShellKey;
        shell = s;
        emit(shellListeners);
      }
      const nextOfLive = s.orderflowLive ?? 0;
      if (nextOfLive !== orderflowLive) {
        orderflowLive = nextOfLive;
        emit(ofLiveListeners);
      }
      emit(rawListeners);
    },
    pushError(err: string): void {
      if (error === err) return;
      error = err;
      emit(errorListeners);
    },
  };
}

const StatusStoreContext = createContext<StatusStore | null>(null);
const noopSub = (): (() => void) => () => {};

export function StatusStoreProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<StatusStore | null>(null);
  if (storeRef.current === null) storeRef.current = createStatusStore();
  const store = storeRef.current;

  useEffect(() => {
    let live = true;
    const off = api.onStatus(s => { if (live) store.push(s); });
    api.getStatus().then(
      s => { if (live) store.push(s); },
      e => { if (live) store.pushError(errorText(e)); },
    );
    return () => { live = false; off(); };
  }, [store]);

  return createElement(StatusStoreContext.Provider, { value: store }, children);
}

/** Subscribes only to structural `AppStatus` changes (ignoring high-frequency progress counters and `orderflowLive`). */
export function useShellStatus(): AppStatus | null {
  const store = useContext(StatusStoreContext);
  const snap = () => store?.getShell() ?? null;
  return useSyncExternalStore(store ? store.subscribeShell : noopSub, snap, snap);
}

/** Referentially stable `AppStatus` for tabs across progress ticks. */
export function useTabStatus(): AppStatus | null {
  const store = useContext(StatusStoreContext);
  const snap = () => store?.getTab() ?? null;
  return useSyncExternalStore(store ? store.subscribeTab : noopSub, snap, snap);
}

/** Status load error string, if `api.getStatus()` rejected. */
export function useStatusError(): string | null {
  const store = useContext(StatusStoreContext);
  const snap = () => store?.getError() ?? null;
  return useSyncExternalStore(store ? store.subscribeError : noopSub, snap, snap);
}

/**
 * Subscribes to every live `AppStatus` tick when `active` is true (e.g., `StatusBar` or a visible progress tab).
 * When `active` is false or outside a `StatusStoreProvider`, returns `fallback` without subscribing to ticks.
 */
export function useLiveStatus(active: boolean, fallback: AppStatus | null): AppStatus | null {
  const store = useContext(StatusStoreContext);
  const sub = active && store ? store.subscribeRaw : noopSub;
  const snap = () => (active && store ? store.getRaw() : fallback);
  return useSyncExternalStore(sub, snap, snap);
}

/** Subscribes solely to `AppStatus.orderflowLive` counter bumps without re-rendering the root App. */
export function useOrderflowLive(fallback = 0): number {
  const store = useContext(StatusStoreContext);
  const snap = () => (store ? store.getOrderflowLive() : fallback);
  return useSyncExternalStore(store ? store.subscribeOrderflowLive : noopSub, snap, snap);
}
