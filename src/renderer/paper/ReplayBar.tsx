// Docked Bar Replay control strip: sits cleanly below the chart panes so it never overlaps RSI, volume, or candles.
import { useEffect, useRef, useState } from 'react';
import { barLabel, dayOf } from '../../shared/bar-time';
import { IDX_FEE_PRESETS, findIdxFeePreset } from '../../shared/idx-rules';
import { marketOf } from '../../shared/markets';
import { fmtSignedPct } from '../../shared/paper-sizing';
import type { PaperAccount } from '../../shared/paper';
import type { ReplaySessionSummaryRow } from '../../shared/ipc';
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
  hideSymbol?: boolean;
  canRewind?: boolean;
  sessionId?: string | null;
  sessionName?: string;
  savedSessions?: readonly ReplaySessionSummaryRow[];
  code?: string;
  account?: PaperAccount | null;
  onRepick(): void;
  onTogglePlay(): void;
  onStep(): void;
  onRewind?(): void;
  onJumpDate?(ymd: number): void;
  onSpeed(s: ReplaySpeed): void;
  onHidePatterns(on: boolean): void;
  onHideSymbol?(on: boolean): void;
  onSetSessionName?(name: string): void;
  onRefreshSessions?(): void;
  onResumeSession?(id: string): void;
  onDeleteSession?(id: string): void;
  onUpdateReplaySettings?(patch: {
    buyFeeBps?: number; sellFeeBps?: number; idxLongOnly?: boolean; respectLimits?: boolean; startingBalance?: number;
  }): void;
  onExit(): void;
};

const feePctText = (bps: number): string => {
  const pct = bps / 100;
  return Number.isInteger(pct) ? String(pct) : String(Number(pct.toFixed(2)));
};

