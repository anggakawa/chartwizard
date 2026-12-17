// Hook driving interactive Bar Replay on the active chart pane, wired to PaperController's sandboxed replay wallet.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChartPayload, ChartTf, ReplaySessionRecord, ReplaySessionSummaryRow } from '../../shared/ipc';
import type { PatternHit } from '../../shared/types';
import { currencyForCode, type PaperState } from '../../shared/paper';
import { updateTradeJournal as updateTradeJournalEngine } from '../../shared/paper-engine';
import { tagBreakdown } from '../../shared/paper-stats';
import { paperCurrencyOf } from '../../shared/paper-sizing';
import { api } from '../api';
import {
  buildReplaySummary, clampCutIndex, defaultReplaySessionName, findBarIndexAtOrBefore, makeEquityPoint,
  resolveReplayBarIndex, type ReplayEquityPoint, type ReplaySessionSummary, type ReplaySpeed,
} from './replay';
import { popRewind, pushRewind, type ReplaySnapshot } from './replay-history';
import type { PaperController } from './usePaperTrading';

export type ReplayPhase = 'off' | 'picking' | 'ready';

export type BarReplayController = {
  phase: ReplayPhase;
  pane: number;
  cutIdx: number;
  totalBars: number;
  playing: boolean;
  speed: ReplaySpeed;
  hidePatterns: boolean;
  hideSymbol: boolean;
  summary: ReplaySessionSummary | null;
  sessionId: string | null;
  sessionName: string;
  canRewind: boolean;
  replayHits: readonly PatternHit[];
  equityCurve: readonly ReplayEquityPoint[];
  savedSessions: readonly ReplaySessionSummaryRow[];
  enterPicking(): void;
  pickBar(logical: number): void;
  stepForward(): void;
  stepBack(): void;
  jumpToDate(ymd: number): void;
  togglePlay(): void;
  setSpeed(s: ReplaySpeed): void;
  setHidePatterns(on: boolean): void;
  setHideSymbol(on: boolean): void;
  setSessionName(name: string): void;
  refreshSessions(): Promise<void>;
  resumeSession(id: string): Promise<void>;
  deleteSession(id: string): Promise<void>;
  updateSummaryTradeJournal(tradeId: string, patch: { tags?: string[]; note?: string }): Promise<void>;
  exitReplay(): void;
  dismissSummary(): void;
};

const REWIND_HOLD_MS = 80;
const CACHE_MAX = 64;
const AUTOSAVE_DEBOUNCE_MS = 600;

export type BarReplayOptions = {
  /** Opens another ticker/timeframe when resuming a session saved on a different chart. */
  onOpenTicker?: (code: string, tf: ChartTf) => void;
  /** Changing engine settings invalidates cached zero-lookahead scans. */
  engineVersion?: string | number | null;
};

const nextSessionId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

function peakOfCurve(curve: readonly ReplayEquityPoint[], state: PaperState, code: string): number {
  const currency = paperCurrencyOf(code.toUpperCase());
  const start = state.accounts[currency]?.startingBalance ?? 0;
  let peak = Number.isFinite(start) && start > 0 ? start : 0;
  for (const pt of curve) {
    if (Number.isFinite(pt.equity) && pt.equity > peak) peak = pt.equity;
  }
  return peak;
}

