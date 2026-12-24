// The settings tab: licence, AI agents (MCP), the providers and the data each supplies, auto-sync time, engine thresholds, pattern cache, database backup, updates and About.
// Every rejected `api` call shows `errorText(e)`; the token is never shown, logged or put in a message (only `tokenMask` is).
import { memo, useEffect, useRef, useState, type FormEvent } from 'react';
import { DEFAULTS } from '../../engine/index';
import type { AppStatus, SettingsView } from '../../shared/ipc';
import { api } from '../api';
import { errorText } from '../format';
import { CandleOutlineChoice, ClearLinesChoice, ThemeChoices } from '../ThemePicker';
import { AccountSection } from './AccountSection';
import { AddonsSection } from './AddonsSection';
import { ArtharaAddonSection } from './ArtharaAddonSection';
import { LicenseSection } from './LicenseSection';
import { LiveBridgeSection } from './LiveBridgeSection';
import { DataSection } from './DataSection';
import { ProvidersSection } from './ProvidersSection';
import { AlertsSection } from './AlertsSection';
import { McpSection } from './McpSection';
import { UpdatesSection } from './UpdatesSection';
import { buildOverrides, configFields, fieldText, initialEdits, type ConfigField } from './thresholds';
import './settings.css';

export { saveTokenAndClear } from './token';

type SectionProps = { settings: SettingsView; onSettings(s: SettingsView): void };

const TRADINGVIEW_URL = 'https://www.tradingview.com/';

/** The fields by group, in the order the groups first appear. */
const GROUPS: { group: string; fields: ConfigField[] }[] = [];
for (const f of configFields(DEFAULTS)) {
  const entry = GROUPS.find(g => g.group === f.group);
  if (entry) entry.fields.push(f); else GROUPS.push({ group: f.group, fields: [f] });
}

/** The setting's name inside its group: `double.peakTolAtr` → `peakTolAtr`, `candleSettings.BodyDoji.factor` → `BodyDoji.factor`. */
const fieldLabel = (f: ConfigField) => (f.group === 'general' ? f.path : f.path.slice(f.group.length + 1));

const submitWith = (action: () => void) => (e: FormEvent) => { e.preventDefault(); action(); };

function AutoSyncSection({ settings, onSettings }: SectionProps) {
  const [time, setTime] = useState(settings.autoSyncTime);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // An edit is saved with the button, not on each change: a time box passes through other times while it is typed into.
  function save() {
    setBusy(true);
    api.setAutoSyncTime(time).then(
      view => { onSettings(view); setError(null); },
      e => setError(errorText(e)),
    ).finally(() => setBusy(false));
  }

  return (
    <section className="settings-section">
      <h2>Auto-sync</h2>
      <form className="settings-row" onSubmit={submitWith(save)}>
        <input type="time" min="17:00" aria-label="Auto-sync time" value={time} onChange={e => setTime(e.target.value)} />
        <button type="submit" className="btn btn-primary" disabled={busy || time === '' || time === settings.autoSyncTime}>Save</button>
      </form>
      <p className="settings-note">WIB, weekdays, 17:00 or later; checked at start-up and every 10 minutes</p>
      {error !== null && <p className="settings-error">{error}</p>}
    </section>
  );
}

