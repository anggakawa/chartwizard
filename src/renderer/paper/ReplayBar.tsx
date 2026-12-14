// Docked Bar Replay control strip: sits cleanly below the chart panes so it never overlaps RSI, volume, or candles.
import { barLabel } from '../../shared/bar-time';
import { CloseIcon, PauseIcon, PlayIcon, ScissorsIcon, StepForwardIcon } from '../icons';
import { REPLAY_SPEEDS, type ReplaySpeed } from './replay';
import type { ReplayPhase } from './useBarReplay';

type Props = {
  phase: ReplayPhase;
  cutIdx: number;
  totalBars: number;
  currentBarTime: number | null;
  playing: boolean;
  speed: ReplaySpeed;
  hidePatterns: boolean;
  onRepick(): void;
  onTogglePlay(): void;
  onStep(): void;
  onSpeed(s: ReplaySpeed): void;
  onHidePatterns(on: boolean): void;
  onExit(): void;
};

export function ReplayBar({
  phase, cutIdx, totalBars, currentBarTime, playing, speed, hidePatterns,
  onRepick, onTogglePlay, onStep, onSpeed, onHidePatterns, onExit,
}: Props) {
  if (phase === 'off') return null;

  const atEnd = totalBars > 0 && cutIdx >= totalBars - 1;
  const pct = totalBars > 1 ? Math.round((cutIdx / (totalBars - 1)) * 100) : 100;

  return (
    <div className="replay-strip" data-testid="replay-bar" role="region" aria-label="Bar replay controls">
      {phase === 'picking' ? (
        <div className="replay-strip-inner">
          <span className="replay-strip-badge"><ScissorsIcon size={13} />Bar Replay</span>
          <span className="replay-prompt">Click any candle on the chart to set the starting bar (Esc to cancel)</span>
          <button type="button" className="replay-exit" onClick={onExit}>Cancel</button>
        </div>
      ) : (
        <div className="replay-strip-inner">
          <span className="replay-strip-badge">Replay</span>

          <div className="replay-transport">
            <button type="button" className="replay-btn" title="Jump to another start bar" onClick={onRepick}>
              <ScissorsIcon size={13} />Cut
            </button>
            <button
              type="button"
              className={`replay-btn replay-play-btn${playing ? ' is-playing' : ''}`}
              data-testid="replay-play"
              disabled={atEnd}
              title={playing ? 'Pause (Space)' : 'Play (Space)'}
              onClick={onTogglePlay}
            >
              {playing ? <PauseIcon size={12} /> : <PlayIcon size={12} />}
              <span>{playing ? 'Pause' : 'Play'}</span>
            </button>
            <button
              type="button"
              className="replay-btn"
              data-testid="replay-step"
              disabled={atEnd}
              title="Step forward 1 bar (→)"
              onClick={onStep}
            >
              <StepForwardIcon size={12} />Step
            </button>
          </div>

          <div className="seg replay-speed-seg" role="group" aria-label="Replay speed">
            {REPLAY_SPEEDS.map(s => (
              <button key={s} type="button" aria-pressed={speed === s} onClick={() => onSpeed(s)}>
                {s}×
              </button>
            ))}
          </div>

          <div className="replay-progress-wrap" data-testid="replay-progress">
            <div className="replay-track"><div className="replay-track-fill" style={{ width: `${pct}%` }} /></div>
            <span className="replay-date">
              {currentBarTime !== null ? barLabel(currentBarTime) : ''} · {cutIdx + 1}/{totalBars}
              {atEnd && ' · End'}
            </span>
          </div>

          <div className="replay-right">
            <button
              type="button"
              className={`chip replay-blind-chip`}
              aria-pressed={hidePatterns}
              title="Hide detected patterns for blind price-action practice"
              onClick={() => onHidePatterns(!hidePatterns)}
            >
              Blind mode
            </button>
            <button type="button" className="replay-exit" data-testid="replay-exit" onClick={onExit}>
              <CloseIcon size={12} />Exit Replay
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