export function useBarReplay(
  activePaneIdx: number,
  activePayload: ChartPayload | null,
  paper: PaperController,
  options?: BarReplayOptions,
): BarReplayController {
  const [phase, setPhaseState] = useState<ReplayPhase>('off');
  const [pane, setPane] = useState(0);
  const [cutIdx, setCutIdxState] = useState(0);
  const [startIdx, setStartIdxState] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<ReplaySpeed>(1);
  const [hidePatterns, setHidePatternsState] = useState(false);
  const [hideSymbol, setHideSymbolState] = useState(false);
  const [summary, setSummary] = useState<ReplaySessionSummary | null>(null);
  const [sessionId, setSessionIdState] = useState<string | null>(null);
  const [sessionName, setSessionNameState] = useState('');
  const [equityCurve, setEquityCurveState] = useState<ReplayEquityPoint[]>([]);
  const [replayHits, setReplayHits] = useState<PatternHit[]>([]);
  const [canRewind, setCanRewind] = useState(false);
  const [savedSessions, setSavedSessions] = useState<ReplaySessionSummaryRow[]>([]);

  const phaseRef = useRef<ReplayPhase>('off');
  const payloadRef = useRef(activePayload);
  payloadRef.current = activePayload;
  const paperRef = useRef(paper);
  paperRef.current = paper;
  const activePaneRef = useRef(activePaneIdx);
  activePaneRef.current = activePaneIdx;
  const cutRef = useRef(cutIdx);
  cutRef.current = cutIdx;
  const startRef = useRef(startIdx);
  startRef.current = startIdx;
  const hidePatternsRef = useRef(hidePatterns);
  hidePatternsRef.current = hidePatterns;
  const hideSymbolRef = useRef(hideSymbol);
  hideSymbolRef.current = hideSymbol;
  const sessionIdRef = useRef<string | null>(sessionId);
  sessionIdRef.current = sessionId;
  const sessionNameRef = useRef(sessionName);
  sessionNameRef.current = sessionName;
  const equityRef = useRef<ReplayEquityPoint[]>(equityCurve);
  equityRef.current = equityCurve;
  const historyRef = useRef<ReplaySnapshot[]>([]);
  const peakRef = useRef(0);
  const sessionCreatedRef = useRef(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cacheRef = useRef(new Map<number, PatternHit[]>());
  const cacheKeyRef = useRef('');
  const prevScanCutRef = useRef(-1);
  const hasSavedRef = useRef(false);
  const pendingResumeRef = useRef<{ rec: ReplaySessionRecord; fromKey: string | null } | null>(null);
  // Track which ticker+tf+adjusted replay started on so switching exits cleanly, and the payload it belongs to
  // (so a ticker-switch flush saves the old session instead of the newly-loaded ticker).
  const originKey = useRef<string | null>(null);
  const originPayloadRef = useRef<ChartPayload | null>(null);
  const onOpenTickerRef = useRef(options?.onOpenTicker);
  onOpenTickerRef.current = options?.onOpenTicker;
  const engineVersion = options?.engineVersion ?? null;

  const setPhase = useCallback((next: ReplayPhase) => {
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const setHidePatterns = useCallback((on: boolean) => {
    hidePatternsRef.current = on;
    setHidePatternsState(on);
  }, []);

  const setHideSymbol = useCallback((on: boolean) => {
    hideSymbolRef.current = on;
    setHideSymbolState(on);
  }, []);

  const setSessionName = useCallback((name: string) => {
    sessionNameRef.current = name;
    setSessionNameState(name);
  }, []);

  const applyEquity = useCallback((curve: ReplayEquityPoint[]) => {
    equityRef.current = curve;
    setEquityCurveState(curve);
  }, []);

  /** Refreshes the tail equity-curve point at `cutRef` so manual orders/closes on the current bar show up immediately. */
  const syncTailEquity = useCallback((state: PaperState): ReplayEquityPoint[] => {
    const pl = originPayloadRef.current ?? payloadRef.current;
    if (!pl || pl.bars.length === 0) return equityRef.current;
    const cut = Math.max(0, Math.min(pl.bars.length - 1, cutRef.current));
    const start = Math.max(0, Math.min(pl.bars.length - 1, startRef.current));
    const curBar = pl.bars[cut];
    const startBar = pl.bars[start];
    const prevCurve = equityRef.current;
    const baseCurve = prevCurve.length > 0 && prevCurve[prevCurve.length - 1].t === curBar.t
      ? prevCurve.slice(0, -1)
      : prevCurve;
    const prevPeak = peakOfCurve(baseCurve, state, pl.code);
    const eq = makeEquityPoint(state, pl.code, startBar, curBar, prevPeak);
    const next = [...baseCurve, eq.point];
    peakRef.current = eq.peak;
    applyEquity(next);
    return next;
  }, [applyEquity]);

  /** Builds the current session record synchronously from the latest refs. */
  const buildRecord = useCallback((): ReplaySessionRecord | null => {
    const pl = originPayloadRef.current ?? payloadRef.current;
    const sid = sessionIdRef.current;
    if (phaseRef.current !== 'ready' || !pl || !sid || pl.bars.length === 0) return null;
    const state = paperRef.current.getReplayState() ?? paperRef.current.state;
    const cut = Math.max(0, Math.min(pl.bars.length - 1, cutRef.current));
    const start = Math.max(0, Math.min(pl.bars.length - 1, startRef.current));
    const currency = currencyForCode(pl.code);
    const account = state.accounts[currency];
    const curve = syncTailEquity(state);
    return {
      id: sid,
      name: sessionNameRef.current || defaultReplaySessionName(pl.code, pl.tf, pl.bars[start].t),
      code: pl.code,
      tf: pl.tf,
      adjusted: pl.adjusted,
      startTime: pl.bars[start].t,
      cutTime: pl.bars[cut].t,
      barsPlayed: Math.max(0, cut - start),
      hidePatterns: hidePatternsRef.current,
      hideSymbol: hideSymbolRef.current,
      idxLongOnly: account?.idxLongOnly ?? (currency === 'IDR'),
      respectLimits: account?.respectLimits ?? (currency === 'IDR'),
      state,
      equityCurve: [...curve],
      createdAt: sessionCreatedRef.current || Date.now(),
      updatedAt: Date.now(),
    };
  }, [syncTailEquity]);

  const refreshSessions = useCallback(async () => {
    try {
      const rows = await api.paperListReplaySessions();
      setSavedSessions(rows);
    } catch {
      // ignore transient IPC failures
    }
  }, []);

  const saveNow = useCallback(async (): Promise<void> => {
    if (saveTimerRef.current !== null) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const rec = buildRecord();
    if (!rec) return;
    const hasActivity = rec.barsPlayed > 0 || rec.state.trades.length > 0
      || rec.state.positions.length > 0 || rec.state.orders.length > 0;
    if (!hasActivity && !hasSavedRef.current) return;
    try {
      await api.paperSaveReplaySession(rec);
      hasSavedRef.current = true;
    } catch {
      return;
    }
    await refreshSessions();
  }, [buildRecord, refreshSessions]);

  const finishReplay = useCallback((showSummaryIfActive: boolean) => {
    const wasReady = phaseRef.current === 'ready';
    const pl = originPayloadRef.current ?? payloadRef.current;
    const sid = sessionIdRef.current;
    const sIdx = startRef.current;
    const cIdx = cutRef.current;
    let curve = equityRef.current;
    if (wasReady) {
      const curState = paperRef.current.getReplayState() ?? paperRef.current.state;
      curve = syncTailEquity(curState);
      void saveNow();
    }
    setPlaying(false);
    setPhase('off');
    originKey.current = null;
    originPayloadRef.current = null;
    // A cross-ticker resume in progress switches the chart (possibly through a null loading payload) while this hook is
    // still in `picking`; keep the pending record so it can be applied once the new ticker's payload arrives.
    const pending = pendingResumeRef.current;
    const active = payloadRef.current;
    if (!pending || (active !== null && (active.code !== pending.rec.code || active.tf !== pending.rec.tf))) {
      pendingResumeRef.current = null;
    }
    if (!wasReady) {
      historyRef.current = [];
      setCanRewind(false);
      return;
    }
    const finalState = paperRef.current.endReplayWallet();
    historyRef.current = [];
    setCanRewind(false);
    setReplayHits([]);
    hasSavedRef.current = false;
    sessionIdRef.current = null;
    setSessionIdState(null);
    sessionNameRef.current = '';
    setSessionNameState('');
    if (showSummaryIfActive && pl && pl.bars.length > 0) {
      const sBar = pl.bars[Math.max(0, Math.min(pl.bars.length - 1, sIdx))];
      const eBar = pl.bars[Math.max(0, Math.min(pl.bars.length - 1, cIdx))];
      const played = Math.max(0, cIdx - sIdx);
      if (finalState.trades.length > 0 || finalState.positions.length > 0 || played > 0) {
        setSummary(buildReplaySummary(finalState, pl.code, sBar, eBar, played, curve, sid));
      }
    }
    applyEquity([]);
    peakRef.current = 0;
  }, [saveNow, setPhase, applyEquity, syncTailEquity]);

  const currentKey = activePayload ? `${activePayload.code}|${activePayload.tf}|${activePayload.adjusted ? 1 : 0}` : null;

  // If the user switches ticker/timeframe while in Replay, exit cleanly.
  useEffect(() => {
    if (phase !== 'off' && originKey.current !== null && currentKey !== originKey.current) {
      finishReplay(false);
    }
  }, [phase, currentKey, finishReplay]);

  const enterPicking = useCallback(() => {
    const pl = payloadRef.current;
    if (!pl || pl.bars.length < 3) return;
    if (phaseRef.current === 'ready') {
      void saveNow();
      paperRef.current.endReplayWallet();
      historyRef.current = [];
      setCanRewind(false);
      sessionIdRef.current = null;
      setSessionIdState(null);
      sessionNameRef.current = '';
      setSessionNameState('');
      applyEquity([]);
      peakRef.current = 0;
    }
    setPlaying(false);
    pendingResumeRef.current = null;
    setPane(activePaneRef.current);
    originKey.current = `${pl.code}|${pl.tf}|${pl.adjusted ? 1 : 0}`;
    originPayloadRef.current = pl;
    hasSavedRef.current = false;
    setReplayHits([]);
    setPhase('picking');
    void refreshSessions();
  }, [saveNow, refreshSessions, setPhase, applyEquity]);

  const pickBar = useCallback((logical: number) => {
    const pl = payloadRef.current;
    if (!pl || pl.bars.length < 2) return;
    const idx = clampCutIndex(logical, pl.bars.length);
    startRef.current = idx;
    cutRef.current = idx;
    setStartIdxState(idx);
    setCutIdxState(idx);
    setPlaying(false);
    originKey.current = `${pl.code}|${pl.tf}|${pl.adjusted ? 1 : 0}`;
    originPayloadRef.current = pl;
    hasSavedRef.current = false;
    const id = nextSessionId();
    const name = defaultReplaySessionName(pl.code, pl.tf, pl.bars[idx].t);
    sessionIdRef.current = id;
    setSessionIdState(id);
    sessionNameRef.current = name;
    setSessionNameState(name);
    sessionCreatedRef.current = Date.now();
    historyRef.current = [];
    setCanRewind(false);
    paperRef.current.startReplayWallet();
    paperRef.current.setEnabled(true);
    const state = paperRef.current.getReplayState() ?? paperRef.current.state;
    const startBar = pl.bars[idx];
    const eq = makeEquityPoint(state, pl.code, startBar, startBar, 0);
    applyEquity([eq.point]);
    peakRef.current = eq.peak;
    setReplayHits([]);
    setPane(activePaneRef.current);
    setPhase('ready');
  }, [applyEquity, setPhase]);

  const stepForward = useCallback(() => {
    const pl = payloadRef.current;
    if (!pl || phaseRef.current !== 'ready') return;
    const next = cutRef.current + 1;
    if (next >= pl.bars.length) {
      setPlaying(false);
      return;
    }
    const curState = paperRef.current.getReplayState() ?? paperRef.current.state;
    historyRef.current = pushRewind(historyRef.current, {
      cutIdx: cutRef.current,
      paperState: curState,
      equityLen: equityRef.current.length,
    });
    setCanRewind(true);
    cutRef.current = next;
    setCutIdxState(next);
    const bar = pl.bars[next];
    const prevClose = next > 0 ? pl.bars[next - 1].c : null;
    paperRef.current.evaluateReplayBar(pl.code, bar, prevClose, hideSymbolRef.current);
    const state = paperRef.current.getReplayState() ?? paperRef.current.state;
    const startBar = pl.bars[Math.max(0, Math.min(pl.bars.length - 1, startRef.current))];
    const eq = makeEquityPoint(state, pl.code, startBar, bar, peakRef.current);
    applyEquity([...equityRef.current, eq.point]);
    peakRef.current = eq.peak;
    if (next >= pl.bars.length - 1) setPlaying(false);
  }, [applyEquity]);

  const stepBack = useCallback(() => {
    if (phaseRef.current !== 'ready') return;
    const { stack, snap } = popRewind(historyRef.current);
    if (snap === null) return;
    setPlaying(false);
    historyRef.current = stack;
    setCanRewind(stack.length > 0);
    cutRef.current = snap.cutIdx;
    setCutIdxState(snap.cutIdx);
    paperRef.current.restoreReplayWallet(snap.paperState);
    const trimmed = equityRef.current.slice(0, Math.max(0, snap.equityLen));
    applyEquity(trimmed);
    const pl = payloadRef.current;
    peakRef.current = pl ? peakOfCurve(trimmed, snap.paperState, pl.code) : 0;
  }, [applyEquity]);

  const jumpToDate = useCallback((ymd: number) => {
    if (!Number.isFinite(ymd)) return;
    const pl = payloadRef.current;
    if (!pl || pl.bars.length < 2) return;
    if (phaseRef.current === 'ready') void saveNow();
    const idx = findBarIndexAtOrBefore(pl.bars, ymd);
    pickBar(idx);
  }, [pickBar, saveNow]);

  const togglePlay = useCallback(() => {
    const pl = payloadRef.current;
    if (!pl || phaseRef.current !== 'ready') return;
    if (cutRef.current >= pl.bars.length - 1) return;
    setPlaying(p => !p);
  }, []);

  // Playback timer when playing.
  useEffect(() => {
    if (!playing || phase !== 'ready') return;
    const ms = Math.round(1000 / speed);
    const id = setInterval(stepForward, ms);
    return () => clearInterval(id);
  }, [playing, phase, speed, stepForward]);

  // Keyboard shortcuts during Replay: Space (play/pause), ArrowRight (step), ArrowLeft (rewind), Esc (cancel/pause).
  useEffect(() => {
    if (phase === 'off') return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === 'Escape') {
        if (phase === 'picking') {
          e.preventDefault();
          pendingResumeRef.current = null;
          finishReplay(false);
        } else if (playing) {
          e.preventDefault();
          setPlaying(false);
        }
      } else if (phase === 'ready' && e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (phase === 'ready' && e.key === 'ArrowRight') {
        e.preventDefault();
        setPlaying(false);
        stepForward();
      } else if (phase === 'ready' && e.key === 'ArrowLeft') {
        e.preventDefault();
        setPlaying(false);
        stepBack();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, playing, finishReplay, togglePlay, stepForward, stepBack]);

  // Debounced 600 ms auto-save while a replay session is active and has activity.
  useEffect(() => {
    if (phase !== 'ready' || sessionId === null) return;
    if (saveTimerRef.current !== null) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void saveNow();
    }, AUTOSAVE_DEBOUNCE_MS);
    return () => {
      if (saveTimerRef.current !== null) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [phase, sessionId, sessionName, cutIdx, paper.state, equityCurve, hidePatterns, hideSymbol, saveNow]);

  // Zero-lookahead pattern scan over bars.slice(0, cutIdx + 1) with a 64-entry LRU cache keyed by cutIdx.
  useEffect(() => {
    if (phase !== 'ready' || hidePatterns) {
      setReplayHits([]);
      return;
    }
    const pl = originPayloadRef.current ?? activePayload;
    if (!pl || pl.bars.length === 0) return;
    const scope = `${pl.code}|${pl.tf}|${pl.adjusted ? 1 : 0}|${engineVersion ?? ''}`;
    if (scope !== cacheKeyRef.current) {
      cacheKeyRef.current = scope;
      cacheRef.current.clear();
      prevScanCutRef.current = -1;
      setReplayHits([]);
    }
    const prevCut = prevScanCutRef.current;
    prevScanCutRef.current = cutIdx;
    const cached = cacheRef.current.get(cutIdx);
    if (cached !== undefined) {
      cacheRef.current.delete(cutIdx);
      cacheRef.current.set(cutIdx, cached);
      setReplayHits(cached);
      return;
    }
    if (prevCut >= 0 && cutIdx < prevCut) setReplayHits([]);
    const bars = pl.bars.slice(0, cutIdx + 1);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const run = () => {
      api.scanReplayBars(bars).then(hits => {
        if (cancelled) return;
        const cache = cacheRef.current;
        cache.delete(cutIdx);
        cache.set(cutIdx, hits);
        if (cache.size > CACHE_MAX) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        setReplayHits(hits);
      }, () => {
        // Keep the previous bar's hits (or []) while a scan fails/in flight — never payload.hits.
      });
    };
    if (playing) timer = setTimeout(run, REWIND_HOLD_MS);
    else run();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [phase, hidePatterns, cutIdx, activePayload, engineVersion, playing]);

  const applyResumeRecord = useCallback((record: ReplaySessionRecord, pl: ChartPayload) => {
    if (pl.bars.length === 0) return;
    const start = Math.max(0, Math.min(pl.bars.length - 1, resolveReplayBarIndex(pl.bars, record.startTime)));
    const cut = Math.max(0, Math.min(pl.bars.length - 1, resolveReplayBarIndex(pl.bars, record.cutTime)));
    const currency = currencyForCode(pl.code);
    const baseAccount = record.state.accounts[currency];
    const state: PaperState = {
      ...record.state,
      accounts: {
        ...record.state.accounts,
        [currency]: {
          ...baseAccount,
          idxLongOnly: record.idxLongOnly,
          respectLimits: record.respectLimits,
        },
      },
    };
    startRef.current = start;
    cutRef.current = cut;
    setStartIdxState(start);
    setCutIdxState(cut);
    originKey.current = `${pl.code}|${pl.tf}|${pl.adjusted ? 1 : 0}`;
    originPayloadRef.current = pl;
    hasSavedRef.current = true;
    sessionIdRef.current = record.id;
    setSessionIdState(record.id);
    sessionNameRef.current = record.name;
    setSessionNameState(record.name);
    sessionCreatedRef.current = record.createdAt || Date.now();
    hidePatternsRef.current = record.hidePatterns;
    setHidePatternsState(record.hidePatterns);
    hideSymbolRef.current = record.hideSymbol;
    setHideSymbolState(record.hideSymbol);
    const curve = Array.isArray(record.equityCurve) ? [...record.equityCurve] : [];
    applyEquity(curve);
    peakRef.current = peakOfCurve(curve, state, pl.code);
    historyRef.current = [];
    setCanRewind(false);
    paperRef.current.restoreReplayWallet(state);
    paperRef.current.setEnabled(true);
    setReplayHits([]);
    setPlaying(false);
    setPane(activePaneRef.current);
    setPhase('ready');
  }, [applyEquity, setPhase]);

  // Applies a cross-ticker/timeframe resume once its chart payload loads; clears stale pending resume if user navigates elsewhere.
  useEffect(() => {
    const pending = pendingResumeRef.current;
    if (!pending || !activePayload) return;
    const activeKey = `${activePayload.code}|${activePayload.tf}`;
    if (activePayload.code === pending.rec.code && activePayload.tf === pending.rec.tf) {
      pendingResumeRef.current = null;
      applyResumeRecord(pending.rec, activePayload);
    } else if (pending.fromKey !== null && activeKey !== pending.fromKey) {
      pendingResumeRef.current = null;
    }
  }, [activePayload, applyResumeRecord]);

  const resumeSession = useCallback(async (id: string) => {
    if (typeof id !== 'string' || id.trim() === '') return;
    let rec: ReplaySessionRecord | null;
    try {
      rec = await api.paperLoadReplaySession(id.trim());
    } catch {
      return;
    }
    if (!rec) return;
    const pl = payloadRef.current;
    if (pl && pl.code === rec.code && pl.tf === rec.tf) {
      if (phaseRef.current === 'ready') void saveNow();
      applyResumeRecord(rec, pl);
      return;
    }
    const fromKey = pl ? `${pl.code}|${pl.tf}` : null;
    if (phaseRef.current === 'ready') finishReplay(false);
    pendingResumeRef.current = { rec, fromKey };
    onOpenTickerRef.current?.(rec.code, rec.tf);
  }, [applyResumeRecord, finishReplay, saveNow]);

  const updateSummaryTradeJournal = useCallback(async (tradeId: string, patch: { tags?: string[]; note?: string }) => {
    let targetSid: string | null = null;
    setSummary(prev => {
      if (!prev) return prev;
      targetSid = prev.sessionId ?? null;
      const nextTrades = prev.trades.map(t => (t.id === tradeId
        ? {
          ...t,
          ...(patch.tags !== undefined ? { tags: [...patch.tags] } : {}),
          ...(patch.note !== undefined ? { note: patch.note } : {}),
        }
        : t));
      return { ...prev, trades: nextTrades, tagStats: tagBreakdown(nextTrades) };
    });
    if (!targetSid) return;
    try {
      const rec = await api.paperLoadReplaySession(targetSid);
      if (!rec) return;
      const nextState = updateTradeJournalEngine(rec.state, tradeId, patch);
      await api.paperSaveReplaySession({ ...rec, state: nextState, updatedAt: Date.now() });
      await refreshSessions();
    } catch {
      // ignore transient IPC failures
    }
  }, [refreshSessions]);

  const deleteSession = useCallback(async (id: string) => {
    try {
      await api.paperDeleteReplaySession(id);
    } catch {
      return;
    }
    if (sessionIdRef.current === id) {
      sessionIdRef.current = null;
      setSessionIdState(null);
    }
    await refreshSessions();
  }, [refreshSessions]);

  return {
    phase,
    pane,
    cutIdx,
    totalBars: activePayload?.bars.length ?? 0,
    playing,
    speed,
    hidePatterns,
    hideSymbol,
    summary,
    sessionId,
    sessionName,
    canRewind,
    replayHits,
    equityCurve,
    savedSessions,
    enterPicking,
    pickBar,
    stepForward,
    stepBack,
    jumpToDate,
    togglePlay,
    setSpeed,
    setHidePatterns,
    setHideSymbol,
    setSessionName,
    refreshSessions,
    resumeSession,
    deleteSession,
    updateSummaryTradeJournal,
    exitReplay: useCallback(() => {
      pendingResumeRef.current = null;
      finishReplay(true);
    }, [finishReplay]),
    dismissSummary: useCallback(() => setSummary(null), []),
  };
}
