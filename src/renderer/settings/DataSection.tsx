// Settings → Data (docs/superpowers/specs/2026-11-22-data-sources-settings-design.md §4.2, §4.3, §4.5): a row a kind of data, each
// with the provider that supplies it, what that costs a month, what is stored and how the last run ended; its detailed settings
// fold under Options. A picker calls what the control it replaced called, and nothing else. A change that raises what a provider
// that charges is asked for is checked against what is left above its reserve first (`askBefore`), and asked about when it does
// not fit. Keys, plans and reserves are under Providers; no account is read here. Every rejected `api` call shows `errorText(e)`.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ARTHARA_MODES, BROKER_HISTORIES, isArtharaMode, type ArtharaSettings, type ArtharaView } from '../../shared/arthara';
import { cryptoSourceShown } from '../../shared/crypto-live';
import { DATA_NOTICE_TITLE, FLOW_NOTICE_TITLE, dataNoticeParagraphs, flowNoticeParagraphs } from '../../shared/data-notice';
import { ADDON_ATTRIBUTION } from '../../shared/arthara-addon';
import { dataKind, dataProvider } from '../../shared/data-sources';
import { isIntradaySource } from '../../shared/intraday';
import { FUNDAMENTALS_SOURCES, isFundamentalsSource, type FundamentalsView } from '../../shared/fundamentals';
import { INVEZGO_HISTORIES, INVEZGO_MODES, isExtraSource, isInvezgoMode, type ExtraSource, type InvezgoView } from '../../shared/invezgo';
import type { AppStatus, SettingsView } from '../../shared/ipc';
import { ORDERFLOW_LIQUID_COUNTS, ORDERFLOW_ON_MODE, isOrderflowMode, type OrderflowView } from '../../shared/orderflow';
import { isMainProvider, isProviderId, providerInfo, providerLabel, PROVIDERS, type ProviderId } from '../../shared/providers';
import { SECTOR_MIN_VALUES } from '../../shared/sectors';
import { api } from '../api';
import { DataNoticeDialog } from '../DataNoticeDialog';
import { errorText } from '../format';
import {
  FLOW_MODE_NOTE, HISTORY_LABEL, LIQUID_LABEL, MODE_LABEL, classificationText, coverageText, estimateText, flowCoverageText, lastRunText,
  liquidText,
} from './arthara-text';
import {
  COST_DIALOG_AGREE, COST_DIALOG_TITLE, FUNDAMENTALS_SECTORS_NOTE, INTRADAY_STORE_DETAIL, INTRADAY_STORE_LABEL, INTRADAY_STORE_NEEDS_PRO,
  INTRADAY_STORE_SHORT, INTRADAY_STORE_STOPPED, INTRADAY_STORE_UNOPENED, costDialogParagraphs, etaText, fundamentalsCostText, fundamentalsLackText,
  fundamentalsStatusText, intradayStoreProgressText, intradayStoreSummaryText, noKeyText,
} from './data-text';
import { flowStatusText } from './flow-text';
import { INVEZGO_MODE_LABEL, SOURCE_NOTE, invezgoEstimateText, invezgoHistoryLabel, invezgoLastRunText, invezgoStoredText } from './invezgo-text';
import {
  LIQUID_COUNT_LABEL, ORDERFLOW_ADDON_NOTE, ORDERFLOW_NOTE, addonCollectionText, collectionText, historyText, orderflowEstimateText,
  orderflowLastRunText, orderflowStoredText,
} from './orderflow-text';
import { askBefore, type Ask, type CostChange } from './planned';

type Props = {
  settings: SettingsView; status?: AppStatus | null; onSettings(s: SettingsView): void;
  /** The status's word for the active price provider's notice, newer than `settings` when it was agreed to at start-up. */
  noticeAccepted?: boolean;
};

/** A change waiting for "Save anyway". */
type Pending = { ask: Ask; save: () => Promise<SettingsView> };

/**
 * Saves a setting through `api`, showing a rejection in the row's own line. `guarded` first asks `askBefore`: a change that
 * would cost more than is left above the reserve, or that cannot be priced, waits in `pending` for the dialog.
 */
