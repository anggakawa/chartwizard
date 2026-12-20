// Settings → Add-ons: unified Add-on Manager & Community Store displaying the active build flavor, official catalog,
// searchable GitHub-based Community Store with permission consent dialogs, Developer Mode sideloading + hot-reload,
// and installed/built-in add-on controls.
import { useEffect, useMemo, useState } from 'react';
import {
  ADDON_CATEGORIES,
  type AddonCategory,
  type AddonPermission,
  type AddonSummary,
  type AddonTrustLevel,
  type BuildFlavor,
  type LegalClassification,
  type SettingFieldSchema,
} from '../../shared/addon-sdk';
import type { CatalogAddonV2, CatalogV2, CommunityAddonV3, CommunityCatalogV3 } from '../../shared/addon-registry-v2';
import type { AppStatus } from '../../shared/ipc';
import { api } from '../api';
import { DataNoticeDialog } from '../DataNoticeDialog';
import { errorText } from '../format';

const FLAVOR_LABEL: Record<BuildFlavor, string> = {
  community: 'Community Open Core',
  commercial: 'Commercial Edition',
  arthara: 'Chartwizard × Arthara Edition',
};

const CLASSIFICATION_LABEL: Record<LegalClassification, string> = {
  'official-partner': 'Official Partner',
  'byok-official': 'Official BYOK',
  'unofficial-experimental': 'Community · Experimental',
  'local-user-data': 'Local Only',
};

const TRUST_LABEL: Record<AddonTrustLevel, string> = {
  official: 'Official',
  'community-verified': 'Community',
  'local-dev': 'Community · Local',
};

const CATEGORY_LABEL: Record<AddonCategory, string> = {
  indicators: 'Indicators',
  patterns: 'Patterns',
  screener: 'Screener',
  themes: 'Themes',
  panels: 'Panels',
  data: 'Data',
  mcp: 'MCP Tools',
  workflows: 'Workflows',
};

const PERMISSION_LABEL: Partial<Record<AddonPermission, string>> = {
  'network:outbound': 'Make outbound HTTP requests to declared hosts',
  'network:loopback': 'Connect to local services (127.0.0.1 / localhost)',
  'secrets:own': 'Store its own encrypted credentials',
  'storage:own': 'Read and write files in its own private data folder',
  'data:read:bars': 'Read local OHLCV price bars and ticker list',
  'data:read:scanner': 'Read pattern scanner results',
  'data:read:screener': 'Read screener rows and metrics',
  'data:read:journal': 'Read paper trading journal summaries',
  'ui:panel': 'Render sandboxed custom UI tabs or chart sidebar panels',
  'ui:command': 'Register commands in the Ctrl+K Command Palette',
  'events:subscribe': 'Listen to app lifecycle events (sync, focus, trades)',
  'mcp:expose': 'Expose custom tools to local AI agents via MCP',
  'browser:open-url': 'Open HTTPS links in your default browser',
  'stream:ingest': 'Push live ticks into the local price stream',
};

const stateBadgeClass = (state: AddonSummary['state']): string => {
  if (state === 'active') return 'settings-badge settings-badge--ok';
  if (state === 'error') return 'settings-badge settings-badge--danger';
  if (state === 'awaiting_consent' || state === 'unentitled') return 'settings-badge settings-badge--warn';
  return 'settings-badge settings-badge--muted';
};

const stateLabel = (state: AddonSummary['state']): string => {
  if (state === 'awaiting_consent') return 'Needs notice';
  if (state === 'active') return 'Active';
  if (state === 'disabled') return 'Disabled';
  if (state === 'unentitled') return 'Subscription required';
  if (state === 'error') return 'Error';
  return state;
};

/** The app-wide switch that lets the updater install new add-on releases by itself. */
export function AutoUpdateToggle({ on, busy, onChange }: { on: boolean; busy: boolean; onChange(on: boolean): void }) {
  return (
    <label className="settings-row">
      <input type="checkbox" data-testid="addon-auto-update" checked={on} disabled={busy}
        onChange={e => onChange(e.target.checked)} />
      <span>Update add-ons automatically</span>
    </label>
  );
}

