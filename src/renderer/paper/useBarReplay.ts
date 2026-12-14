// Hook driving interactive Bar Replay on the active chart pane, wired to PaperController's sandboxed replay wallet.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChartPayload } from '../../shared/ipc';
import { buildReplaySummary, clampCutIndex, type ReplaySessionSummary, type ReplaySpeed } from './replay';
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
  summary: ReplaySessionSummary | null;
  enterPicking(): void;
  pickBar(logical: number): void;
  stepForward(): void;
  togglePlay(): void;
  setSpeed(s: ReplaySpeed): void;
  setHidePatterns(on: boolean): void;
  exitReplay(): void;
  dismissSummary(): void;
};

export function useBarReplay(
  activePaneIdx: number,
  activePayload: ChartPayload | null,
  paper: PaperController,
): BarReplayController {
  const [phase, setPhase] = useState<ReplayPhase>('off');
  const [pane, setPane] = useState(0);
  const [cutIdx, setCutIdx] = useState(0);
  const [startIdx, setStartIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<ReplaySpeed>(1);
  const [hidePatterns, setHidePatterns] = useState(false);
  const [summary, setSummary] = useState<ReplaySessionSummary | null>(null);

  const payloadRef = useRef(activePayload);
  payloadRef.current = activePayload;
  const cutRef = useRef(cutIdx);
  cutRef.current = cutIdx;
  const startRef = useRef(startIdx);
  startRef.current = startIdx;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const paperRef = useRef(paper);
  paperRef.current = paper;

  // Track which ticker+tf replay started on so switching tickers exits cleanly.
  const originKey = useRef<string | null>(null);
  const currentKey = activePayload ? `${activePayload.code}|${activePayload.tf}` : null;

  const finishReplay = useCallback((showSummaryIfActive: boolean) => {
    setPlaying(false);
    const wasReady = phaseRef.current === 'ready';
    const pl = payloadRef.current;
    setPhase('off');
    originKey.current = null;
    if (!wasReady) return;

    const finalState = paperRef.current.endReplayWallet();
    if (showSummaryIfActive && pl && pl.bars.length > 0) {
      const sBar = pl.bars[Math.max(0, Math.min(pl.bars.length - 1, startRef.current))];
      const eBar = pl.bars[Math.max(0, Math.min(pl.bars.length - 1, cutRef.current))];
      const played = Math.max(0, cutRef.current - startRef.current);
      if (finalState.trades.length > 0 || finalState.positions.length > 0 || played > 0) {
        setSummary(buildReplaySummary(finalState, pl.code, sBar, eBar, played));
      }
    }
  }, []);

  // If the user switches ticker/timeframe while in Replay, exit cleanly.
  useEffect(() => {
    if (phase !== 'off' && originKey.current !== null && currentKey !== originKey.current) {
      finishReplay(false);
    }
  }, [phase, currentKey, finishReplay]);

  const enterPicking = useCallback(() => {
    const pl = payloadRef.current;
    if (!pl || pl.bars.length < 3) return;
    setPlaying(false);
    setPane(activePaneIdx);
    originKey.current = `${pl.code}|${pl.tf}`;
    setPhase('picking');
  }, [activePaneIdx]);

  const pickBar = useCallback((logical: number) => {
    const pl = payloadRef.current;
    if (!pl || pl.bars.length < 2) return;
    const idx = clampCutIndex(logical, pl.bars.length);
    setCutIdx(idx);
    setStartIdx(idx);
    setPlaying(false);
    setPhase('ready');
    // Start a fresh sandboxed replay wallet and reveal Paper Trading controls automatically.
    paperRef.current.startReplayWallet();
    paperRef.current.setEnabled(true);
  }, []);

  const stepForward = useCallback(() => {
    const pl = payloadRef.current;
    if (!pl || phaseRef.current !== 'ready') return;
    const next = cutRef.current + 1;
    if (next >= pl.bars.length) {
      setPlaying(false);
      return;
    }
    cutRef.current = next;
    setCutIdx(next);
    const bar = pl.bars[next];
    paperRef.current.evaluateReplayBar(pl.code, bar);
    if (next >= pl.bars.length - 1) setPlaying(false);
  }, []);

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

  // Keyboard shortcuts during Replay: Space (play/pause), ArrowRight (step), Esc (cancel picking / pause).
  useEffect(() => {
    if (phase === 'off') return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === 'Escape') {
        if (phase === 'picking') {
          e.preventDefault();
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
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, playing, finishReplay, togglePlay, stepForward]);

  return {
    phase,
    pane,
    cutIdx,
    totalBars: activePayload?.bars.length ?? 0,
    playing,
    speed,
    hidePatterns,
    summary,
    enterPicking,
    pickBar,
    stepForward,
    togglePlay,
    setSpeed,
    setHidePatterns,
    exitReplay: useCallback(() => finishReplay(true), [finishReplay]),
    dismissSummary: useCallback(() => setSummary(null), []),
  };
}