function useSaver(settings: SettingsView, onSettings: (s: SettingsView) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  function run(call: () => Promise<SettingsView>) {
    setBusy(true);
    call().then(
      s => { onSettings(s); setError(null); },
      e => setError(errorText(e)),
    ).finally(() => setBusy(false));
  }
  function guarded(change: CostChange, save: () => Promise<SettingsView>) {
    const ask = askBefore(settings, change);
    if (ask === null) run(save); else setPending({ ask, save });
  }
  const dialog = pending === null ? null : (
    <DataNoticeDialog title={COST_DIALOG_TITLE} paragraphs={costDialogParagraphs(pending.ask, dataProvider(pending.ask.provider).name)}
      agreeLabel={COST_DIALOG_AGREE} onCancel={() => setPending(null)}
      onAgree={async () => {
        const s = await pending.save();
        setPending(null);
        setError(null);
        onSettings(s);
      }} />
  );
  return { busy, error, setError, run, guarded, dialog };
}

/** Reads the settings again when a run ends: sessions were stored, so the row's lines moved. */
function useRefreshAfter(running: boolean, onSettings: (s: SettingsView) => void, onError: (m: string) => void) {
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running) api.getSettings().then(onSettings, e => onError(errorText(e)));
    was.current = running;
  }, [running, onSettings, onError]);
}

function Row({ kind, children }: { kind: Parameters<typeof dataKind>[0]; children: ReactNode }) {
  return (
    <div className="data-row" data-testid={`data-${kind}`}>
      <h4>{dataKind(kind).label}</h4>
      {children}
    </div>
  );
}

/**
 * Prices: the provider syncs download from. Switching to one whose data notice is not agreed to asks first;
 * Cancel keeps the current one. Its token is under Providers.
 */
function PricesRow({ settings, onSettings, noticeAccepted }: Props) {
  const { busy, error, run } = useSaver(settings, onSettings);
  const [asking, setAsking] = useState<ProviderId | null>(null);
  const info = providerInfo(settings.provider);
  const { name } = info;
  const accepted = (id: ProviderId) => settings.acceptedNotices.includes(id) || (id === settings.provider && noticeAccepted === true);
  const missing = [
    !info.has.fundamentals && 'market cap, EPS and dividend yield (the Screener leaves them blank)',
    !info.has.sectors && 'sectors (the Sectors tab stays empty)',
    !info.has.live && 'live quotes (Sync now during the session stores no live bars)',
  ].filter(Boolean);

  function choose(id: ProviderId) {
    if (accepted(id)) run(() => api.setProvider(id)); else setAsking(id);
  }

  // Agreed, then switched: the dialog closes once both are done, and a rejected switch shows here, not in the dialog.
  async function agree(id: ProviderId) {
    const view = await api.acceptDataNotice(id);
    setAsking(null);
    if (id === settings.provider) onSettings(view); else run(() => api.setProvider(id));
  }

  return (
    <Row kind="prices">
      <div className="settings-row">
        <select aria-label="Data provider" value={settings.provider} disabled={busy}
          onChange={e => { const id = e.target.value; if (isProviderId(id)) choose(id); }}>
          {PROVIDERS.filter(p => isMainProvider(p.id)).map(p => <option key={p.id} value={p.id}>{providerLabel(p)}</option>)}
        </select>
        <span className="settings-note">Switching the provider starts a sync. EODHD also serves US stocks.</span>
      </div>
      {!accepted(settings.provider) && (
        <p className="settings-error">Chartwizard downloads nothing from {name} until you agree to its data notice. Read it under Providers.</p>
      )}
      {info.tokenEnv !== null && !settings.hasToken && <p className="settings-note">{noKeyText(name).replace(' key ', ' token ')}</p>}
      {missing.length > 0 && <p className="settings-note">{name} has no {missing.join('; no ')}.</p>}
      {info.experimental && (
        <p className="settings-note">A first sync, or one after switching, downloads each stock&apos;s full history, one request a stock.</p>
      )}
      {error !== null && <p className="settings-error">{error}</p>}
      {asking !== null && <DataNoticeDialog title={DATA_NOTICE_TITLE} paragraphs={dataNoticeParagraphs(asking)} onAgree={() => agree(asking)} onCancel={() => setAsking(null)} />}
    </Row>
  );
}