/** One official catalog entry not yet installed: its name, newest release and price, with the install button. */
export function CatalogCard({ item, busy, onInstall }: { item: CatalogAddonV2; busy: boolean; onInstall(): void }) {
  const newest = item.releases[0];
  return (
    <div className="addon-card addon-card--catalog" data-testid={`catalog-item-${item.id}`}>
      <div className="addon-card-top">
        <div className="addon-card-title">
          <strong>{item.name}</strong>
          <span className="settings-note">{newest === undefined ? '—' : `v${newest.version}`}</span>
          <span className="settings-badge settings-badge--muted">{CLASSIFICATION_LABEL[item.classification]}</span>
          {item.priceIdrMonthly === undefined ? (
            <span className="settings-badge settings-badge--ok">Free</span>
          ) : (
            <span className="settings-badge settings-badge--accent">{`Rp ${item.priceIdrMonthly.toLocaleString('id-ID')}/month`}</span>
          )}
        </div>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={onInstall}>
          {busy ? 'Installing…' : 'Install'}
        </button>
      </div>
      <p className="settings-note">{item.description}</p>
    </div>
  );
}

/** One free community store entry from the GitHub-based registry. */
export function CommunityCatalogCard({ item, busy, onRequestInstall }: { item: CommunityAddonV3; busy: boolean; onRequestInstall(): void }) {
  const newest = item.releases[0];
  return (
    <div className="addon-card addon-card--catalog" data-testid={`community-item-${item.id}`}>
      <div className="addon-card-top">
        <div className="addon-card-title">
          <strong>{item.name}</strong>
          <span className="settings-note">{newest === undefined ? '—' : `v${newest.version}`}</span>
          <span className="settings-note">by {item.publisher}</span>
          <span className="settings-badge settings-badge--ok">Community · Free</span>
        </div>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={onRequestInstall}>
          {busy ? 'Installing…' : 'Install'}
        </button>
      </div>
      <p className="settings-note">{item.description}</p>
      <div className="addon-card-meta">
        <span>{item.categories.map(c => CATEGORY_LABEL[c] ?? c).join(' · ')}</span>
        {item.capabilities.length > 0 && <span>{item.capabilities.join(' · ')}</span>}
        {item.tags.length > 0 && <span>#{item.tags.join(' #')}</span>}
      </div>
    </div>
  );
}

/** Explicit permissions & outbound-hosts review modal shown before installing a community add-on. */
export function PermissionConsentDialog({
  item, busy, onConfirm, onCancel,
}: { item: CommunityAddonV3; busy: boolean; onConfirm(): void; onCancel(): void }) {
  const newest = item.releases[0];
  return (
    <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Install ${item.name}`} data-testid="community-permission-dialog">
        <div className="modal-head">
          <h2>Install {item.name} {newest ? `v${newest.version}` : ''}</h2>
        </div>
        <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <p className="settings-note">
            Published by <strong>{item.publisher}</strong> via GitHub ({item.repo}). Community add-ons are created by third-party authors and are not verified by Chartwizard — installing and running them is your own responsibility. They run isolated from your account token and official licences.
          </p>
          <div>
            <strong style={{ fontSize: 12 }}>Requested permissions</strong>
            {item.permissions.length === 0 ? (
              <p className="settings-note">No special host permissions requested (pure declarative / sandboxed compute).</p>
            ) : (
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12 }}>
                {item.permissions.map(p => (
                  <li key={p}>{PERMISSION_LABEL[p] ?? p} (<code>{p}</code>)</li>
                ))}
              </ul>
            )}
          </div>
          {item.allowedHosts && item.allowedHosts.length > 0 && (
            <div>
              <strong style={{ fontSize: 12 }}>Allowed network hosts</strong>
              <p className="settings-note"><code>{item.allowedHosts.join(', ')}</code></p>
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 8 }}>
            <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={onConfirm}>
              {busy ? 'Installing…' : 'Allow & Install'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Auto-generated settings & secrets form rendered from an add-on's `manifest.settingsSchema`. */
export function AddonSettingsForm({
  addon: a,
  busy,
  onSaveSetting,
  onSaveSecret,
  onClearSecret,
}: {
  addon: AddonSummary;
  busy: boolean;
  onSaveSetting(key: string, value: string | number | boolean): void;
  onSaveSecret(key: string, secret: string): void;
  onClearSecret(key: string): void;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const setDraft = (key: string, val: string) => setDrafts(prev => ({ ...prev, [key]: val }));
  const clearDraft = (key: string) => setDrafts(prev => {
    if (!(key in prev)) return prev;
    const next = { ...prev };
    delete next[key];
    return next;
  });

  function renderField(f: SettingFieldSchema) {
    const isSecret = f.type === 'secret' || f.sensitive === true;
    const val = a.settings[f.key];
    const mask = a.secretMasks[f.key] ?? null;

    if (isSecret) {
      const draft = drafts[f.key] ?? '';
      return (
        <div key={f.key} className="addon-setting-row" data-testid={`addon-setting-${a.manifest.id}-${f.key}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <label style={{ fontSize: 12, fontWeight: 600 }}>{f.label}</label>
          {f.description && <span className="settings-note">{f.description}</span>}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              type="password"
              value={draft}
              disabled={busy}
              placeholder={mask ? `Saved (${mask})` : 'Enter secret…'}
              onChange={e => setDraft(f.key, e.target.value)}
              style={{ flex: 1 }}
            />
            <button
              type="button"
              disabled={busy || draft.trim() === ''}
              onClick={() => {
                onSaveSecret(f.key, draft.trim());
                setDraft(f.key, '');
              }}
            >
              Save
            </button>
            {mask && (
              <button type="button" className="btn-danger-ghost" disabled={busy} onClick={() => onClearSecret(f.key)}>
                Clear
              </button>
            )}
          </div>
        </div>
      );
    }

    if (f.type === 'boolean') {
      const checked = Boolean(val ?? f.defaultValue ?? false);
      return (
        <label key={f.key} className="settings-row" data-testid={`addon-setting-${a.manifest.id}-${f.key}`}>
          <input
            type="checkbox"
            checked={checked}
            disabled={busy}
            onChange={e => onSaveSetting(f.key, e.target.checked)}
          />
          <span>
            <strong>{f.label}</strong>
            {f.description ? ` — ${f.description}` : ''}
          </span>
        </label>
      );
    }

    if (f.type === 'select' && f.options) {
      const current = String(val ?? f.defaultValue ?? f.options[0]?.value ?? '');
      return (
        <div key={f.key} className="addon-setting-row" data-testid={`addon-setting-${a.manifest.id}-${f.key}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <label style={{ fontSize: 12, fontWeight: 600 }}>{f.label}</label>
          {f.description && <span className="settings-note">{f.description}</span>}
          <select
            value={current}
            disabled={busy}
            onChange={e => {
              const opt = f.options!.find(o => String(o.value) === e.target.value);
              onSaveSetting(f.key, opt ? opt.value : e.target.value);
            }}
          >
            {f.options.map(o => (
              <option key={String(o.value)} value={String(o.value)}>{o.label}</option>
            ))}
          </select>
        </div>
      );
    }

    const currentStr = drafts[f.key] ?? String(val ?? f.defaultValue ?? '');
    const isNumber = f.type === 'number';
    const parsedNum = isNumber ? Number(currentStr) : 0;
    const invalidNumber = isNumber && (
      currentStr.trim() === ''
      || !Number.isFinite(parsedNum)
      || (f.min !== undefined && parsedNum < f.min)
      || (f.max !== undefined && parsedNum > f.max)
    );
    return (
      <div key={f.key} className="addon-setting-row" data-testid={`addon-setting-${a.manifest.id}-${f.key}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <label style={{ fontSize: 12, fontWeight: 600 }}>{f.label}</label>
        {f.description && <span className="settings-note">{f.description}</span>}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input
            type={isNumber ? 'number' : 'text'}
            min={f.min}
            max={f.max}
            value={currentStr}
            disabled={busy}
            onChange={e => setDraft(f.key, e.target.value)}
            style={{ flex: 1 }}
          />
          <button
            type="button"
            disabled={busy || invalidNumber}
            onClick={() => {
              onSaveSetting(f.key, isNumber ? parsedNum : currentStr);
              clearDraft(f.key);
            }}
          >
            Save
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="addon-settings-form"
      data-testid={`addon-settings-form-${a.manifest.id}`}
      style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      {a.manifest.settingsSchema.map(renderField)}
    </div>
  );
}

/** One installed add-on: its state, trust badge, enable/notice/configure/reload/uninstall actions and install note. */
export function InstalledAddonCard({ addon: a, busy, onToggle, onNotice, onReload, onUninstall, onSaveSetting, onSaveSecret, onClearSecret }: {
  addon: AddonSummary;
  busy: boolean;
  onToggle(): void;
  onNotice(): void;
  onReload?(): void;
  onUninstall(): void;
  onSaveSetting?(key: string, value: string | number | boolean): void;
  onSaveSecret?(key: string, secret: string): void;
  onClearSecret?(key: string): void;
}) {
  const [configOpen, setConfigOpen] = useState(false);
  const { manifest } = a;
  const badge = manifest.legalNotice ? CLASSIFICATION_LABEL[manifest.legalNotice.classification] : manifest.tier;
  const hasSettings = manifest.settingsSchema.length > 0 && Boolean(onSaveSetting && onSaveSecret && onClearSecret);
  return (
    <div className="addon-card" data-testid={`addon-card-${manifest.id}`}>
      <div className="addon-card-top">
        <div className="addon-card-title">
          <strong>{manifest.name}</strong>
          <span className="settings-note">v{manifest.version}</span>
          <span className={stateBadgeClass(a.state)}>{stateLabel(a.state)}</span>
          <span className="settings-badge settings-badge--muted">{badge}</span>
          {a.external && a.trustLevel && (
            <span className="settings-badge settings-badge--muted" data-testid="addon-trust-badge">
              {TRUST_LABEL[a.trustLevel]}
            </span>
          )}
        </div>
        <div className="addon-card-actions">
          <button type="button" disabled={busy} onClick={onToggle}>
            {a.enabled ? 'Disable' : 'Enable'}
          </button>
          {hasSettings && (
            <button type="button" disabled={busy} aria-expanded={configOpen} onClick={() => setConfigOpen(o => !o)}>
              {configOpen ? 'Hide settings' : 'Configure'}
            </button>
          )}
          {manifest.legalNotice && (
            <button type="button" className="link-button" disabled={busy} onClick={onNotice}>
              {a.noticeAccepted ? 'Notice' : 'Accept notice'}
            </button>
          )}
          {a.external && onReload && (
            <button type="button" disabled={busy} onClick={onReload} title="Hot-reload this add-on without restarting">
              Reload
            </button>
          )}
          {a.external && (
            <button type="button" className="btn-danger-ghost" disabled={busy} onClick={onUninstall}>
              {busy ? 'Uninstalling…' : 'Uninstall'}
            </button>
          )}
        </div>
      </div>
      <p className="settings-note">{manifest.description}</p>
      <div className="addon-card-meta">
        <span>{manifest.capabilities.join(' · ')}</span>
        {manifest.legalNotice?.attributionText && <span>Attribution: {manifest.legalNotice.attributionText}</span>}
        {!a.mcpReadAllowed && <span>MCP reads restricted</span>}
      </div>
      {a.status.headline && <p className="settings-status">{a.status.headline}</p>}
      {a.installNote !== undefined && <p className="settings-status" data-testid="addon-install-note">{a.installNote}</p>}
      {hasSettings && configOpen && (
        <AddonSettingsForm
          addon={a}
          busy={busy}
          onSaveSetting={onSaveSetting!}
          onSaveSecret={onSaveSecret!}
          onClearSecret={onClearSecret!}
        />
      )}
    </div>
  );
}

export function AddonsSection({ status, syncTick = 0 }: { status?: AppStatus | null; syncTick?: number }) {
  const [flavor, setFlavor] = useState<BuildFlavor | null>(null);
  const [addons, setAddons] = useState<AddonSummary[] | null>(null);
  const [catalog, setCatalog] = useState<CatalogV2 | null>(null);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [communityCatalog, setCommunityCatalog] = useState<CommunityCatalogV3 | null>(null);
  const [communityLoaded, setCommunityLoaded] = useState(false);
  const [storeQuery, setStoreQuery] = useState('');
  const [storeCategory, setStoreCategory] = useState<AddonCategory | null>(null);
  const [consentItem, setConsentItem] = useState<CommunityAddonV3 | null>(null);
  const [autoUpdate, setAutoUpdate] = useState<boolean | null>(null);
  const [autoUpdateBusy, setAutoUpdateBusy] = useState(false);
  const [githubSpec, setGithubSpec] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [asking, setAsking] = useState<AddonSummary | null>(null);

  const syncKey = `${status ? `${status.license.state}|${status.addonServes ? 1 : 0}|${status.proResearch ? 1 : 0}` : 'init'}|${syncTick}`;

  useEffect(() => {
    if (typeof api.listAddons !== 'function' || typeof api.getBuildFlavor !== 'function') return;
    let live = true;
    Promise.all([api.getBuildFlavor(), api.listAddons()]).then(
      ([f, list]) => {
        if (!live) return;
        setFlavor(f);
        setAddons(list);
        setError(null);
      },
      e => { if (live) setError(errorText(e)); },
    );
    if (typeof api.fetchAddonCatalog === 'function') {
      api.fetchAddonCatalog().then(
        items => {
          if (!live) return;
          setCatalog(items);
          setCatalogLoaded(true);
        },
        () => {},
      );
    }
    if (typeof api.fetchCommunityCatalog === 'function') {
      api.fetchCommunityCatalog().then(
        items => {
          if (!live) return;
          setCommunityCatalog(items);
          setCommunityLoaded(true);
        },
        () => {},
      );
    }
    return () => { live = false; };
  }, [syncKey]);

  useEffect(() => {
    let live = true;
    if (typeof api.getAddonAutoUpdate === 'function') {
      api.getAddonAutoUpdate().then(on => { if (live) setAutoUpdate(on); }, () => {});
    }
    return () => { live = false; };
  }, []);

  const installedIds = useMemo(() => new Set((addons ?? []).map(a => a.manifest.id)), [addons]);
  const availableCatalog = useMemo(
    () => (catalog?.addons ?? []).filter(c => !installedIds.has(c.id)),
    [catalog, installedIds],
  );
  const filteredCommunity = useMemo(() => {
    const q = storeQuery.trim().toLowerCase();
    return (communityCatalog?.addons ?? []).filter(item => {
      if (installedIds.has(item.id)) return false;
      if (storeCategory !== null && !item.categories.includes(storeCategory)) return false;
      if (q === '') return true;
      return [item.name, item.id, item.publisher, item.description, ...item.tags].some(s => s.toLowerCase().includes(q));
    });
  }, [communityCatalog, installedIds, storeCategory, storeQuery]);

  if (addons === null) return null;

  function updateOne(updated: AddonSummary) {
    setAddons(prev => {
      if (!prev) return [updated];
      const exists = prev.some(a => a.manifest.id === updated.manifest.id);
      return exists ? prev.map(a => (a.manifest.id === updated.manifest.id ? updated : a)) : [...prev, updated];
    });
  }

  async function toggleEnabled(a: AddonSummary) {
    setBusyId(a.manifest.id);
    try {
      updateOne(await api.setAddonEnabled(a.manifest.id, !a.enabled));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function acceptNotice(a: AddonSummary) {
    setBusyId(a.manifest.id);
    try {
      updateOne(await api.acceptAddonNotice(a.manifest.id));
      setAsking(null);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function changeAutoUpdate(on: boolean) {
    setAutoUpdateBusy(true);
    try {
      setAutoUpdate(await api.setAddonAutoUpdate(on));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setAutoUpdateBusy(false);
    }
  }

  async function browseCatalog() {
    if (typeof api.fetchAddonCatalog !== 'function') return;
    setBusyId('__catalog__');
    setError(null);
    try {
      setCatalog(await api.fetchAddonCatalog());
      setCatalogLoaded(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function browseCommunity() {
    if (typeof api.fetchCommunityCatalog !== 'function') return;
    setBusyId('__community__');
    setError(null);
    try {
      setCommunityCatalog(await api.fetchCommunityCatalog());
      setCommunityLoaded(true);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function install(item: CatalogAddonV2) {
    setBusyId(item.id);
    setError(null);
    setNotice(null);
    try {
      const installed = await api.installAddon(item.id);
      updateOne(installed);
      setNotice(
        installed.state === 'active'
          ? `Installed ${installed.manifest.name} v${installed.manifest.version} — ready to use.`
          : `Installed ${installed.manifest.name} v${installed.manifest.version} (${installed.state}).`,
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function installCommunity(item: CommunityAddonV3) {
    setBusyId(item.id);
    setError(null);
    setNotice(null);
    try {
      const installed = await api.installCommunityAddon(item.id);
      updateOne(installed);
      setConsentItem(null);
      setNotice(`Installed community add-on ${installed.manifest.name} v${installed.manifest.version}.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function installLocal() {
    if (typeof api.installLocalAddon !== 'function') return;
    setBusyId('__local__');
    setError(null);
    setNotice(null);
    try {
      const installed = await api.installLocalAddon();
      if (installed) {
        updateOne(installed);
        setNotice(`Loaded local add-on ${installed.manifest.name} v${installed.manifest.version}.`);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function installFromGitHub() {
    if (typeof api.installGitHubAddon !== 'function' || !githubSpec.trim()) return;
    setBusyId('__github__');
    setError(null);
    setNotice(null);
    try {
      const installed = await api.installGitHubAddon(githubSpec.trim());
      updateOne(installed);
      setGithubSpec('');
      setNotice(`Installed ${installed.manifest.name} v${installed.manifest.version} from GitHub.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function reload(a: AddonSummary) {
    if (typeof api.reloadAddon !== 'function') return;
    setBusyId(a.manifest.id);
    setError(null);
    setNotice(null);
    try {
      const reloaded = await api.reloadAddon(a.manifest.id);
      updateOne(reloaded);
      setNotice(`Reloaded ${reloaded.manifest.name} v${reloaded.manifest.version}.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function saveSetting(a: AddonSummary, key: string, value: string | number | boolean) {
    setBusyId(a.manifest.id);
    setError(null);
    setNotice(null);
    try {
      updateOne(await api.setAddonSetting(a.manifest.id, key, value));
      setNotice(`Saved settings for ${a.manifest.name}.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function saveSecret(a: AddonSummary, key: string, secret: string) {
    setBusyId(a.manifest.id);
    setError(null);
    setNotice(null);
    try {
      updateOne(await api.setAddonSecret(a.manifest.id, key, secret));
      setNotice(`Saved secret for ${a.manifest.name}.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function clearSecret(a: AddonSummary, key: string) {
    setBusyId(a.manifest.id);
    setError(null);
    setNotice(null);
    try {
      updateOne(await api.clearAddonSecret(a.manifest.id, key));
      setNotice(`Cleared secret for ${a.manifest.name}.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  async function uninstall(a: AddonSummary) {
    setBusyId(a.manifest.id);
    setError(null);
    setNotice(null);
    try {
      await api.uninstallAddon(a.manifest.id);
      setAddons(prev => (prev ? prev.filter(x => x.manifest.id !== a.manifest.id) : prev));
      setNotice(`Uninstalled ${a.manifest.name}.`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusyId(null);
    }
  }

  const showCommunity = flavor !== 'arthara';

  return (
    <section className="settings-section" data-testid="addons-section">
      <div className="settings-section-head">
        <h2>Add-ons & Community Store</h2>
        {flavor !== null && <span className="settings-badge settings-badge--accent">{FLAVOR_LABEL[flavor]}</span>}
      </div>
      <p className="settings-note">
        Install official add-ons or free community extensions (indicators, pattern detectors, themes, panels, screener presets, MCP tools) from the Community Store.
      </p>

      {typeof api.getAddonAutoUpdate === 'function' && autoUpdate !== null && (
        <AutoUpdateToggle on={autoUpdate} busy={autoUpdateBusy} onChange={on => void changeAutoUpdate(on)} />
      )}

      {notice !== null && <p className="settings-status">{notice}</p>}
      {error !== null && <p className="settings-error">{error}</p>}

      {typeof api.fetchAddonCatalog === 'function' && (
        <div className="addon-subsection" data-testid="addon-catalog">
          <div className="addon-subsection-head">
            <h3>Official Catalog</h3>
            <button type="button" disabled={busyId === '__catalog__'} onClick={() => void browseCatalog()}>
              {busyId === '__catalog__' ? 'Checking…' : catalogLoaded ? 'Refresh catalog' : 'Browse official catalog'}
            </button>
          </div>
          {catalogLoaded && availableCatalog.length === 0 && (
            <p className="settings-note">All official catalog add-ons are already installed in this build.</p>
          )}
          {availableCatalog.length > 0 && (
            <div className="addon-grid">
              {availableCatalog.map(item => (
                <CatalogCard key={item.id} item={item} busy={busyId === item.id} onInstall={() => void install(item)} />
              ))}
            </div>
          )}
        </div>
      )}

      {showCommunity && typeof api.fetchCommunityCatalog === 'function' && (
        <div className="addon-subsection" data-testid="community-store">
          <div className="addon-subsection-head">
            <h3>Community Store</h3>
            <button type="button" disabled={busyId === '__community__'} onClick={() => void browseCommunity()}>
              {busyId === '__community__' ? 'Refreshing…' : communityLoaded ? 'Refresh store' : 'Browse community store'}
            </button>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '8px 0' }}>
            <input
              type="search"
              placeholder="Search indicators, patterns, themes, panels, MCP…"
              value={storeQuery}
              onChange={e => setStoreQuery(e.target.value)}
              style={{ flex: '1 1 220px', minWidth: 180 }}
              data-testid="community-store-search"
            />
            <button type="button" aria-pressed={storeCategory === null} onClick={() => setStoreCategory(null)}>All</button>
            {ADDON_CATEGORIES.map(c => (
              <button key={c} type="button" aria-pressed={storeCategory === c} onClick={() => setStoreCategory(c)}>
                {CATEGORY_LABEL[c]}
              </button>
            ))}
          </div>
          {communityLoaded && filteredCommunity.length === 0 && (
            <p className="settings-note">No matching community add-ons found.</p>
          )}
          {filteredCommunity.length > 0 && (
            <div className="addon-grid">
              {filteredCommunity.map(item => (
                <CommunityCatalogCard
                  key={item.id}
                  item={item}
                  busy={busyId === item.id}
                  onRequestInstall={() => setConsentItem(item)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {showCommunity && (
        <div className="addon-subsection" data-testid="addon-self-install">
          <div className="addon-subsection-head">
            <h3>Add Your Own (GitHub or Local Folder)</h3>
          </div>
          <p className="settings-note">
            Install any community add-on directly from GitHub or your computer — no verification required. Third-party add-ons are installed at your own responsibility.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8, alignItems: 'center' }}>
            {typeof api.installLocalAddon === 'function' && (
              <button type="button" disabled={busyId === '__local__'} onClick={() => void installLocal()}>
                {busyId === '__local__' ? 'Loading…' : 'Install from Local Folder…'}
              </button>
            )}
            {typeof api.installGitHubAddon === 'function' && (
              <>
                <input
                  type="text"
                  placeholder="owner/repo or owner/repo@v1.0.0"
                  value={githubSpec}
                  onChange={e => setGithubSpec(e.target.value)}
                  style={{ flex: '1 1 220px' }}
                  data-testid="github-install-input"
                />
                <button
                  type="button"
                  disabled={busyId === '__github__' || githubSpec.trim() === ''}
                  onClick={() => void installFromGitHub()}
                >
                  {busyId === '__github__' ? 'Installing…' : 'Install from GitHub'}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {addons.length > 0 && (
        <div className="addon-subsection">
          <div className="addon-subsection-head">
            <h3>Installed & Built-in ({addons.length})</h3>
          </div>
          <div className="addon-grid">
            {addons.map(a => {
              const busy = busyId === a.manifest.id;
              return (
                <InstalledAddonCard
                  key={a.manifest.id}
                  addon={a}
                  busy={busy}
                  onToggle={() => void toggleEnabled(a)}
                  onNotice={() => setAsking(a)}
                  onReload={a.external && typeof api.reloadAddon === 'function' ? () => void reload(a) : undefined}
                  onUninstall={() => void uninstall(a)}
                  onSaveSetting={typeof api.setAddonSetting === 'function' ? (k, v) => void saveSetting(a, k, v) : undefined}
                  onSaveSecret={typeof api.setAddonSecret === 'function' ? (k, s) => void saveSecret(a, k, s) : undefined}
                  onClearSecret={typeof api.clearAddonSecret === 'function' ? k => void clearSecret(a, k) : undefined}
                />
              );
            })}
          </div>
        </div>
      )}

      {asking !== null && asking.manifest.legalNotice && (
        <DataNoticeDialog
          title={asking.manifest.legalNotice.title}
          paragraphs={[...asking.manifest.legalNotice.paragraphs]}
          onAgree={() => acceptNotice(asking)}
          onCancel={() => setAsking(null)}
        />
      )}

      {consentItem !== null && (
        <PermissionConsentDialog
          item={consentItem}
          busy={busyId === consentItem.id}
          onConfirm={() => void installCommunity(consentItem)}
          onCancel={() => setConsentItem(null)}
        />
      )}
    </section>
  );
}
