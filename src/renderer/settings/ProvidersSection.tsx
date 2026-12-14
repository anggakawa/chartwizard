// Settings → Providers (docs/superpowers/specs/2026-11-22-data-sources-settings-design.md §4.2, §4.4): every provider once, with
// its key or token, its data notice and, for the two that charge, the plan, what the choices under Data ask of it and the reserve.
// The only part of the screen that reads an account, and only through the free usage calls. Every rejected `api` call shows
// `errorText(e)`; a key or token is never shown, logged or put in a message (only its mask is).
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ARTHARA_MAX_RESERVE, type ArtharaAccount, type ArtharaView } from '../../shared/arthara';
import { ARTHARA_NOTICE_TITLE, DATA_NOTICE_TITLE, artharaNoticeParagraphs, dataNoticeParagraphs } from '../../shared/data-notice';
import { dataProvider } from '../../shared/data-sources';
import { INVEZGO_MAX_RESERVE, type InvezgoView } from '../../shared/invezgo';
import type { AppStatus, SettingsView } from '../../shared/ipc';
import type { ProviderId } from '../../shared/providers';
import { api } from '../api';
import { DataNoticeDialog } from '../DataNoticeDialog';
import { errorText } from '../format';
import { accountText } from './arthara-text';
import { EODHD_TOKEN_NOTE, NO_KEY_NEEDED, financialsPlannedText, overBudgetNote, plannedText } from './data-text';
import { InvezgoKeyRow } from './InvezgoKeyRow';
import {
  financialsNeed, overBudget, overFinancials, planned, plannedFinancials, spendable, spendableFinancials, type PaidProvider,
} from './planned';
import { saveTokenAndClear } from './token';

type Props = { settings: SettingsView; status?: AppStatus | null; onSettings(s: SettingsView): void };

/** Runs an `api` call that answers the settings, showing its error in the block's own line. */
function useRun(onSettings: (s: SettingsView) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  function run(call: () => Promise<SettingsView>) {
    setBusy(true);
    call().then(
      s => { onSettings(s); setError(null); },
      e => setError(errorText(e)),
    ).finally(() => setBusy(false));
  }
  return { busy, error, setError, run };
}

/** "Read the data notice" of a price provider; agreeing records it, as it does under Data. */
function NoticeLink({ id, onSettings }: { id: ProviderId; onSettings(s: SettingsView): void }) {
  const [open, setOpen] = useState(false);
  async function agree() {
    const view = await api.acceptDataNotice(id);
    setOpen(false);
    onSettings(view);
  }
  return (
    <>
      <button type="button" className="link-button" onClick={() => setOpen(true)}>Read the data notice</button>
      {open && <DataNoticeDialog title={DATA_NOTICE_TITLE} paragraphs={dataNoticeParagraphs(id)} onAgree={agree} onCancel={() => setOpen(false)} />}
    </>
  );
}

/** What the choices under Data ask of a provider that charges, drawn as a warning when it is more than is left above the reserve. */
function PlannedLine({ settings, provider }: { settings: SettingsView; provider: PaidProvider }) {
  const p = planned(settings, provider);
  const left = spendable(settings, provider);
  const note = overBudgetNote(p, left);
  const over = note !== '' && overBudget(p, left);
  return <p data-testid={`${provider}-planned`} className={over ? 'settings-error' : 'settings-note'}>{plannedText(p)}{note}</p>;
}

/**
 * What fundamentals from Arthara ask of its Financials quota; drawn only while they do and the account was read. A warning, saying
 * so, when the reads that come due before the reset (what is due now among them) need more than is left above the reserve.
 */
function FinancialsLine({ settings, account }: { settings: SettingsView; account: ArtharaAccount | null }) {
  if (settings.fundamentals?.source !== 'arthara' || account === null) return null;
  const left = spendableFinancials(settings) ?? 0;
  const short = overFinancials(settings) ? { need: financialsNeed(settings), left } : null;
  return (
    <p data-testid="arthara-financials" className={short !== null ? 'settings-error' : 'settings-note'}>
      {financialsPlannedText(plannedFinancials(settings), account, short)}
    </p>
  );
}

