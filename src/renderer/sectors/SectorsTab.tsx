// The Sectors tab: an RRG of the sectors against IHSG, their returns, and the selected sector's stocks. The rotation is
// computed in the worker (once per sync and threshold); the toggles only change what is drawn.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppStatus } from '../../shared/ipc';
import { providerInfo, PROVIDERS } from '../../shared/providers';
import type { ScreenerRow } from '../../shared/screener';
import {
  DEFAULT_SECTOR_LEVEL, DEFAULT_SECTOR_MIN_VALUE, SECTOR_LEVELS, SECTOR_MIN_VALUES, type RrgTf, type SectorLevel, type SectorMinValue, type SectorPayload,
} from '../../shared/sectors';
import { LEVEL_LABEL, sectorsEmpty, sectorsVersion, sourceNote } from './sectors-view';
import { api } from '../api';
import type { OpenRequest } from '../chart/ChartTab';
import { errorText, ymdToIso } from '../format';
import { InfoIcon } from '../icons';
import { DrillTable } from './DrillTable';
import { drillRows, type DrillKey } from './drilldown';
import { HeatTable } from './HeatTable';
import type { HeatMode, HeatSort } from './heatmap';
import { RotationTable } from './RotationTable';
import { rotationRow, type Phase, type RotationRow, type RotationSort } from './rotation-view';
import { Rrg } from './Rrg';
import './sectors.css';

type Props = { status: AppStatus | null; onOpen(r: Omit<OpenRequest, 'seq'>): void; onSettings(): void; active?: boolean };

const MIN_VALUE_LABELS: Record<SectorMinValue, string> = { 5e8: 'Rp500M', 1e9: 'Rp1B', 5e9: 'Rp5B' };

const INFO = [
  'Each dot is a sector against IHSG. Right of 100: stronger than IHSG. Above 100: gaining strength.',
  'Sectors usually rotate clockwise: Improving → Leading → Weakening → Lagging.',
  'Relative strength = 100 × (sector ÷ IHSG) / its n-period average; Momentum = 100 × relative strength / its value m periods earlier (Daily n=50, m=10; Weekly n=13, m=4).',
  'Sectors use today’s members and sectors, so history has survivorship bias.',
];