const CRYPTO_LIST: Readonly<Record<'crypto' | 'eodhd', readonly (readonly [string, string])[]>> = {
  crypto: [
    ['Daily and intraday prices', 'Binance + OKX'],
    ['Live price and trades', 'Binance + OKX'],
    ['Order book', 'Binance + OKX'],
    ['Buy and sell volume (Delta)', 'Binance'],
    ['Broker summary and foreign flow', 'Not available for crypto'],
    ['Order-flow levels and big trades', 'Not available for crypto'],
  ],
  eodhd: [
    ['Daily prices', 'EODHD'],
    ['Live price and trades', 'Needs Binance + OKX'],
    ['Order book', 'Needs Binance + OKX'],
    ['Buy and sell volume (Delta)', 'Needs Binance + OKX'],
    ['Broker summary and foreign flow', 'Not available for crypto'],
    ['Order-flow levels and big trades', 'Not available for crypto'],
  ],
};

/** What picking `v` for crypto does: save it, ask for Binance + OKX's data notice first, or nothing. */
export function cryptoChoice(v: string, accepted: boolean): 'crypto' | 'eodhd' | 'ask' | null {
  if (v === 'crypto') return accepted ? 'crypto' : 'ask';
  return v === 'eodhd' ? 'eodhd' : null;
}

/**
 * Crypto prices: the provider the CC pairs download from. Binance + OKX serves only CC codes, so it has this pick of its
 * own and never appears in the Prices row. Picking it asks for its data notice first, as the Prices row does.
 */
function CryptoPricesRow({ settings, onSettings }: Props) {
  const { busy, error, run } = useSaver(settings, onSettings);
  const [asking, setAsking] = useState(false);
  const shown = cryptoSourceShown(settings.cryptoProvider, settings.acceptedNotices, settings.provider);
  const accepted = settings.acceptedNotices.includes('crypto');
  const eodhdName = providerInfo('eodhd').name;
  const list = shown === 'crypto' || shown === 'eodhd' ? CRYPTO_LIST[shown] : null;

  function choose(v: string) {
    const todo = cryptoChoice(v, accepted);
    if (todo === 'ask') setAsking(true);
    else if (todo !== null) run(() => api.setCryptoProvider(todo));
  }

  async function agree(): Promise<void> {
    setAsking(false);
    run(async () => {
      await api.acceptDataNotice('crypto');
      return api.setCryptoProvider('crypto');
    });
  }

  return (
    <div className="data-row" data-testid="data-crypto">
      <h4>Crypto prices</h4>
      <div className="settings-row">
        <select data-testid="crypto-provider" aria-label="Crypto prices provider" value={shown} disabled={busy}
          onChange={e => choose(e.target.value)}>
          {shown === '' && <option value="">Not set up</option>}
          <option value="crypto">{providerInfo('crypto').name}</option>
          <option value="eodhd">{eodhdName} (daily bars only)</option>
        </select>
      </div>
      {shown === 'crypto' && !accepted && (
        <p className="settings-error" data-testid="crypto-notice-needed">
          Chartwizard downloads no crypto until you agree to its data notice.{' '}
          <button type="button" className="link-button" onClick={() => setAsking(true)}>Read the data notice</button>
        </p>
      )}
      {shown === 'crypto' && (
        <p className="settings-note">
          No key needed. Each coin comes from Binance, or from OKX when Binance does not have it. Some internet providers block these exchanges.
        </p>
      )}
      {shown === 'eodhd' && settings.provider === 'eodhd' && !settings.hasToken && (
        <p className="settings-note" data-testid="crypto-no-key">{noKeyText(eodhdName).replace(' key ', ' token ')}</p>
      )}
      {list !== null && (
        <ul className="crypto-list" data-testid="crypto-list">
          {list.map(([what, where]) => <li key={what}><span>{what}</span><span>{where}</span></li>)}
        </ul>
      )}
      {error !== null && <p className="settings-error">{error}</p>}
      {asking && <DataNoticeDialog title={DATA_NOTICE_TITLE} paragraphs={dataNoticeParagraphs('crypto')} onAgree={agree} onCancel={() => setAsking(false)} />}
    </div>
  );
}

/**
 * Intraday prices for charts: Yahoo, or the add-on. Shown only while the developer switch is on. The intraday scanner stays on
 * Yahoo whatever this says.
 */
function IntradayRow({ settings, onSettings }: Props) {
  const { busy, error, run } = useSaver(settings, onSettings);
  const source = settings.intradaySource;
  return (
    <div className="data-row" data-testid="data-intraday">
      <h4>Intraday prices</h4>
      <div className="settings-row">
        <select data-testid="intraday-source" aria-label="Intraday prices provider" value={source} disabled={busy}
          onChange={e => { const v = e.target.value; if (isIntradaySource(v) && v !== source) run(() => api.setIntradaySource(v)); }}>
          <option value="yahoo">{providerInfo('yahoo').name}</option>
          <option value="artharaAddon">{dataProvider('artharaAddon').name}</option>
        </select>
        {source === 'artharaAddon' && <span className="data-cost" data-testid="intraday-credit">{ADDON_ATTRIBUTION}</span>}
      </div>
      <p className="settings-note">Intraday charts only. The intraday scanner always uses Yahoo Finance.</p>
      {error !== null && <p className="settings-error">{error}</p>}
    </div>
  );
}

