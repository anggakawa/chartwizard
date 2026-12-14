// Settings → Add-ons: unified Add-on Manager displaying the active build flavor, installed/bundled add-ons,
// legal classification badges, capabilities, consent notices, enable/disable toggles, and Marketplace catalog install/uninstall.
import { useEffect, useState } from 'react';
import type { AddonSummary, BuildFlavor, LegalClassification } from '../../shared/addon-sdk';
import type { CatalogAddonV2, CatalogV2 } from '../../shared/addon-registry-v2';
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

/** One catalog entry not yet installed: its name, newest release and price, with the install button. */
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

/** One installed add-on: its state, the enable/notice/uninstall actions and what its install left to report. */
export function InstalledAddonCard({ addon: a, busy, onToggle, onNotice, onUninstall }: {
  addon: AddonSummary; busy: boolean; onToggle(): void; onNotice(): void; onUninstall(): void;
}) {
  const { manifest } = a;
  const badge = manifest.legalNotice ? CLASSIFICATION_LABEL[manifest.legalNotice.classification] : manifest.tier;
  return (
    <div className="addon-card" data-testid={`addon-card-${manifest.id}`}>
      <div className="addon-card-top">
        <div className="addon-card-title">
          <strong>{manifest.name}</strong>
          <span className="settings-note">v{manifest.version}</span>
          <span className={stateBadgeClass(a.state)}>{stateLabel(a.state)}</span>
          <span className="settings-badge settings-badge--muted">{badge}</span>
        </div>
        <div className="addon-card-actions">
          <button type="button" disabled={busy} onClick={onToggle}>
            {a.enabled ? 'Disable' : 'Enable'}
          </button>
          {manifest.legalNotice && (
            <button type="button" className="link-button" disabled={busy} onClick={onNotice}>
              {a.noticeAccepted ? 'Notice' : 'Accept notice'}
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
    </div>
  );
}

export function AddonsSection({ status, syncTick = 0 }: { status?: AppStatus | null; syncTick?: number }) {
  const [flavor, setFlavor] = useState<BuildFlavor | null>(null);
  const [addons, setAddons] = useState<AddonSummary[] | null>(null);
  const [catalog, setCatalog] = useState<CatalogV2 | null>(null);
  const [catalogLoaded, setCatalogLoaded] = useState(false);
  const [autoUpdate, setAutoUpdate] = useState<boolean | null>(null);
  const [autoUpdateBusy, setAutoUpdateBusy] = useState(false);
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
        () => {
          // Silent on automatic mount load so offline users do not see an unsolicited error.
        },
      );
    }
    return () => { live = false; };
  }, [syncKey]);

  useEffect(() => {
    if (typeof api.getAddonAutoUpdate !== 'function') return;
    let live = true;
    api.getAddonAutoUpdate().then(
      on => { if (live) setAutoUpdate(on); },
      () => {
        // Silent like the catalog read: a failed load leaves the switch off the page.
      },
    );
    return () => { live = false; };
  }, []);

  if (addons === null) return null;

  const installedIds = new Set(addons.map(a => a.manifest.id));
  const availableCatalog = (catalog?.addons ?? []).filter(c => !installedIds.has(c.id));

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

  return (
    <section className="settings-section" data-testid="addons-section">
      <div className="settings-section-head">
        <h2>Add-ons & Marketplace</h2>
        {flavor !== null && <span className="settings-badge settings-badge--accent">{FLAVOR_LABEL[flavor]}</span>}
      </div>
      <p className="settings-note">
        Install paid research add-ons or manage data providers registered in this build. Community scrapers run strictly on this PC.
      </p>

      {typeof api.getAddonAutoUpdate === 'function' && autoUpdate !== null && (
        <AutoUpdateToggle on={autoUpdate} busy={autoUpdateBusy} onChange={on => void changeAutoUpdate(on)} />
      )}

      {notice !== null && <p className="settings-status">{notice}</p>}
      {error !== null && <p className="settings-error">{error}</p>}

      {typeof api.fetchAddonCatalog === 'function' && (
        <div className="addon-subsection" data-testid="addon-catalog">
          <div className="addon-subsection-head">
            <h3>Available in Catalog</h3>
            <button type="button" disabled={busyId === '__catalog__'} onClick={() => void browseCatalog()}>
              {busyId === '__catalog__' ? 'Checking…' : catalogLoaded ? 'Refresh catalog' : 'Browse official catalog'}
            </button>
          </div>
          {catalogLoaded && availableCatalog.length === 0 && (
            <p className="settings-note">All catalog add-ons are already installed in this build.</p>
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

      {addons.length > 0 && (
        <div className="addon-subsection">
          <div className="addon-subsection-head">
            <h3>Installed & Built-in ({addons.length})</h3>
          </div>
          <div className="addon-grid">
            {addons.map(a => {
              const busy = busyId === a.manifest.id;
              return (
                <InstalledAddonCard key={a.manifest.id} addon={a} busy={busy}
                  onToggle={() => void toggleEnabled(a)} onNotice={() => setAsking(a)} onUninstall={() => void uninstall(a)} />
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
    </section>
  );
}