function ThresholdsSection({ settings, onSettings }: SectionProps) {
  // Every field starts from its current text, so saving again keeps the overrides saved before,
  // and a field edited back to its default is dropped (buildOverrides skips values equal to the default).
  const [edits, setEdits] = useState(() => initialEdits(DEFAULTS, settings.engineOverrides));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function submit(overrides: SettingsView['engineOverrides']) {
    setBusy(true);
    api.setEngineOverrides(overrides).then(
      view => { onSettings(view); setEdits(initialEdits(DEFAULTS, view.engineOverrides)); setError(null); },
      e => setError(errorText(e)),   // e.g. a bar count that is not a whole number: that rule lives in the main process
    ).finally(() => setBusy(false));
  }

  function save() {
    const { overrides, errors } = buildOverrides(DEFAULTS, edits);
    setFieldErrors(errors);
    if (Object.keys(errors).length === 0) submit(overrides);
  }

  function reset() {
    setFieldErrors({});
    submit({});   // an empty object removes the stored overrides, which keeps the plain engine version for the pattern cache
  }

  return (
    <section className="settings-section">
      <h2>Engine thresholds</h2>
      <p className="settings-note">Saving rescans all patterns.</p>
      {error !== null && <p className="settings-error">{error}</p>}
      <form onSubmit={submitWith(save)}>
        {GROUPS.map(({ group, fields }) => (
          <details key={group} open={group === 'general'}>
            <summary>{group}</summary>
            <div className="threshold-grid">
              {fields.map(f => (
                <label key={f.path}>
                  <span className="threshold-name">{fieldLabel(f)}</span>
                  <input type="text" inputMode="decimal" spellCheck={false} value={edits[f.path] ?? ''} aria-invalid={f.path in fieldErrors}
                    onChange={e => { const text = e.target.value; setEdits(prev => ({ ...prev, [f.path]: text })); }} />
                  <span className="threshold-default">default {fieldText(f, {})}</span>
                  {f.path in fieldErrors && <span className="field-error">{fieldErrors[f.path]}</span>}
                </label>
              ))}
            </div>
          </details>
        ))}
        <div className="settings-row">
          <button type="submit" className="btn btn-primary" disabled={busy}>Save thresholds</button>
          <button type="button" disabled={busy} onClick={reset}>Reset to defaults</button>
        </div>
      </form>
    </section>
  );
}

function CacheSection() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function rebuild() {
    setBusy(true);
    api.rebuildPatternCache().then(() => setError(null), e => setError(errorText(e))).finally(() => setBusy(false));
  }

  return (
    <section className="settings-section">
      <h2>Pattern cache</h2>
      <div className="settings-row"><button type="button" disabled={busy} onClick={rebuild}>Rebuild pattern cache</button></div>
      <p className="settings-note">Clears the stored patterns and scans every ticker again.</p>
      {error !== null && <p className="settings-error">{error}</p>}
    </section>
  );
}

type DbOutcome = { text: string; failed: boolean } | null;

function DatabaseSection() {
  const [outcome, setOutcome] = useState<DbOutcome>(null);
  const [busy, setBusy] = useState(false);

  function run(call: () => Promise<DbOutcome>) {
    setBusy(true);   // each button opens a dialog in the main process: one at a time
    call().catch((e): DbOutcome => ({ text: errorText(e), failed: true })).then(setOutcome).finally(() => setBusy(false));
  }

  // A canceled dialog says nothing, and 'restarting' needs no message because the app is about to relaunch.
  const backUp = () => run(async () => {
    const file = await api.backupDb();
    return file === null ? null : { text: `Saved to ${file}`, failed: false };
  });
  const restore = () => run(async () => ((await api.restoreDb()) === 'invalid' ? { text: 'Not a valid Chartwizard database.', failed: true } : null));

  return (
    <section className="settings-section">
      <h2>Database</h2>
      <div className="settings-row">
        <button type="button" disabled={busy} onClick={backUp}>Back up…</button>
        <button type="button" disabled={busy} onClick={restore}>Restore…</button>
      </div>
      {outcome !== null && <p className={outcome.failed ? 'settings-error' : 'settings-status'}>{outcome.text}</p>}
    </section>
  );
}

function AppearanceSection() {
  return (
    <section className="settings-section">
      <h2>Appearance</h2>
      <ThemeChoices />
      <CandleOutlineChoice />
      <p className="settings-note">Applies to the whole app at once; also in the header's palette menu</p>
      <ClearLinesChoice />
    </section>
  );
}