/** Keeps 5m and 1h intraday bars on this PC: an opt-in switch that needs Pro Research and the store opened. */
function IntradayStoreRow({ settings, status, onSettings }: Props) {
  const { busy, error, run } = useSaver(settings, onSettings);
  const store = settings.intradayStore;
  const st = status?.intradayStore;
  const running = st?.running === true;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, [running]);
  const note = store.available
    ? store.refusal
    : store.refusal === INTRADAY_STORE_UNOPENED ? store.refusal : INTRADAY_STORE_NEEDS_PRO;
  const summary = intradayStoreSummaryText(store);
  const eta = running && st !== undefined ? etaText(st.done, st.total, st.startedAt, now) : '';
  const progress = running && st !== undefined ? intradayStoreProgressText(st.done, st.total, eta) : '';
  const pct = running && st !== undefined && st.total > 0 ? Math.min(100, Math.max(0, Math.round((st.done / st.total) * 100))) : 0;
  const lastRun = store.lastRun;
  const stopped = !running && lastRun !== null && lastRun.ended === 'aborted' && lastRun.message !== null && lastRun.message !== ''
    ? INTRADAY_STORE_STOPPED(lastRun.message) : null;
  return (
    <div className="data-row" data-testid="data-intraday-store">
      <div className="store-head">
        <h4>{INTRADAY_STORE_LABEL}</h4>
        <button type="button" role="switch" aria-checked={store.enabled} aria-label="Store intraday history" data-testid="intraday-store"
          className="store-switch" disabled={busy || !store.available}
          onClick={() => run(() => api.setIntradayStore(!store.enabled))}>
          <span className="switch-track" aria-hidden="true"><span className="switch-thumb" /></span>
        </button>
      </div>
      <p className="settings-note">
        {INTRADAY_STORE_SHORT}{' '}
        <span className="store-info" title={INTRADAY_STORE_DETAIL} aria-label={INTRADAY_STORE_DETAIL} data-testid="intraday-store-info">ⓘ</span>
      </p>
      {note !== null && <p className="settings-note" data-testid="intraday-store-note">{note}</p>}
      {running && st !== undefined ? (
        <div className="store-progress" role="progressbar" aria-valuemin={0} aria-valuemax={st.total} aria-valuenow={st.done}
          data-testid="intraday-store-progress">
          <div className="store-progress-track"><div className="store-progress-fill" style={{ width: `${pct}%` }} /></div>
          <span className="store-progress-text">{progress}</span>
        </div>
      ) : (
        <>
          {summary !== '' && <p className="settings-note" data-testid="intraday-store-summary">{summary}</p>}
          {stopped !== null && <p className="settings-note" data-testid="intraday-store-stopped">{stopped}</p>}
        </>
      )}
      {error !== null && <p className="settings-error">{error}</p>}
    </div>
  );
}

/**
 * Fundamentals and sectors: the price provider's own, or Arthara's (Financials requests). Picking Arthara is asked about when it
 * does not fit what is left of Financials above its reserve; going back saves at once.
 */
