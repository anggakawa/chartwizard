import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { AppStatus, TickerItem } from '../shared/ipc';
import { isProState } from '../shared/license';
import { api } from './api';
import { ChartTab, type OpenRequest } from './chart/ChartTab';
import { DATA_NOTICE_TITLE, dataNoticeParagraphs } from '../shared/data-notice';
import { DataNoticeDialog } from './DataNoticeDialog';
import { errorText } from './format';
import { useBacktestSummary } from './backtest/useBacktestSummary';
import { AlertIcon, ChartIcon, FunnelIcon, GearIcon, FlowIcon, HistoryIcon, JournalIcon, LockIcon, LogoIcon, ScanIcon, SectorsIcon } from './icons';
import { LockedPanel } from './LockedPanel';
import type { FlowTarget } from './rotation/view';
import { ThemeMenu } from './ThemePicker';
import { StatusBar } from './StatusBar';

// Lazy-load non-initial tabs so startup only parses & evaluates ChartTab.
const JournalTab = lazy(() => import('./journal/JournalTab').then(m => ({ default: m.JournalTab })));
const ScannerTab = lazy(() => import('./scanner/ScannerTab').then(m => ({ default: m.ScannerTab })));
const ScreenerTab = lazy(() => import('./screener/ScreenerTab').then(m => ({ default: m.ScreenerTab })));
const SectorsTab = lazy(() => import('./sectors/SectorsTab').then(m => ({ default: m.SectorsTab })));
const RotationTab = lazy(() => import('./rotation/RotationTab').then(m => ({ default: m.RotationTab })));
const BacktestTab = lazy(() => import('./backtest/BacktestTab').then(m => ({ default: m.BacktestTab })));
const SettingsTab = lazy(() => import('./settings/SettingsTab').then(m => ({ default: m.SettingsTab })));