export const SectorsTab = memo(function SectorsTab({ status, onOpen, onSettings, active = true }: Props) {
  const [payload, setPayload] = useState<SectorPayload | null>(null);
  const [screener, setScreener] = useState<ScreenerRow[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [minValue, setMinValue] = useState<SectorMinValue | null>(null);
  const [level, setLevel] = useState<SectorLevel>(DEFAULT_SECTOR_LEVEL);
  const [tf, setTf] = useState<RrgTf>('W');
  const [mode, setMode] = useState<HeatMode>('rel');
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [heatSort, setHeatSort] = useState<HeatSort>({ key: 'm1', dir: 'desc' });
  const [view, setView] = useState<'rotation' | 'returns'>('rotation');
  const [rotSort, setRotSort] = useState<RotationSort>({ key: 'vsMarket', dir: 'desc' });
  const [query, setQuery] = useState('');
  const [phase, setPhase] = useState<Phase | null>(null);
  const [drillSort, setDrillSort] = useState<{ key: DrillKey; dir: 'asc' | 'desc' }>({ key: 'rsSector1m', dir: 'desc' });
  const [info, setInfo] = useState(false);
  const [syncsFinished, setSyncsFinished] = useState(0);
  const syncing = status?.sync.running ?? false;
  const wasSyncing = useRef(syncing);
  const latestDate = status?.latestDate ?? null;
  // An Arthara run may store a new IDX-IC classification after the sync that started it.
  const arthara = sectorsVersion(status);

  useEffect(() => {
    // The level is set before the threshold, which starts the first request, so that request asks for the stored level.
    api.getSettings().then(s => { setLevel(s.sectorLevel); setMinValue(s.sectorMinValue); }, () => setMinValue(DEFAULT_SECTOR_MIN_VALUE));
  }, []);

  // A finished sync may have stored bars or a company snapshot.
  useEffect(() => {
    if (wasSyncing.current && !syncing) setSyncsFinished(n => n + 1);
    wasSyncing.current = syncing;
  }, [syncing]);

  // Screener rows don't depend on `minValue` or `level`: fetch in parallel with getSettings and skip on threshold/level toggles.
  const screenerKeyRef = useRef<string | null>(null);
  const screenerKey = `${latestDate ?? ''}|${syncsFinished}|${arthara}`;
  useEffect(() => {
    if (!active || screenerKeyRef.current === screenerKey) return;
    let live = true;
    api.listScreener().then(
      s => { if (live) { screenerKeyRef.current = screenerKey; setScreener(s.rows); } },
      e => { if (live) setLoadError(errorText(e)); },
    );
    return () => { live = false; };
  }, [active, screenerKey]);

  // A superseded request (the threshold or level changed again, or a sync finished) is dropped by `live`, so the last choice wins.
  const sectorsKeyRef = useRef<string | null>(null);
  const sectorsKey = minValue === null ? null : `${minValue}|${level}|${latestDate ?? ''}|${syncsFinished}|${arthara}`;
  useEffect(() => {
    if (!active || minValue === null || sectorsKey === null || sectorsKeyRef.current === sectorsKey) return;
    let live = true;
    setBusy(true);
    api.listSectors(minValue, level).then(
      p => { if (live) { sectorsKeyRef.current = sectorsKey; setPayload(p); setLoadError(null); setBusy(false); } },
      e => { if (live) { setLoadError(errorText(e)); setBusy(false); } },
    );
    return () => { live = false; };
  }, [active, minValue, level, sectorsKey]);

  function chooseMinValue(v: SectorMinValue) {
    setMinValue(v);
    api.setSectorMinValue(v).then(() => setActionError(null), e => setActionError(errorText(e)));
  }

  function chooseLevel(v: SectorLevel) {
    setLevel(v);
    setSelected(null);
    api.setSectorLevel(v).then(() => setActionError(null), e => setActionError(errorText(e)));
  }

  const onOpenRef = useRef(onOpen);
  useEffect(() => { onOpenRef.current = onOpen; });
  const openCode = useCallback((code: string) => onOpenRef.current({ code, tf: 'D' }), []);

  const rows = payload?.sectors ?? [];
  const chosen = rows.find(r => r.sector === selected) ?? null;
  const rotation = useMemo(() => rows.flatMap(r => rotationRow(r, tf) ?? []) as RotationRow[], [rows, tf]);
  const drill = useMemo(() => (chosen ? drillRows(chosen, screener) : []), [chosen, screener]);

  const provider = status === null ? null : providerInfo(status.provider);
  const empty = sectorsEmpty({
    payload, loadError, providerHasSectors: provider === null || provider.has.sectors, screenerHasSector: screener.some(r => r.sector),
  });

  return (
    <div className="sectors-tab">
      <div className="st-head">
        <h1>Sectors</h1>
        {payload?.latestDate && <span className="st-asof">as of {ymdToIso(payload.latestDate)}</span>}
        {busy && payload !== null && <span className="st-busy">Updating…</span>}
        <span className="st-spacer" />
        <div className="seg" role="group" aria-label="Grouping level">
          {SECTOR_LEVELS.map(l => (
            <button key={l} type="button" aria-pressed={level === l} onClick={() => chooseLevel(l)}>{LEVEL_LABEL[l]}</button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Rotation timeframe">
          {(['D', 'W'] as const).map(t => (
            <button key={t} type="button" aria-pressed={tf === t} onClick={() => setTf(t)}>{t === 'D' ? 'Daily' : 'Weekly'}</button>
          ))}
        </div>
        <label className="st-liquidity">
          <span>Liquidity ≥</span>
          <select value={minValue ?? DEFAULT_SECTOR_MIN_VALUE} aria-label="Liquidity threshold"
            onChange={e => chooseMinValue(Number(e.target.value) as SectorMinValue)}>
            {SECTOR_MIN_VALUES.map(v => <option key={v} value={v}>{MIN_VALUE_LABELS[v]}</option>)}
          </select>
        </label>
        <div className="st-info">
          <button type="button" className="icon-btn" aria-label="How to read this" aria-expanded={info} onClick={() => setInfo(i => !i)}><InfoIcon size={16} /></button>
          {info && (
            <div className="st-popover" role="dialog" aria-label="How to read this">
              {INFO.map(p => <p key={p}>{p}</p>)}
              {payload && <p>{sourceNote(payload.source, provider?.name ?? null)}</p>}
            </div>
          )}
        </div>
      </div>

      {(loadError !== null || actionError !== null) && (
        <div className="messages">{[loadError, actionError].filter(Boolean).map((m, i) => <div key={i}>{m}</div>)}</div>
      )}

      {empty === 'sync' ? (
        <div className="st-empty"><p>Sync data first</p><button type="button" className="btn btn-primary" onClick={onSettings}>Open Settings</button></div>
      ) : empty === 'provider' ? (
        <div className="st-empty" data-testid="sectors-unavailable">
          <p>{provider?.name} has no sector data, so there are no sectors to show. {PROVIDERS.filter(p => p.has.sectors).map(p => p.name).join(' or ')} has them.</p>
          <button type="button" className="btn btn-primary" onClick={onSettings}>Open Settings</button>
        </div>
      ) : empty !== null ? (
        <div className="st-empty"><p>{empty}</p></div>
      ) : payload !== null && (
        <>
          {rows.every(r => r.tooFew) && <p className="st-hint">Too few liquid stocks per sector. Lower the liquidity threshold to include more.</p>}
          <div className="st-top">
            <div className="st-rrg">
              <Rrg rows={rows} tf={tf} selected={selected} hovered={hovered} onHover={setHovered} onSelect={setSelected} />
            </div>
            <div className="st-heatwrap">
              <div className="st-panel-head">
                <div className="seg" role="group" aria-label="Sector view">
                  <button type="button" aria-pressed={view === 'rotation'} onClick={() => setView('rotation')}>Rotation</button>
                  <button type="button" aria-pressed={view === 'returns'} onClick={() => setView('returns')}>Returns</button>
                </div>
                {view === 'returns' && (
                  <div className="seg" role="group" aria-label="Returns">
                    <button type="button" aria-pressed={mode === 'abs'} onClick={() => setMode('abs')}>Absolute</button>
                    <button type="button" aria-pressed={mode === 'rel'} onClick={() => setMode('rel')}>vs IHSG</button>
                  </div>
                )}
              </div>
              {view === 'rotation' ? (
                <RotationTable rows={rotation} sort={rotSort} query={query} phase={phase} selected={selected} hovered={hovered}
                  onSort={setRotSort} onQuery={setQuery} onPhase={setPhase} onHover={setHovered} onSelect={setSelected} />
              ) : (
                <HeatTable rows={rows} index={payload.index} mode={mode} tf={tf} sort={heatSort} selected={selected} hovered={hovered}
                  onSort={setHeatSort} onHover={setHovered} onSelect={setSelected} />
              )}
            </div>
          </div>
          <div className="st-drill">
            {chosen === null ? <p className="st-pick">Pick a sector on the graph or the table</p> : (
              <>
                <div className="st-drill-head">
                  <h2>{chosen.sector}</h2>
                  <span>{chosen.members.length} stocks · index 1M {chosen.returns.m1 === null ? '—' : `${chosen.returns.m1 > 0 ? '+' : ''}${chosen.returns.m1.toFixed(1)}%`}</span>
                </div>
                <div className="st-scroll"><DrillTable rows={drill} sort={drillSort} onSort={setDrillSort} onOpen={openCode} /></div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
});