function FundamentalsRow({ settings, onSettings, view }: Props & { view: FundamentalsView }) {
  const saver = useSaver(settings, onSettings);
  const { arthara } = settings;
  const hasKey = arthara?.hasKey ?? false;
  const info = providerInfo(settings.provider);
  const arthName = dataProvider('arthara').name;

  function choose(value: string) {
    if (!isFundamentalsSource(value) || value === view.source) return;
    saver.guarded({ kind: 'fundamentalsSource', to: value }, () => api.setFundamentalsSource(value));
  }

  return (
    <Row kind="fundamentals">
      <div className="settings-row">
        <select data-testid="fundamentals-source" aria-label="Fundamentals and sectors provider" value={view.source} disabled={saver.busy}
          onChange={e => choose(e.target.value)}>
          {FUNDAMENTALS_SOURCES.map(id => (
            <option key={id} value={id}>{id === 'prices' ? 'Same as prices' : `${arthName}${hasKey ? '' : ' (no key)'}`}</option>
          ))}
        </select>
        {view.source === 'arthara' && (
          <span className="data-cost" data-testid="fundamentals-cost">{hasKey ? fundamentalsCostText(view) : noKeyText(arthName)}</span>
        )}
      </div>
      {view.source === 'arthara' ? (
        hasKey ? (
          <>
            <p className="settings-note" data-testid="fundamentals-status">{fundamentalsStatusText(view, arthara?.universe ?? 0)}</p>
            <p className="settings-note" data-testid="fundamentals-sectors">{FUNDAMENTALS_SECTORS_NOTE}</p>
          </>
        ) : <p className="settings-note">Until then the price provider&apos;s figures are used.</p>
      ) : <p className="settings-note">{fundamentalsLackText(info.name, info.has)}</p>}
      {saver.error !== null && <p className="settings-error">{saver.error}</p>}
      {saver.dialog}
    </Row>
  );
}

/** Foreign flow (estimated): idx.co.id or nobody. Picking idx.co.id asks for its notice every time; Off is immediate and keeps the stored days. */
function FlowRow({ settings, status, onSettings }: Props) {
  const flow = status?.flow ?? settings.flow;
  const { busy, error, setError, run } = useSaver(settings, onSettings);
  const [asking, setAsking] = useState(false);

  async function agree() {
    const s = await api.enableForeignFlow();
    setAsking(false);
    setError(null);
    onSettings(s);
  }

  return (
    <Row kind="flowEstimate">
      <div className="settings-row">
        <select data-testid="flow-source" aria-label="Foreign flow (estimated) provider" value={flow.enabled ? 'idx' : 'off'} disabled={busy}
          onChange={e => { if (e.target.value === 'idx') setAsking(true); else run(() => api.disableForeignFlow()); }}>
          <option value="off">Off</option>
          <option value="idx">{dataProvider('idx').name}</option>
        </select>
        <span className="settings-note">Free. Experimental.</span>
      </div>
      <p className="settings-note">Daily foreign buying and selling of each IDX stock, from idx.co.id. Rupiah amounts are estimates.</p>
      <p className="settings-note" data-testid="flow-status">{flowStatusText(flow)}</p>
      {error !== null && <p className="settings-error">{error}</p>}
      {asking && <DataNoticeDialog title={FLOW_NOTICE_TITLE} paragraphs={flowNoticeParagraphs()} onAgree={agree} onCancel={() => setAsking(false)} />}
    </Row>
  );
}

type Saver = ReturnType<typeof useSaver>;

/** What is stored of broker summary and foreign flow. With no broker coverage but some flow coverage only the flow text shows, not "Nothing collected yet.". */
function artharaCoverageText(arthara: ArtharaView): string {
  return arthara.brokers.stocks === 0 && arthara.flow.stocks > 0
    ? flowCoverageText(arthara.flow)
    : [coverageText(arthara.brokers), flowCoverageText(arthara.flow)].filter(t => t !== '').join(' ');
}

/** What a mode costs through the add-on: nothing on top of its plan. */
const ADDON_INCLUDED = 'Included with the add-on';

/**
 * Arthara's settings of broker summary and exact foreign flow, as they were in its own section. `addon`: the add-on collects them,
 * so no key is needed and no mode costs Market requests.
 */
