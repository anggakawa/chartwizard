import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AppStatus, TickerItem } from '../shared/ipc';
import { isProState } from '../shared/license';
import { api } from './api';
import { AddonPanelHost } from './AddonPanelHost';
import { useAddonContributions } from './addons-store';
import { ChartTab, type OpenRequest } from './chart/ChartTab';
import { DATA_NOTICE_TITLE, dataNoticeParagraphs } from '../shared/data-notice';
import { DataNoticeDialog } from './DataNoticeDialog';
import { errorText } from './format';
import { useBacktestSummary } from './backtest/useBacktestSummary';
import { AlertIcon, ChartIcon, FunnelIcon, GearIcon, FlowIcon, HistoryIcon, JournalIcon, LockIcon, LogoIcon, ScanIcon, SectorsIcon } from './icons';
import type { FlowTarget } from './rotation/view';
import { StatusStoreProvider, tabStatusKey, useLiveStatus, useShellStatus, useStatusError, useTabStatus } from './status-store';
import { ThemeMenu } from './ThemePicker';
import { StatusBar } from './StatusBar';

export { tabStatusKey };

function WithLiveStatus({ live, fallback, children }: { live: boolean; fallback: AppStatus | null; children: (status: AppStatus | null) => ReactNode }) {
  const status = useLiveStatus(live, fallback);
  return <>{children(status)}</>;
}

// Lazy-load non-initial tabs so startup only parses & evaluates ChartTab.
const JournalTab = lazy(() => import('./journal/JournalTab').then(m => ({ default: m.JournalTab })));
const ScannerTab = lazy(() => import('./scanner/ScannerTab').then(m => ({ default: m.ScannerTab })));
const ScreenerTab = lazy(() => import('./screener/ScreenerTab').then(m => ({ default: m.ScreenerTab })));
const SectorsTab = lazy(() => import('./sectors/SectorsTab').then(m => ({ default: m.SectorsTab })));
const RotationTab = lazy(() => import('./rotation/RotationTab').then(m => ({ default: m.RotationTab })));
const BacktestTab = lazy(() => import('./backtest/BacktestTab').then(m => ({ default: m.BacktestTab })));
const SettingsTab = lazy(() => import('./settings/SettingsTab').then(m => ({ default: m.SettingsTab })));

type BuiltinTab = 'chart' | 'journal' | 'scanner' | 'screener' | 'sectors' | 'rotation' | 'backtest' | 'settings';
type Tab = BuiltinTab | `addon:${string}`;
const TABS: { id: BuiltinTab; label: string; icon: typeof ChartIcon; pro?: boolean }[] = [
  { id: 'chart', label: 'Chart', icon: ChartIcon }, { id: 'journal', label: 'Journal', icon: JournalIcon },
  { id: 'scanner', label: 'Scanner', icon: ScanIcon },
  { id: 'screener', label: 'Screener', icon: FunnelIcon }, { id: 'sectors', label: 'Sectors', icon: SectorsIcon },
  { id: 'rotation', label: 'Broker flow', icon: FlowIcon },
  { id: 'backtest', label: 'Backtest', icon: HistoryIcon }, { id: 'settings', label: 'Settings', icon: GearIcon },
];

export function App() {
  return (
    <StatusStoreProvider>
      <AppShell />
    </StatusStoreProvider>
  );
}