/** "Keep in reserve": saved when the box is left, and put back when what was typed is not a whole number in range. */
function ReserveBox(p: { testId: string; value: number; max: number; disabled: boolean; note: string; onSave(n: number): void }) {
  const [text, setText] = useState(String(p.value));
  useEffect(() => setText(String(p.value)), [p.value]);
  function save() {
    const n = Number(text);
    if (text.trim() === '' || !Number.isInteger(n) || n < 0 || n > p.max) { setText(String(p.value)); return; }
    if (n !== p.value) p.onSave(n);
  }
  return (
    <label className="settings-row">
      <span>Keep in reserve</span>
      <input type="number" data-testid={p.testId} min={0} max={p.max} step={1} value={text} disabled={p.disabled}
        onChange={e => setText(e.target.value)} onBlur={save} />
      <span className="settings-note">{p.note}</span>
    </label>
  );
}

const submitWith = (action: () => void) => (e: FormEvent) => { e.preventDefault(); action(); };

/** EODHD: its token while it supplies prices. The app keeps and shows the token of the price provider only. */
function EodhdBlock({ settings, onSettings }: Props) {
  const [token, setToken] = useState('');
  const { busy, error, run } = useRun(onSettings);
  const name = dataProvider('eodhd').name;
  return (
    <div className="provider-block" data-testid="provider-eodhd">
      <h3>{name}</h3>
      {settings.provider === 'eodhd' ? (
        <>
          <p className="settings-status">{settings.hasToken ? `${name} token saved: ${settings.tokenMask}` : `No ${name} token saved.`}</p>
          <form className="settings-row" onSubmit={submitWith(() => run(() => saveTokenAndClear(token, api.saveToken, () => setToken(''))))}>
            <input type="password" aria-label={`${name} API token`} autoComplete="off" spellCheck={false} value={token}
              onChange={e => setToken(e.target.value)} />
            <button type="submit" className="btn btn-primary" disabled={busy || token.trim() === ''}>Save</button>
            <button type="button" disabled={busy || !settings.hasToken} onClick={() => run(() => api.clearToken())}>Clear</button>
            <NoticeLink id="eodhd" onSettings={onSettings} />
          </form>
          <p className="settings-note">Saving starts a sync.</p>
        </>
      ) : (
        <div className="settings-row">
          <span className="settings-note">{EODHD_TOKEN_NOTE}</span>
          <NoticeLink id="eodhd" onSettings={onSettings} />
        </div>
      )}
      {error !== null && <p className="settings-error">{error}</p>}
    </div>
  );
}

function YahooBlock({ onSettings }: Props) {
  return (
    <div className="provider-block" data-testid="provider-yahoo">
      <h3>{dataProvider('yahoo').name}</h3>
      <div className="settings-row">
        <span className="settings-note">{NO_KEY_NEEDED} Experimental, free, may break: an unofficial source that may change or block these
          requests without notice.</span>
        <NoticeLink id="yahoo" onSettings={onSettings} />
      </div>
    </div>
  );
}

function IdxBlock() {
  return (
    <div className="provider-block" data-testid="provider-idx">
      <h3>{dataProvider('idx').name}</h3>
      <p className="settings-note">{NO_KEY_NEEDED} Experimental. Its notice is shown when you pick it under Data.</p>
    </div>
  );
}

/**
 * Arthara: the key (saving asks for its notice first; a rejected save is shown by the dialog, which stays open), the plan, what is
 * planned and the reserve. The typed key is cleared once saved or when the dialog or Replace is cancelled.
 */