/**
 * Fingerprint of every `AppStatus` field that tabs react to, omitting high-frequency progress counters
 * (`sync.done`, `scan.done`, `backtest.done`, `arthara.done`, `invezgo.done`, `orderflow.done`, `callsToday`).
 * Keeps `tabStatus` referentially stable across progress ticks so only `StatusBar` re-renders.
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

type Tab = 'chart' | 'journal' | 'scanner' | 'screener' | 'sectors' | 'rotation' | 'backtest' | 'settings';
const TABS: { id: Tab; label: string; icon: typeof ChartIcon; pro?: boolean }[] = [
  { id: 'chart', label: 'Chart', icon: ChartIcon }, { id: 'journal', label: 'Journal', icon: JournalIcon },
  { id: 'scanner', label: 'Scanner', icon: ScanIcon },
  { id: 'screener', label: 'Screener', icon: FunnelIcon }, { id: 'sectors', label: 'Sectors', icon: SectorsIcon },
  { id: 'rotation', label: 'Broker flow', icon: FlowIcon },
  { id: 'backtest', label: 'Backtest', icon: HistoryIcon }, { id: 'settings', label: 'Settings', icon: GearIcon },
];

export function App() {
  const [tab, setTab] = useState<Tab>('chart');
  // Mount non-chart tabs lazily on first visit, then keep them mounted so their filters/rows survive tab switches
  // without saturating the single background worker and building thousands of hidden DOM nodes at startup.
  const [visited, setVisited] = useState<ReadonlySet<Tab>>(() => new Set(['chart']));
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [tickers, setTickers] = useState<TickerItem[]>([]);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [tickersError, setTickersError] = useState<string | null>(null);
  const [openRequest, setOpenRequest] = useState<OpenRequest | null>(null);
  const [flowRequest, setFlowRequest] = useState<(FlowTarget & { seq: number }) | null>(null);
  // The provider whose notice the user put off with Not now: asked again only after a restart, the banner says so meanwhile.
  const [noticeLater, setNoticeLater] = useState<string | null>(null);
  const latestDate = status?.latestDate ?? null;
  const pro = status?.proResearch ?? isProState(status?.license.state ?? 'none');
  // Keep a referentially stable AppStatus for tabs across progress-counter ticks (sync/scan/backtest/collector counts).
  const stableStatusRef = useRef<{ key: string; value: AppStatus | null }>({ key: 'null', value: null });
  const nextStatusKey = tabStatusKey(status);
  if (nextStatusKey !== stableStatusRef.current.key) {
    stableStatusRef.current = { key: nextStatusKey, value: status };
  }
  const tabStatus = stableStatusRef.current.value;
  const summary = useBacktestSummary(tabStatus);

  const openTab = useCallback((next: Tab) => {
    setTab(next);
    setVisited(prev => (prev.has(next) ? prev : new Set(prev).add(next)));
  }, []);
  const openSettings = useCallback(() => openTab('settings'), [openTab]);

  useEffect(() => {
    let live = true;
    const show = (s: AppStatus) => { if (live) { setStatus(s); setStatusError(null); } };
    const off = api.onStatus(show);
    api.getStatus().then(show, e => { if (live) setStatusError(errorText(e)); });
    return () => { live = false; off(); };
  }, []);

  // A sync can add tickers, so the list is reloaded whenever the latest stored date moves, and when a run finishes: it refreshes
  // the US and crypto lists without moving that date. Those are listed only under EODHD, so a provider switch reloads it too.
  // Fetch once immediately on mount (in parallel with getStatus) and skip the redundant re-fetch when the initial status resolves.
  const runFinished = status?.lastRun?.finished ?? null;
  const provider = status?.provider ?? null;
  const tickerTriggerRef = useRef<{ initialized: boolean; key: string | null }>({ initialized: false, key: null });
  useEffect(() => {
    const key = status === null ? null : `${latestDate ?? ''}|${runFinished ?? ''}|${provider ?? ''}`;
    const prev = tickerTriggerRef.current;
    if (prev.initialized) {
      if (key === null) return;
      if (prev.key === null) {
        // First status resolution after initial mount fetch: record baseline key without firing a duplicate IPC call.
        tickerTriggerRef.current = { initialized: true, key };
        return;
      }
      if (prev.key === key) return;
    }
    tickerTriggerRef.current = { initialized: true, key };
    let live = true;
    let settled = false;
    api.listTickers().then(
      t => { settled = true; if (live) { setTickers(t); setTickersError(null); } },
      e => { settled = true; if (live) setTickersError(errorText(e)); },
    );
    return () => {
      live = false;
      // Restore ref if unmounted before the fetch settled (e.g. React StrictMode double-invoke in dev) so the remount fetches.
      if (!settled) tickerTriggerRef.current = prev;
    };
  }, [status !== null, latestDate, runFinished, provider]);

  // Each scanner click is a new request (a higher `seq`), so the chart opens again even for the same code and hit.
  const openFromScanner = useCallback((r: Omit<OpenRequest, 'seq'>) => {
    setOpenRequest(prev => ({ ...r, seq: (prev?.seq ?? 0) + 1 }));
    openTab('chart');
  }, [openTab]);

  // From the chart's Brokers panel: the stock or the broker opens in the Broker flow tab.
  const openFlow = useCallback((target: FlowTarget) => {
    setFlowRequest(prev => ({ ...target, seq: (prev?.seq ?? 0) + 1 }));
    openTab('rotation');
  }, [openTab]);

  // The Scanner and Screener list a market's universe only once some of its tickers are stored.
  const multiMarket = tickers.some(t => t.market !== 'IDX');
  const errors = [statusError, tickersError].filter(e => e !== null);
  return (
    <div className="app">
      <header className="app-header">
        <div className="brand"><LogoIcon size={22} /><span className="brand-name">Chartwizard</span></div>
        <nav className="tabs" role="tablist">
          {TABS.map(t => (
            <button key={t.id} type="button" role="tab" id={`tab-${t.id}`} aria-controls={`panel-${t.id}`} aria-selected={tab === t.id}
              className="tab" onClick={() => openTab(t.id)}><t.icon size={15} /><span>{t.label}</span>{t.pro && !pro && <LockIcon size={12} />}</button>
          ))}
        </nav>
        <div className="header-right">
          {status?.addonServes && (
            <span className="header-live-pill" title="Real-time market stream connected">
              <span className="live-dot" aria-hidden="true" />
              Live
            </span>
          )}
          <ThemeMenu />
        </div>
      </header>
      {status?.banner && (
        <div role="alert" className={`banner banner-${status.banner.kind}`}>
          <AlertIcon size={15} />
          <span data-testid="banner">{status.banner.text}</span>
          {status.banner.kind !== 'offline' && tab !== 'settings' && (
            <button type="button" className="banner-action" onClick={openSettings}>Open Settings</button>
          )}
        </div>
      )}
      {errors.length > 0 && <div className="messages">{errors.map((m, i) => <div key={i}>{m}</div>)}</div>}
      <main className="app-main">
        {/* The chart tab stays mounted while hidden, so it keeps its chart, selection and filters. */}
        <section className="tab-panel" role="tabpanel" id="panel-chart" aria-labelledby="tab-chart" hidden={tab !== 'chart'}>
          <ChartTab tickers={tickers} status={tabStatus} openRequest={openRequest} onUnlock={openSettings} onFlow={openFlow} summary={summary} orderflowLive={status?.orderflowLive ?? 0} />
        </section>
        {/* Other tabs lazy-load and mount on first visit, then stay mounted while hidden so their filters and rows are preserved. */}
        <Suspense fallback={null}>
          <section className="tab-panel" role="tabpanel" id="panel-journal" aria-labelledby="tab-journal" hidden={tab !== 'journal'}>
            {visited.has('journal') && (
              <JournalTab active={tab === 'journal'} onOpenTicker={code => openFromScanner({ code, tf: 'D' })} />
            )}
          </section>
          <section className="tab-panel" role="tabpanel" id="panel-scanner" aria-labelledby="tab-scanner" hidden={tab !== 'scanner'}>
            {visited.has('scanner') && (
              <ScannerTab status={tab === 'scanner' && status?.intradayScan.running ? status : tabStatus} active={tab === 'scanner'}
                onOpen={openFromScanner} onUnlock={openSettings} multiMarket={multiMarket} summary={summary} />
            )}
          </section>
          {/* Screener, Sectors and Broker flow are Free Open Core; the Backtest tab needs Pro Research. */}
          <section className="tab-panel" role="tabpanel" id="panel-screener" aria-labelledby="tab-screener" hidden={tab !== 'screener'}>
            {visited.has('screener') && <ScreenerTab status={tabStatus} onOpen={openFromScanner} multiMarket={multiMarket} />}
          </section>
          <section className="tab-panel" role="tabpanel" id="panel-sectors" aria-labelledby="tab-sectors" hidden={tab !== 'sectors'}>
            {visited.has('sectors') && <SectorsTab status={tabStatus} onOpen={openFromScanner} onSettings={openSettings} />}
          </section>
          <section className="tab-panel" role="tabpanel" id="panel-rotation" aria-labelledby="tab-rotation" hidden={tab !== 'rotation'}>
            {visited.has('rotation') && <RotationTab status={tabStatus} request={flowRequest} onOpen={openFromScanner} onSettings={openSettings} />}
          </section>
          <section className="tab-panel" role="tabpanel" id="panel-backtest" aria-labelledby="tab-backtest" hidden={tab !== 'backtest'}>
            {visited.has('backtest') && (
              <BacktestTab status={tab === 'backtest' ? status : tabStatus} active={tab === 'backtest'} onOpen={openFromScanner} onUnlock={openSettings} />
            )}
          </section>
          <section className="tab-panel" role="tabpanel" id="panel-settings" aria-labelledby="tab-settings" hidden={tab !== 'settings'}>
            {visited.has('settings') && <SettingsTab status={tab === 'settings' ? status : tabStatus} />}
          </section>
        </Suspense>
      </main>
      <StatusBar status={status} />
      {status !== null && !status.noticeAccepted && noticeLater !== status.provider && (
        <DataNoticeDialog title={DATA_NOTICE_TITLE} paragraphs={dataNoticeParagraphs(status.provider)} cancelLabel="Not now" onAgree={() => api.acceptDataNotice(status.provider)}
          onCancel={() => setNoticeLater(status.provider)} />
      )}
    </div>
  );
}