export function ReplayBar({
  phase, cutIdx, totalBars, currentBarTime, playing, speed, hidePatterns,
  hideSymbol = false, canRewind = false, sessionId = null, sessionName = '', savedSessions = [],
  code, account = null,
  onRepick, onTogglePlay, onStep, onRewind, onJumpDate, onSpeed, onHidePatterns,
  onHideSymbol, onSetSessionName, onRefreshSessions, onResumeSession, onDeleteSession,
  onUpdateReplaySettings, onExit,
}: Props) {
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [allTickers, setAllTickers] = useState(false);
  const [realismOpen, setRealismOpen] = useState(false);
  const [buyFeeStr, setBuyFeeStr] = useState('');
  const [sellFeeStr, setSellFeeStr] = useState('');
  const [startBalStr, setStartBalStr] = useState('');
  const sessionsRef = useRef<HTMLDivElement>(null);
  const realismRef = useRef<HTMLDivElement>(null);

  const effectiveSell = account?.sellFeeBps ?? account?.feeBps ?? 0;

  useEffect(() => {
    if (!sessionsOpen && !realismOpen) return;
    const onDown = (e: MouseEvent) => {
      if (sessionsOpen && sessionsRef.current && !sessionsRef.current.contains(e.target as Node)) setSessionsOpen(false);
      if (realismOpen && realismRef.current && !realismRef.current.contains(e.target as Node)) setRealismOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setSessionsOpen(false); setRealismOpen(false); }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [sessionsOpen, realismOpen]);

  useEffect(() => {
    if (!realismOpen) return;
    setBuyFeeStr(account ? feePctText(account.feeBps) : '');
    setSellFeeStr(account ? feePctText(effectiveSell) : '');
    setStartBalStr(account ? String(account.startingBalance) : '');
  }, [realismOpen, account?.feeBps, effectiveSell, account?.startingBalance]);

  if (phase === 'off') return null;

  const atEnd = totalBars > 0 && cutIdx >= totalBars - 1;
  const pct = totalBars > 1 ? Math.round((cutIdx / (totalBars - 1)) * 100) : 100;
  const isIdx = code === undefined || marketOf(code) === 'IDX';
  const masked = '••••';
  const dateValue = currentBarTime !== null ? String(barLabel(dayOf(currentBarTime))) : '';
  const sessions = savedSessions.filter(s => allTickers || code === undefined || s.code === code.toUpperCase());
  const matchedPreset = account
    ? IDX_FEE_PRESETS.find(p => p.buyBps === account.feeBps && p.sellBps === effectiveSell)
    : undefined;

  function openSessions() {
    const next = !sessionsOpen;
    setSessionsOpen(next);
    setRealismOpen(false);
    if (next) onRefreshSessions?.();
  }

  function openRealism() {
    const next = !realismOpen;
    setRealismOpen(next);
    setSessionsOpen(false);
  }

  function jumpToInput(value: string) {
    if (!value || !onJumpDate) return;
    const ymd = Number(value.replace(/-/g, ''));
    if (Number.isFinite(ymd) && ymd > 19000101) onJumpDate(ymd);
  }

  function updateFee(which: 'buy' | 'sell', raw: string) {
    if (which === 'buy') setBuyFeeStr(raw);
    else setSellFeeStr(raw);
    const pctVal = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(pctVal) || pctVal < 0 || pctVal > 5) return;
    const bps = Math.round(pctVal * 100);
    if (which === 'buy') onUpdateReplaySettings?.({ buyFeeBps: bps });
    else onUpdateReplaySettings?.({ sellFeeBps: bps });
  }

  function updateStartingBalance(raw: string) {
    setStartBalStr(raw);
    const bal = Number(raw.replace(/,/g, ''));
    if (Number.isFinite(bal) && bal > 0) onUpdateReplaySettings?.({ startingBalance: bal });
  }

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
          <input
            type="text"
            className="replay-session-name"
            data-testid="replay-session-name"
            aria-label="Session name"
            title={hideSymbol ? 'Hidden in blind drill mode' : 'Edit session name'}
            value={hideSymbol ? masked : sessionName}
            readOnly={hideSymbol}
            maxLength={80}
            onChange={e => onSetSessionName?.(e.target.value)}
          />

          <div className="replay-transport">
            <button type="button" className="replay-btn" title="Jump to another start bar" onClick={onRepick}>
              <ScissorsIcon size={13} />Cut
            </button>
            <input
              type="date"
              className="replay-jump-date"
              data-testid="replay-jump-date"
              aria-label="Jump to date"
              title="Jump to date"
              value={hideSymbol ? '' : dateValue}
              disabled={hideSymbol || !onJumpDate}
              onChange={e => jumpToInput(e.target.value)}
            />
            <button
              type="button"
              className="replay-btn replay-rewind-btn"
              data-testid="replay-rewind"
              disabled={!canRewind}
              title="Rewind 1 bar (←)"
              onClick={onRewind}
            >
              ← Rewind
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
              {currentBarTime !== null ? (hideSymbol ? '••••-••-••' : barLabel(currentBarTime)) : ''} · {cutIdx + 1}/{totalBars}
              {atEnd && ' · End'}
            </span>
          </div>

          <div className="replay-right">
            {isIdx && account && (
              <div className="replay-pop-wrap" ref={realismRef}>
                <button
                  type="button"
                  className="chip replay-realism-pill"
                  data-testid="replay-realism-pill"
                  aria-expanded={realismOpen}
                  title="IDX realism settings: broker fees, long-only, ARA/ARB guard and starting balance"
                  onClick={openRealism}
                >
                  IDX {feePctText(account.feeBps)}/{feePctText(effectiveSell)}%{account.idxLongOnly !== false ? ' · Long-only' : ''}
                </button>
                {realismOpen && (
                  <div className="replay-pop replay-realism-pop" data-testid="replay-realism-popover" onMouseDown={e => e.stopPropagation()}>
                    <div className="replay-pop-title">IDX Realism</div>
                    <label className="replay-pop-field">
                      <span>Broker preset</span>
                      <select
                        data-testid="replay-broker-preset"
                        value={matchedPreset?.id ?? 'custom'}
                        onChange={e => {
                          const preset = findIdxFeePreset(e.target.value);
                          if (!preset) return;
                          setBuyFeeStr(feePctText(preset.buyBps));
                          setSellFeeStr(feePctText(preset.sellBps));
                          onUpdateReplaySettings?.({ buyFeeBps: preset.buyBps, sellFeeBps: preset.sellBps });
                        }}
                      >
                        {IDX_FEE_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                        <option value="custom">Custom</option>
                      </select>
                    </label>
                    {matchedPreset && <div className="replay-pop-note">{matchedPreset.note}</div>}
                    <div className="replay-pop-row">
                      <label className="replay-pop-field">
                        <span>Buy fee (%)</span>
                        <input
                          type="number" step="0.01" min="0" max="5"
                          data-testid="replay-buy-fee"
                          value={buyFeeStr}
                          onChange={e => updateFee('buy', e.target.value)}
                        />
                      </label>
                      <label className="replay-pop-field">
                        <span>Sell fee (%)</span>
                        <input
                          type="number" step="0.01" min="0" max="5"
                          data-testid="replay-sell-fee"
                          value={sellFeeStr}
                          onChange={e => updateFee('sell', e.target.value)}
                        />
                      </label>
                    </div>
                    <label className="replay-pop-check">
                      <input
                        type="checkbox"
                        data-testid="replay-long-only"
                        checked={account.idxLongOnly !== false}
                        onChange={e => onUpdateReplaySettings?.({ idxLongOnly: e.target.checked })}
                      />
                      <span>IDX long-only (no short selling)</span>
                    </label>
                    <label className="replay-pop-check">
                      <input
                        type="checkbox"
                        data-testid="replay-respect-limits"
                        checked={account.respectLimits !== false}
                        onChange={e => onUpdateReplaySettings?.({ respectLimits: e.target.checked })}
                      />
                      <span>Block fills on ARA/ARB &amp; zero-volume bars</span>
                    </label>
                    <label className="replay-pop-field">
                      <span>Starting balance (IDR)</span>
                      <input
                        type="number" step="any" min="1"
                        data-testid="replay-starting-balance"
                        value={startBalStr}
                        onChange={e => updateStartingBalance(e.target.value)}
                      />
                    </label>
                  </div>
                )}
              </div>
            )}

            <div className="replay-pop-wrap" ref={sessionsRef}>
              <button
                type="button"
                className="chip replay-sessions-btn"
                data-testid="replay-sessions-btn"
                aria-expanded={sessionsOpen}
                title="Saved replay sessions"
                onClick={openSessions}
              >
                Sessions{savedSessions.length > 0 ? ` (${sessions.filter(s => allTickers || code === undefined || s.code === code.toUpperCase()).length})` : ''}
              </button>
              {sessionsOpen && (
                <div className="replay-pop replay-sessions-pop" data-testid="replay-sessions-popover" onMouseDown={e => e.stopPropagation()}>
                  <div className="replay-pop-head">
                    <span className="replay-pop-title">Saved sessions</span>
                    <button
                      type="button"
                      className={`chip${allTickers ? ' is-active' : ''}`}
                      aria-pressed={allTickers}
                      data-testid="replay-sessions-all"
                      onClick={() => { setAllTickers(a => !a); onRefreshSessions?.(); }}
                    >
                      All tickers
                    </button>
                  </div>
                  {sessionId && (
                    <label className="replay-pop-field replay-pop-rename">
                      <span>Active session name</span>
                      <input
                        type="text"
                        data-testid="replay-session-rename"
                        value={hideSymbol ? masked : sessionName}
                        readOnly={hideSymbol}
                        maxLength={80}
                        onChange={e => onSetSessionName?.(e.target.value)}
                      />
                    </label>
                  )}
                  {sessions.length === 0 ? (
                    <div className="replay-pop-empty">No saved replay sessions yet.</div>
                  ) : (
                    <div className="replay-session-list">
                      {sessions.map(s => (
                        <div key={s.id} className={`replay-session-row${s.id === sessionId ? ' is-active' : ''}`} data-testid="replay-session-row">
                          <div className="replay-session-info">
                            <b>{hideSymbol ? masked : s.name}</b>
                            <span>
                              {hideSymbol ? '••••-••-•• → ••••-••-••' : `${barLabel(s.startTime)} → ${barLabel(s.cutTime)}`}
                              {' · '}{s.tf} · {s.tradeCount} {s.tradeCount === 1 ? 'trade' : 'trades'} · {fmtSignedPct(s.netReturnPct)}
                            </span>
                          </div>
                          <div className="replay-session-actions">
                            <button
                              type="button"
                              className="replay-session-btn"
                              data-testid={`replay-resume-${s.id}`}
                              onClick={() => { onResumeSession?.(s.id); setSessionsOpen(false); }}
                            >
                              Resume
                            </button>
                            <button
                              type="button"
                              className="replay-session-btn is-danger"
                              onClick={() => { void onDeleteSession?.(s.id); }}
                            >
                              Delete
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              className="chip replay-blind-chip"
              aria-pressed={hidePatterns}
              title="Hide detected patterns for blind price-action practice"
              onClick={() => onHidePatterns(!hidePatterns)}
            >
              Blind mode
            </button>
            <button
              type="button"
              className={`chip replay-blind-chip replay-hide-symbol-chip${hideSymbol ? ' is-active' : ''}`}
              data-testid="replay-hide-symbol"
              aria-pressed={hideSymbol}
              title="Hide ticker and dates while practicing"
              onClick={() => onHideSymbol?.(!hideSymbol)}
            >
              Hide ticker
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