function ArtharaBlock({ settings, view, status, onSettings }: Props & { view: ArtharaView }) {
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [asking, setAsking] = useState(false);
  const { busy, error, setError, run } = useRun(onSettings);
  const { hasKey } = view;
  const running = status?.arthara.running ?? false;

  // The account is read once when the block opens with a key.
  const read = useRef(false);
  useEffect(() => {
    if (!hasKey || read.current) return;
    read.current = true;
    api.refreshArtharaAccount().then(onSettings, e => setError(errorText(e)));
  }, [hasKey, onSettings, setError]);

  // And again when a run ends (the plan line moved); without a key the settings alone are read.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) {
      (hasKey ? api.refreshArtharaAccount() : api.getSettings()).then(onSettings, e => setError(errorText(e)));
    }
    wasRunning.current = running;
  }, [running, hasKey, onSettings, setError]);

  async function agree() {
    const s = await api.saveArtharaKey(key);
    setKey('');
    setAsking(false);
    setReplacing(false);
    setError(null);
    onSettings(s);
    // A saved key whose account could not be read is asked again, so a bad key says why.
    if (s.arthara !== null && s.arthara.account === null) {
      read.current = true;
      api.refreshArtharaAccount().then(onSettings, e => setError(errorText(e)));
    }
  }

  return (
    <div className="provider-block" data-testid="provider-arthara">
      <h3>{dataProvider('arthara').name}</h3>
      {!hasKey || replacing ? (
        <div className="settings-row">
          <input type="password" aria-label="Arthara API key" data-testid="arthara-key" autoComplete="off" spellCheck={false}
            value={key} onChange={e => setKey(e.target.value)} />
          <button type="button" className="btn btn-primary" data-testid="arthara-save" disabled={busy || key.trim() === ''}
            onClick={() => setAsking(true)}>Save</button>
          {replacing && <button type="button" disabled={busy} onClick={() => { setReplacing(false); setKey(''); }}>Cancel</button>}
        </div>
      ) : (
        <div className="settings-row">
          <span className="settings-status" data-testid="arthara-key">Key saved: {view.keyMask}</span>
          <button type="button" disabled={busy} onClick={() => setReplacing(true)}>Replace</button>
          <button type="button" data-testid="arthara-remove" disabled={busy} onClick={() => run(() => api.clearArtharaKey())}>Remove</button>
        </div>
      )}
      <p className="settings-note">Removing the key stops every download and keeps what was collected.</p>
      <p className="settings-note" data-testid="arthara-account">{accountText(view.account)}</p>
      {hasKey && <FinancialsLine settings={settings} account={view.account} />}
      {hasKey && <PlannedLine settings={settings} provider="arthara" />}
      <ReserveBox testId="arthara-reserve" value={view.settings.reserve} max={ARTHARA_MAX_RESERVE} disabled={busy || !hasKey}
        note="Market requests a run leaves unspent" onSave={n => run(() => api.setArtharaSettings({ reserve: n }))} />
      {error !== null && <p className="settings-error">{error}</p>}
      {asking && <DataNoticeDialog title={ARTHARA_NOTICE_TITLE} paragraphs={artharaNoticeParagraphs()} onAgree={agree} onCancel={() => { setAsking(false); setKey(''); }} />}
    </div>
  );
}

/** Invezgo: the key row, the plan, what is planned (broker summary and order flow together) and the reserve. */
function InvezgoBlock({ settings, view, status, onSettings }: Props & { view: InvezgoView }) {
  const { busy, error, setError, run } = useRun(onSettings);
  const { hasKey } = view;

  // The account is read once when a key is there, and again after each Invezgo or order-flow run (the quota moved).
  const read = useRef(false);
  const working = (status?.invezgo.running ?? false) || (status?.orderflow.running ?? false);
  const wasWorking = useRef(working);
  useEffect(() => {
    const finished = wasWorking.current && !working;
    wasWorking.current = working;
    if (!hasKey || (read.current && !finished)) return;
    read.current = true;
    api.refreshInvezgoAccount().then(onSettings, e => setError(errorText(e)));
  }, [hasKey, working, onSettings, setError]);

  return (
    <div className="provider-block" data-testid="provider-invezgo">
      <h3>{dataProvider('invezgo').name}</h3>
      <InvezgoKeyRow view={view} onSettings={onSettings} onError={setError} />
      {hasKey && <PlannedLine settings={settings} provider="invezgo" />}
      <ReserveBox testId="invezgo-reserve" value={view.settings.reserve} max={INVEZGO_MAX_RESERVE} disabled={busy || !hasKey}
        note="Requests a run leaves unspent" onSave={n => run(() => api.setInvezgoSettings({ reserve: n }))} />
      {error !== null && <p className="settings-error">{error}</p>}
    </div>
  );
}

export function ProvidersSection(p: Props) {
  const { settings } = p;
  return (
    <section className="settings-section">
      <h2>Providers</h2>
      <p className="settings-note">Where the data comes from. What each provider supplies is chosen under Data, below.</p>
      <EodhdBlock {...p} />
      <YahooBlock {...p} />
      <IdxBlock />
      {settings.arthara !== null && <ArtharaBlock {...p} view={settings.arthara} />}
      {settings.invezgo !== null && <InvezgoBlock {...p} view={settings.invezgo} />}
    </section>
  );
}