function AboutSection({ appVersion }: { appVersion: string }) {
  const [notices, setNotices] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.getNotices().then(
      text => { if (live) setNotices(text); },
      e => { if (live) setError(errorText(e)); },
    );
    return () => { live = false; };
  }, []);

  return (
    <section className="settings-section">
      <h2>About</h2>
      <p>{`Chartwizard ${appVersion}`}</p>
      <p><a href={TRADINGVIEW_URL} target="_blank" rel="noreferrer">Charts by TradingView Lightweight Charts</a></p>
      <pre className="notices" data-testid="notices">{notices ?? error ?? 'Loading…'}</pre>
    </section>
  );
}

export const SettingsTab = memo(function SettingsTab({ status }: { status: AppStatus | null }) {
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState('settings-account');
  const [accountTick, setAccountTick] = useState(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const bumpAccount = () => setAccountTick(t => t + 1);

  const addonSyncKey = status === null ? null : `${status.addonServes ? 1 : 0}|${status.addonIntraday ? 1 : 0}|${status.extraSource}`;

  useEffect(() => {
    let live = true;
    api.getSettings().then(
      s => { if (live) setSettings(s); },
      e => { if (live) setLoadError(errorText(e)); },
    );
    return () => { live = false; };
  }, [addonSyncKey]);

  const sections = [
    {
      group: 'Account & Add-ons',
      items: [
        { id: 'settings-account', label: 'Account', keywords: 'account login email otp sign in entitlements privacy uu pdp' },
        { id: 'settings-pro-research', label: 'Pro Research', keywords: 'pro research scanner backtest payment qris sumopod lynk licence license key subscription' },
        { id: 'settings-addons', label: 'Add-ons & Catalog', keywords: 'addons plugins marketplace install uninstall yahoo' },
        { id: 'settings-arthara-addon', label: 'Arthara Live', keywords: 'arthara live realtime orderbook stream partner' },
      ],
    },
    {
      group: 'Data & Sync',
      items: [
        { id: 'settings-providers', label: 'Data Providers', keywords: 'provider eodhd yahoo token api key arthara invezgo' },
        { id: 'settings-data', label: 'Market Data Sources', keywords: 'data flow foreign broker orderflow intraday fundamentals' },
        { id: 'settings-autosync', label: 'Auto-sync', keywords: 'auto sync schedule time wib daily' },
      ],
    },
    {
      group: 'Integrations',
      items: [
        { id: 'settings-mcp', label: 'AI Agents (MCP)', keywords: 'mcp claude desktop code ai agent pipe write changes paper orders' },
        { id: 'settings-alerts', label: 'Price Alerts', keywords: 'price alert alarm notification' },
        { id: 'settings-live-bridge', label: 'Local Live Bridge', keywords: 'live bridge localhost http quotes orderbook ticks' },
      ],
    },
    {
      group: 'Appearance & Engine',
      items: [
        { id: 'settings-appearance', label: 'Appearance', keywords: 'appearance theme dark light candle outline clear lines' },
        { id: 'settings-thresholds', label: 'Engine Thresholds', keywords: 'engine thresholds pattern parameters rsi atr doji' },
        { id: 'settings-cache', label: 'Pattern Cache', keywords: 'cache rebuild rescan patterns' },
      ],
    },
    {
      group: 'System',
      items: [
        { id: 'settings-database', label: 'Database Backup', keywords: 'database backup restore sqlite' },
        { id: 'settings-updates', label: 'Updates', keywords: 'updates version check install auto update' },
        { id: 'settings-about', label: 'About & Notices', keywords: 'about version notices tradingview license third party' },
      ],
    },
  ] as const;

  const q = query.trim().toLowerCase();
  const matches = (id: string): boolean => {
    if (q === '') return true;
    for (const g of sections) {
      const hit = g.items.find(i => i.id === id);
      if (hit) {
        return g.group.toLowerCase().includes(q)
          || hit.label.toLowerCase().includes(q)
          || hit.keywords.includes(q);
      }
    }
    return true;
  };

  function jumpTo(id: string) {
    setActiveId(id);
    if (q !== '') setQuery('');
    requestAnimationFrame(() => {
      const el = contentRef.current?.querySelector<HTMLElement>(`#${id}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  const scrollRafRef = useRef<number | null>(null);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  useEffect(() => () => { if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current); }, []);

  function handleContentScroll() {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const container = contentRef.current;
      if (!container) return;
      const topOffset = container.getBoundingClientRect().top + 80;
      let current = activeIdRef.current;
      for (const g of sections) {
        for (const item of g.items) {
          const el = container.querySelector<HTMLElement>(`#${item.id}`);
          if (el && el.getBoundingClientRect().top <= topOffset) {
            current = item.id;
          }
        }
      }
      if (current !== activeIdRef.current) setActiveId(current);
    });
  }

  if (settings === null) {
    return (
      <div className="settings-tab">
        <div className="settings-content">
          <p className={loadError === null ? 'settings-note' : 'settings-error'}>{loadError ?? 'Loading…'}</p>
        </div>
      </div>
    );
  }

  const proActive = status?.proResearch ?? false;
  const artharaActive = status?.addonServes ?? false;
  const providerLabel = settings.provider === 'eodhd'
    ? (settings.hasToken ? 'EODHD · Ready' : 'EODHD · Needs token')
    : 'Yahoo Finance';
  const visibleGroups = sections
    .map(g => ({ group: g.group, items: g.items.filter(i => matches(i.id)) }))
    .filter(g => g.items.length > 0);

  return (
    <div className="settings-tab settings-layout">
      <aside className="settings-nav" aria-label="Settings sections">
        <div className="settings-search">
          <input
            type="search"
            aria-label="Filter settings"
            placeholder="Filter settings…"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          {query !== '' && (
            <button type="button" className="settings-search-clear" aria-label="Clear filter" onClick={() => setQuery('')}>×</button>
          )}
        </div>
        <nav className="settings-nav-groups">
          {sections.map(g => (
            <div className="settings-nav-group" key={g.group}>
              <div className="settings-nav-group-title">{g.group}</div>
              {g.items.map(item => {
                const dot =
                  (item.id === 'settings-pro-research' && proActive)
                  || (item.id === 'settings-arthara-addon' && artharaActive)
                  || (item.id === 'settings-providers' && (settings.provider === 'yahoo' || settings.hasToken));
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`settings-nav-item${activeId === item.id ? ' active' : ''}`}
                    onClick={() => jumpTo(item.id)}
                  >
                    <span>{item.label}</span>
                    {dot && <span className="settings-dot settings-dot--ok" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>

      <div className="settings-content" ref={contentRef} onScroll={handleContentScroll}>
        {q === '' && (
          <header className="settings-overview">
            <div className="settings-overview-head">
              <h1>Settings</h1>
              <span className="settings-note">Quick jump or scroll through your workspace configuration.</span>
            </div>
            <div className="settings-overview-grid">
              <button type="button" className="settings-overview-card" onClick={() => jumpTo('settings-pro-research')}>
                <span className="settings-overview-label">Pro Research</span>
                <span className={`settings-badge ${proActive ? 'settings-badge--ok' : 'settings-badge--muted'}`}>
                  {proActive ? 'Active' : 'Free preview'}
                </span>
              </button>
              <button type="button" className="settings-overview-card" onClick={() => jumpTo('settings-providers')}>
                <span className="settings-overview-label">Data Provider</span>
                <span className={`settings-badge ${settings.provider === 'yahoo' || settings.hasToken ? 'settings-badge--ok' : 'settings-badge--warn'}`}>
                  {providerLabel}
                </span>
              </button>
              <button type="button" className="settings-overview-card" onClick={() => jumpTo('settings-arthara-addon')}>
                <span className="settings-overview-label">Arthara Live</span>
                <span className={`settings-badge ${artharaActive ? 'settings-badge--ok' : 'settings-badge--muted'}`}>
                  {artharaActive ? 'Connected' : 'Off'}
                </span>
              </button>
              <button type="button" className="settings-overview-card" onClick={() => jumpTo('settings-autosync')}>
                <span className="settings-overview-label">Auto-sync</span>
                <span className="settings-badge settings-badge--accent">{settings.autoSyncTime} WIB</span>
              </button>
            </div>
          </header>
        )}

        {visibleGroups.length === 0 && (
          <div className="settings-section">
            <p className="settings-note">No settings match “{query}”.</p>
            <button type="button" onClick={() => setQuery('')}>Clear filter</button>
          </div>
        )}

        {visibleGroups.some(g => g.group === 'Account & Add-ons') && (
          <div className="settings-group">
            <div className="settings-group-heading">Account & Add-ons</div>
            {matches('settings-account') && <div id="settings-account" className="settings-anchor"><AccountSection syncTick={accountTick} onAccountChange={bumpAccount} /></div>}
            {matches('settings-pro-research') && (
              <div id="settings-pro-research" className="settings-anchor">
                <LicenseSection status={status} accountTick={accountTick} onAccountChange={bumpAccount} onJumpToAccount={() => jumpTo('settings-account')} />
              </div>
            )}
            {matches('settings-addons') && <div id="settings-addons" className="settings-anchor"><AddonsSection status={status} syncTick={accountTick} /></div>}
            {matches('settings-arthara-addon') && <div id="settings-arthara-addon" className="settings-anchor"><ArtharaAddonSection status={status} /></div>}
          </div>
        )}

        {visibleGroups.some(g => g.group === 'Data & Sync') && (
          <div className="settings-group">
            <div className="settings-group-heading">Data & Sync</div>
            {matches('settings-providers') && <div id="settings-providers" className="settings-anchor"><ProvidersSection settings={settings} status={status} onSettings={setSettings} /></div>}
            {matches('settings-data') && <div id="settings-data" className="settings-anchor"><DataSection settings={settings} status={status} onSettings={setSettings} noticeAccepted={status?.noticeAccepted} /></div>}
            {matches('settings-autosync') && <div id="settings-autosync" className="settings-anchor"><AutoSyncSection settings={settings} onSettings={setSettings} /></div>}
          </div>
        )}

        {visibleGroups.some(g => g.group === 'Integrations') && (
          <div className="settings-group">
            <div className="settings-group-heading">Integrations</div>
            {matches('settings-mcp') && <div id="settings-mcp" className="settings-anchor"><McpSection status={status} onUnlock={() => jumpTo('settings-pro-research')} /></div>}
            {matches('settings-alerts') && <div id="settings-alerts" className="settings-anchor"><AlertsSection /></div>}
            {matches('settings-live-bridge') && <div id="settings-live-bridge" className="settings-anchor"><LiveBridgeSection /></div>}
          </div>
        )}

        {visibleGroups.some(g => g.group === 'Appearance & Engine') && (
          <div className="settings-group">
            <div className="settings-group-heading">Appearance & Engine</div>
            {matches('settings-appearance') && <div id="settings-appearance" className="settings-anchor"><AppearanceSection /></div>}
            {matches('settings-thresholds') && <div id="settings-thresholds" className="settings-anchor"><ThresholdsSection settings={settings} onSettings={setSettings} /></div>}
            {matches('settings-cache') && <div id="settings-cache" className="settings-anchor"><CacheSection /></div>}
          </div>
        )}

        {visibleGroups.some(g => g.group === 'System') && (
          <div className="settings-group">
            <div className="settings-group-heading">System</div>
            {matches('settings-database') && <div id="settings-database" className="settings-anchor"><DatabaseSection /></div>}
            {matches('settings-updates') && <div id="settings-updates" className="settings-anchor"><UpdatesSection status={status} /></div>}
            {matches('settings-about') && <div id="settings-about" className="settings-anchor"><AboutSection appVersion={settings.appVersion} /></div>}
          </div>
        )}
      </div>
    </div>
  );
});