function AppShell() {
  const [tab, setTab] = useState<Tab>('chart');
  // Mount non-chart tabs lazily on first visit, then keep them mounted so their filters/rows survive tab switches
  // without saturating the single background worker and building thousands of hidden DOM nodes at startup.
  const [visited, setVisited] = useState<ReadonlySet<Tab>>(() => new Set(['chart']));
  const status = useShellStatus();
  const tabStatus = useTabStatus();
  const statusError = useStatusError();
  const addonContribs = useAddonContributions();
  const addonTabs = addonContribs.panels.filter(p => p.placement === 'tab');
  const [tickers, setTickers] = useState<TickerItem[]>([]);
  const [tickersError, setTickersError] = useState<string | null>(null);
  const [openRequest, setOpenRequest] = useState<OpenRequest | null>(null);
  const [flowRequest, setFlowRequest] = useState<(FlowTarget & { seq: number }) | null>(null);
  // The provider whose notice the user put off with Not now: asked again only after a restart, the banner says so meanwhile.
  const [noticeLater, setNoticeLater] = useState<string | null>(null);
  const latestDate = tabStatus?.latestDate ?? null;
  const pro = tabStatus?.proResearch ?? isProState(tabStatus?.license.state ?? 'none');
  const summary = useBacktestSummary(tabStatus);

  const openTab = useCallback((next: Tab) => {
    setTab(next);
    setVisited(prev => (prev.has(next) ? prev : new Set(prev).add(next)));
  }, []);
  const openSettings = useCallback(() => openTab('settings'), [openTab]);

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
          {addonTabs.map(p => {
            const tabId: Tab = `addon:${p.addonId}:${p.id}`;
            return (
              <button key={tabId} type="button" role="tab" id={`tab-${tabId}`} aria-controls={`panel-${tabId}`} aria-selected={tab === tabId}
                className="tab" data-testid={`addon-tab-${p.addonId}-${p.id}`} onClick={() => openTab(tabId)}>
                <ChartIcon size={15} /><span>{p.title}</span>
              </button>
            );
          })}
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
          <ChartTab tickers={tickers} status={tabStatus} openRequest={openRequest} onUnlock={openSettings} onFlow={openFlow} summary={summary} />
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
              <WithLiveStatus live={tab === 'scanner' && (tabStatus?.intradayScan.running ?? false)} fallback={tabStatus}>
                {s => <ScannerTab status={s} active={tab === 'scanner'} onOpen={openFromScanner} onUnlock={openSettings} multiMarket={multiMarket} summary={summary} />}
              </WithLiveStatus>
            )}
          </section>
          {/* Screener, Sectors and Broker flow are Free Open Core; the Backtest tab needs Pro Research. */}
          <section className="tab-panel" role="tabpanel" id="panel-screener" aria-labelledby="tab-screener" hidden={tab !== 'screener'}>
            {visited.has('screener') && <ScreenerTab status={tabStatus} active={tab === 'screener'} onOpen={openFromScanner} multiMarket={multiMarket} />}
          </section>
          <section className="tab-panel" role="tabpanel" id="panel-sectors" aria-labelledby="tab-sectors" hidden={tab !== 'sectors'}>
            {visited.has('sectors') && <SectorsTab status={tabStatus} active={tab === 'sectors'} onOpen={openFromScanner} onSettings={openSettings} />}
          </section>
          <section className="tab-panel" role="tabpanel" id="panel-rotation" aria-labelledby="tab-rotation" hidden={tab !== 'rotation'}>
            {visited.has('rotation') && <RotationTab status={tabStatus} active={tab === 'rotation'} request={flowRequest} onOpen={openFromScanner} onSettings={openSettings} />}
          </section>
          <section className="tab-panel" role="tabpanel" id="panel-backtest" aria-labelledby="tab-backtest" hidden={tab !== 'backtest'}>
            {visited.has('backtest') && (
              <WithLiveStatus live={tab === 'backtest'} fallback={tabStatus}>
                {s => <BacktestTab status={s} active={tab === 'backtest'} onOpen={openFromScanner} onUnlock={openSettings} />}
              </WithLiveStatus>
            )}
          </section>
          <section className="tab-panel" role="tabpanel" id="panel-settings" aria-labelledby="tab-settings" hidden={tab !== 'settings'}>
            {visited.has('settings') && (
              <WithLiveStatus live={tab === 'settings'} fallback={tabStatus}>
                {s => <SettingsTab status={s} />}
              </WithLiveStatus>
            )}
          </section>
          {addonTabs.map(p => {
            const tabId: Tab = `addon:${p.addonId}:${p.id}`;
            return (
              <section key={tabId} className="tab-panel" role="tabpanel" id={`panel-${tabId}`} aria-labelledby={`tab-${tabId}`} hidden={tab !== tabId}>
                {visited.has(tabId) && (
                  <AddonPanelHost addonId={p.addonId} panelId={p.id} onOpenTicker={(code, tf) => openFromScanner({ code, tf: tf ?? 'D' })} />
                )}
              </section>
            );
          })}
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