function ArtharaOptions({ view, saver, addon = false }: { view: ArtharaView; saver: Saver; addon?: boolean }) {
  const { settings, hasKey } = view;
  const off = saver.busy || (!hasKey && !addon);
  const cost = (n: number): string => (addon ? ADDON_INCLUDED : estimateText(n));
  const save = (patch: Partial<ArtharaSettings>) => () => api.setArtharaSettings(patch);
  return (
    <>
      <label className="settings-row">
        <span>Broker summary</span>
        <select data-testid="arthara-brokers-mode" value={settings.brokersMode} disabled={off}
          onChange={e => { const m = e.target.value; if (isArtharaMode(m)) saver.guarded({ kind: 'artharaMode', field: 'brokersMode', to: m }, save({ brokersMode: m })); }}>
          {ARTHARA_MODES.map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
        <span className="settings-note" data-testid="arthara-estimate">{cost(view.estimates[settings.brokersMode])}</span>
      </label>
      <label className="settings-row">
        <span>Foreign flow</span>
        <select data-testid="arthara-flow-mode" value={settings.flowMode} disabled={off}
          onChange={e => { const m = e.target.value; if (isArtharaMode(m)) saver.guarded({ kind: 'artharaMode', field: 'flowMode', to: m }, save({ flowMode: m })); }}>
          {ARTHARA_MODES.map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
        <span className="settings-note" data-testid="arthara-flow-estimate">{cost(view.estimates[settings.flowMode])}</span>
      </label>
      <p className="settings-note">{FLOW_MODE_NOTE}</p>
      <label className="settings-row">
        <span>Liquid means</span>
        <select data-testid="arthara-liquid" value={settings.liquidMin} disabled={off}
          onChange={e => { const v = SECTOR_MIN_VALUES.find(x => String(x) === e.target.value); if (v !== undefined) saver.run(save({ liquidMin: v })); }}>
          {SECTOR_MIN_VALUES.map(v => <option key={v} value={v}>{LIQUID_LABEL[v]}</option>)}
        </select>
        <span className="settings-note">{liquidText(view.liquid, view.universe)}</span>
      </label>
      <label className="settings-row">
        <span>Broker history</span>
        <select data-testid="arthara-history" value={settings.history} disabled={off}
          onChange={e => { const h = BROKER_HISTORIES.find(x => String(x) === e.target.value); if (h !== undefined) saver.guarded({ kind: 'artharaHistory', to: h }, save({ history: h })); }}>
          {BROKER_HISTORIES.map(h => <option key={h} value={h}>{HISTORY_LABEL[h]}</option>)}
        </select>
      </label>
    </>
  );
}

/** Invezgo's settings of broker summary, as they were in its own part. */
function InvezgoOptions({ view, saver }: { view: InvezgoView; saver: Saver }) {
  const { settings, hasKey } = view;
  const off = saver.busy || !hasKey;
  return (
    <>
      <label className="settings-row">
        <span>Collect</span>
        <select data-testid="invezgo-mode" value={settings.mode} disabled={off}
          onChange={e => { const m = e.target.value; if (isInvezgoMode(m)) saver.guarded({ kind: 'invezgoMode', to: m }, () => api.setInvezgoSettings({ mode: m })); }}>
          {INVEZGO_MODES.map(m => <option key={m} value={m}>{INVEZGO_MODE_LABEL[m]}</option>)}
        </select>
        <span className="settings-note" data-testid="invezgo-estimate">{invezgoEstimateText(settings.mode, view)}</span>
      </label>
      <p className="settings-note">
        A run reads every broker of a session, so each session costs the same whatever the number of stocks. Sessions are read after
        18:30 WIB, newest first, then back through the history.
      </p>
      <label className="settings-row">
        <span>History</span>
        <select data-testid="invezgo-history" value={settings.history} disabled={off}
          onChange={e => {
            const h = INVEZGO_HISTORIES.find(x => String(x) === e.target.value);
            if (h !== undefined) saver.guarded({ kind: 'invezgoHistory', to: h }, () => api.setInvezgoSettings({ history: h }));
          }}>
          {INVEZGO_HISTORIES.map(h => <option key={h} value={h}>{invezgoHistoryLabel(h, view.historyCost[h])}</option>)}
        </select>
      </label>
    </>
  );
}

/**
 * Broker summary and exact foreign flow: one source at a time. The picker is always enabled, as the source choice was; the
 * source's own settings need its key.
 */
function BrokersRow({ settings, status, onSettings }: Props) {
  const saver = useSaver(settings, onSettings);
  const { arthara, invezgo, extraSource: source } = settings;
  useRefreshAfter((status?.arthara.running ?? false) || (status?.invezgo.running ?? false), onSettings, saver.setError);
  const offered: { id: ExtraSource; hasKey: boolean }[] = [];
  if (arthara !== null) offered.push({ id: 'arthara', hasKey: arthara.hasKey });
  if (invezgo !== null) offered.push({ id: 'invezgo', hasKey: invezgo.hasKey });
  // Hidden unless the developer switch is on.
  if (settings.artharaAddonEnabled) offered.push({ id: 'artharaAddon', hasKey: true });
  const name = dataProvider(source).name;

  function choose(value: string) {
    if (!isExtraSource(value) || value === source) return;
    saver.guarded({ kind: 'source', to: value }, () => api.setExtraSource(value));
  }

  /** What the row shows of the chosen source: its cost a month, whether anything is stored, its lines and its settings. */
  let cost = noKeyText(name), empty = true, hasKey = false;
  let lines: ReactNode = null, options: ReactNode = null;
  if (source === 'arthara' && arthara !== null) {
    hasKey = arthara.hasKey;
    if (hasKey) cost = estimateText(arthara.estimates[arthara.settings.brokersMode] + arthara.estimates[arthara.settings.flowMode]);
    empty = arthara.brokers.stocks === 0 && arthara.flow.stocks === 0;
    const coverage = artharaCoverageText(arthara);
    lines = (
      <>
        <p className="settings-note" data-testid="arthara-coverage">{coverage}</p>
        <p className="settings-note" data-testid="arthara-last-run">{lastRunText(status?.arthara.lastAttempt ?? arthara.lastAttempt)}</p>
        {hasKey && <p className="settings-note" data-testid="arthara-classification">{classificationText(arthara.classificationAt)}</p>}
      </>
    );
    options = <ArtharaOptions view={arthara} saver={saver} />;
  } else if (source === 'invezgo' && invezgo !== null) {
    hasKey = invezgo.hasKey;
    if (hasKey) cost = invezgoEstimateText(invezgo.settings.mode, invezgo);
    empty = invezgo.stored.sessions === 0;
    lines = (
      <>
        <p className="settings-note" data-testid="invezgo-stored">{invezgoStoredText(invezgo.stored)}</p>
        <p className="settings-note" data-testid="invezgo-last-run">{invezgoLastRunText(status?.invezgo.lastAttempt ?? invezgo.lastAttempt)}</p>
      </>
    );
    options = <InvezgoOptions view={invezgo} saver={saver} />;
  } else if (source === 'artharaAddon') {
    cost = 'included with the add-on';
    if (arthara !== null) {
      // The add-on fills the same tables as the own key, with the same collection settings and no key of the user's.
      hasKey = true;
      empty = arthara.brokers.stocks === 0 && arthara.flow.stocks === 0;
      const coverage = artharaCoverageText(arthara);
      lines = (
        <>
          <p className="settings-note" data-testid="arthara-coverage">{coverage}</p>
          <p className="settings-note" data-testid="arthara-last-run">{lastRunText(status?.arthara.lastAttempt ?? arthara.lastAttempt)}</p>
        </>
      );
      options = <ArtharaOptions view={arthara} saver={saver} addon />;
    }
  }

  return (
    <Row kind="brokers">
      <div className="settings-row">
        <select data-testid="extra-source" aria-label="Broker summary and exact foreign flow provider" value={source} disabled={saver.busy}
          onChange={e => choose(e.target.value)}>
          {offered.map(o => <option key={o.id} value={o.id}>{dataProvider(o.id).name}{o.hasKey ? '' : ' (no key)'}</option>)}
        </select>
        <span className="data-cost" data-testid="brokers-cost">{cost}</span>
      </div>
      <p className="settings-note">{SOURCE_NOTE}</p>
      {lines}
      {options !== null && (
        <details open={hasKey && empty} data-testid="brokers-options">
          <summary>Options</summary>
          {options}
        </details>
      )}
      {saver.error !== null && <p className="settings-error">{saver.error}</p>}
      {saver.dialog}
    </Row>
  );
}

/**
 * Order flow: Off, Invezgo, or the add-on (R17; offered only while the developer switch is on). Invezgo's pick needs its key, as
 * its Collect control did; the add-on's needs none. Picking a source while order flow is off turns it on.
 */
function OrderflowRow({ settings, view, invezgo, status, onSettings }: Props & { view: OrderflowView; invezgo: InvezgoView }) {
  const saver = useSaver(settings, onSettings);
  useRefreshAfter(status?.orderflow.running ?? false, onSettings, saver.setError);
  const { mode, liquidCount } = view.settings;
  const addonOffered = settings.artharaAddonEnabled;
  const fromAddon = view.source === 'artharaAddon';
  const addonActive = fromAddon && mode !== 'off';
  const pick = mode === 'off' ? 'off' : view.source;
  const off = saver.busy || (!invezgo.hasKey && !addonOffered);
  const countOff = saver.busy || !invezgo.hasKey;
  const history = fromAddon ? '' : historyText(view);

  function choose(value: string) {
    if (value === pick) return;
    if (value === 'off') saver.run(() => api.setOrderflowSettings({ mode: 'off' }));
    else if (value === 'artharaAddon') saver.run(() => api.setOrderflowSource('artharaAddon'));
    else if (value === 'invezgo') {
      const m = isOrderflowMode(mode) && mode !== 'off' ? mode : ORDERFLOW_ON_MODE;
      saver.guarded({ kind: 'orderflowMode', to: m }, () => api.setOrderflowSource('invezgo'));
    }
  }

  return (
    <Row kind="orderflow">
      <div className="settings-row">
        <select data-testid="orderflow-mode" aria-label="Order flow provider" value={pick} disabled={off} onChange={e => choose(e.target.value)}>
          <option value="off">Off</option>
          <option value="invezgo">{dataProvider('invezgo').name}{invezgo.hasKey || !addonOffered ? '' : ' (no key)'}</option>
          {addonOffered && <option value="artharaAddon">{dataProvider('artharaAddon').name}</option>}
        </select>
        <span className="data-cost" data-testid="orderflow-estimate">{addonActive ? 'included with the add-on' : orderflowEstimateText(view)}</span>
      </div>
      {!invezgo.hasKey && (pick === 'invezgo' || !addonOffered) && <p className="settings-note">{noKeyText(dataProvider('invezgo').name)}</p>}
      <p className="settings-note">{addonActive ? ORDERFLOW_ADDON_NOTE : ORDERFLOW_NOTE}</p>
      {addonActive && <p className="settings-note" data-testid="orderflow-collection">{addonCollectionText(view.universe)}</p>}
      {history !== '' && <p className="settings-note" data-testid="orderflow-history">{history}</p>}
      <p className="settings-note" data-testid="orderflow-stored">{orderflowStoredText(view.stored)}</p>
      {!addonActive && <p className="settings-note" data-testid="orderflow-last-run">{orderflowLastRunText(status?.orderflow.lastAttempt ?? view.lastAttempt)}</p>}
      {!addonActive && (
        <details open={mode !== 'off' && view.stored.stockSessions === 0} data-testid="orderflow-options">
          <summary>Options</summary>
          <label className="settings-row">
            <span>Stocks</span>
            <select data-testid="orderflow-liquid" value={liquidCount} disabled={countOff}
              onChange={e => {
                const n = ORDERFLOW_LIQUID_COUNTS.find(x => String(x) === e.target.value);
                if (n !== undefined) saver.guarded({ kind: 'orderflowCount', to: n }, () => api.setOrderflowSettings({ liquidCount: n }));
              }}>
              {ORDERFLOW_LIQUID_COUNTS.map(n => <option key={n} value={n}>{LIQUID_COUNT_LABEL[n]}</option>)}
            </select>
            <span className="settings-note" data-testid="orderflow-collection">{collectionText(view)}</span>
          </label>
          <p className="settings-note">A stock outside the collection gets its last 20 sessions when you open its chart.</p>
        </details>
      )}
      {saver.error !== null && <p className="settings-error">{saver.error}</p>}
      {saver.dialog}
    </Row>
  );
}

export function DataSection(p: Props) {
  const { arthara, invezgo, orderflow, fundamentals } = p.settings;
  return (
    <section className="settings-section">
      <h2>Data</h2>
      <p className="settings-note">What is collected, and which provider supplies it. Keys, plans and reserves are under Providers, above.</p>
      <section className="data-group" data-testid="data-group-idx">
        <h3>IDX stocks</h3>
        <PricesRow {...p} />
        {p.settings.artharaAddonEnabled && <IntradayRow {...p} />}
        <IntradayStoreRow {...p} />
        {fundamentals !== null && <FundamentalsRow {...p} view={fundamentals} />}
        <FlowRow {...p} />
        {(arthara !== null || invezgo !== null) && <BrokersRow {...p} />}
        {orderflow !== null && invezgo !== null && <OrderflowRow {...p} view={orderflow} invezgo={invezgo} />}
      </section>
      <section className="data-group" data-testid="data-group-crypto">
        <h3>Crypto</h3>
        <CryptoPricesRow {...p} />
      </section>
      <section className="data-group" data-testid="data-group-other">
        <h3>US &amp; other</h3>
        <p className="settings-note" data-testid="us-source">
          {p.settings.provider === 'eodhd'
            ? 'Daily prices: EODHD, the provider picked under IDX stocks → Prices.'
            : 'US charts need EODHD as the price provider. Choose it under IDX stocks → Prices.'}
        </p>
        <p className="settings-note">Intraday and live prices are not offered for US stocks.</p>
      </section>
    </section>
  );
}
