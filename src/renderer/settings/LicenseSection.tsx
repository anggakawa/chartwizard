// Settings → Pro Research: unified subscription & activation card supporting BOTH
// instant QRIS checkout (Sumopod) AND Lynk.id checkout / receipt / licence key activation.
// Every rejected `api` call shows `errorText(e)`.
import { useEffect, useState, type FormEvent } from 'react';
import { ENTITLEMENT_IDS, type AccountView, type PaymentOrderView } from '../../shared/entitlements';
import type { AppStatus } from '../../shared/ipc';
import { isProState, type DeviceInfo, type LicenseResult, type LicenseView } from '../../shared/license';
import { api } from '../api';
import { errorText } from '../format';
import { errorLine, PRO_PAYS_FOR, stateLine, unixToIso } from './license-text';

/** How long "Copied" shows after the key is copied. */
const COPIED_MS = 2000;

type LicenseSectionProps = {
  status: AppStatus | null;
  accountTick?: number;
  onAccountChange?: () => void;
  onJumpToAccount?: () => void;
};

export function LicenseSection({ status, accountTick = 0, onAccountChange, onJumpToAccount }: LicenseSectionProps) {
  const [view, setView] = useState<LicenseView | null>(null);
  const [account, setAccount] = useState<AccountView | null>(null);
  const [key, setKey] = useState('');                                  // the key typed in the Activate form
  const [email, setEmail] = useState('');                              // the email typed in the Claim form
  const [orderId, setOrderId] = useState('');                          // the order ID typed in the Claim form
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);   // the two PCs on the licence, listed after a `device_limit`
  const [payingPlan, setPayingPlan] = useState<'monthly' | 'yearly' | null>(null);
  const [pendingOrder, setPendingOrder] = useState<PaymentOrderView | null>(null);
  const [paymentMessage, setPaymentMessage] = useState<string | null>(null);
  const [qrisOn, setQrisOn] = useState(false);                          // whether the licence server takes QRIS now
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const licenseState = status?.license.state;

  // Reload licence view whenever the app's status says the licence state moved.
  useEffect(() => {
    let live = true;
    api.getLicense().then(
      v => { if (live) setView(v); },
      e => { if (live) setError(errorText(e)); },
    );
    return () => { live = false; };
  }, [licenseState]);

  // Keep signed-in account & Pro Research entitlement synced with AccountSection.
  useEffect(() => {
    if (typeof api.getAccount !== 'function') return;
    let live = true;
    api.getAccount().then(
      v => { if (live) setAccount(v); },
      () => {},
    );
    return () => { live = false; };
  }, [accountTick, status?.proResearch]);

  // QRIS shows only once the licence server says it takes it, so a server without payments set up never offers it.
  useEffect(() => {
    if (typeof api.getPaymentMethods !== 'function') return;
    let live = true;
    api.getPaymentMethods().then(
      m => { if (live) setQrisOn(m.qris); },
      () => { if (live) setQrisOn(false); },
    );
    return () => { live = false; };
  }, [accountTick]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  // Poll pending Sumopod QRIS payment every 4 seconds until completed/failed/expired.
  useEffect(() => {
    if (!pendingOrder || pendingOrder.status !== 'pending' || typeof api.getProPaymentStatus !== 'function') return;
    let live = true;
    const poll = async () => {
      try {
        const next = await api.getProPaymentStatus(pendingOrder.orderId);
        if (!live) return;
        setPendingOrder(next);
        if (next.status === 'completed') {
          if (typeof api.getAccount === 'function') {
            const updated = await api.getAccount();
            if (live) setAccount(updated);
          }
          if (live) {
            setPaymentMessage('Payment confirmed! Pro Research is now active — install it in Add-ons & Marketplace below.');
            setError(null);
            onAccountChange?.();
          }
        } else if (next.status === 'failed' || next.status === 'expired') {
          setError(`Payment ${next.orderId} ${next.status}. You can start a new QRIS payment anytime.`);
        }
      } catch {
        // Ignore transient network errors while polling; user can also click Check status.
      }
    };
    const timer = setInterval(() => { void poll(); }, 4000);
    return () => { live = false; clearInterval(timer); };
  }, [pendingOrder?.orderId, pendingOrder?.status]);

  function run(call: () => Promise<LicenseResult | LicenseView>) {
    setBusy(true);
    call().then(
      r => {
        if (!('ok' in r)) { setView(r); setDevices(null); setError(null); return; }
        setView(r.license);
        setDevices(!r.ok && r.error === 'device_limit' ? r.devices ?? [] : null);
        setError(r.ok ? null : errorLine(r));
      },
      e => setError(errorText(e)),
    ).finally(() => setBusy(false));
  }

  async function startQrisPayment(plan: 'monthly' | 'yearly') {
    if (typeof api.createProPayment !== 'function') return;
    setPayingPlan(plan);
    setError(null);
    setPaymentMessage(null);
    try {
      const order = await api.createProPayment(plan);
      setPendingOrder(order);
      setPaymentMessage(`QRIS checkout opened in your browser (Order ${order.orderId}). Waiting for confirmation…`);
    } catch (err) {
      const text = errorText(err);
      if (text.includes('payments_not_configured')) {
        setQrisOn(false);
        setError('QRIS is not available yet. Buy via Lynk.id instead.');
      } else {
        setError(text);
      }
    } finally {
      setPayingPlan(null);
    }
  }

  async function checkQrisPayment() {
    if (!pendingOrder || typeof api.getProPaymentStatus !== 'function') return;
    setBusy(true);
    setError(null);
    try {
      const next = await api.getProPaymentStatus(pendingOrder.orderId);
      setPendingOrder(next);
      if (next.status === 'completed') {
        if (typeof api.getAccount === 'function') setAccount(await api.getAccount());
        setPaymentMessage('Payment confirmed! Pro Research is now active — install it in Add-ons & Marketplace below.');
        onAccountChange?.();
      } else if (next.status === 'pending') {
        setPaymentMessage(`Order ${next.orderId} is still waiting for QRIS payment.`);
      } else {
        setError(`Payment ${next.orderId} ${next.status}.`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function reopenQrisLink() {
    if (!pendingOrder || typeof api.openProPaymentLink !== 'function') return;
    setError(null);
    try {
      await api.openProPaymentLink(pendingOrder.orderId);
    } catch (err) {
      setError(errorText(err));
    }
  }

  const submit = (e: FormEvent) => { e.preventDefault(); run(() => api.activateLicense(key)); };
  const submitClaim = (e: FormEvent) => { e.preventDefault(); run(() => api.claimLicense(email, orderId)); };

  // A failed clipboard write (or no clipboard at all) shows nothing: the key stays on screen to copy by hand.
  const copyKey = (k: string) => { Promise.resolve().then(() => navigator.clipboard.writeText(k)).then(() => setCopied(true), () => {}); };

  if (view === null) {
    return (
      <section className="settings-section">
        <h2>Pro Research</h2>
        <p className={error === null ? 'settings-note' : 'settings-error'}>{error ?? 'Loading…'}</p>
      </section>
    );
  }

  const keyPro = isProState(view.state);
  const proEnt = account?.entitlements[ENTITLEMENT_IDS.proResearch];
  const accountPro = proEnt !== undefined && (proEnt.state === 'active' || proEnt.state === 'grace');
  const activePro = keyPro || accountPro || (status?.proResearch ?? false);
  // An invalid token has been deleted already, so there is nothing to refresh or sign out of.
  const signedOut = view.state === 'none' || view.state === 'invalid';
  const storedKey = signedOut ? null : view.key;
  // Release with the key being typed, or else the one this PC activated with.
  const releaseKey = key.trim() !== '' ? key : view.key ?? '';
  // A pending order keeps the card, so its status stays visible even if the server stops taking QRIS meanwhile.
  const hasQrisApi = typeof api.createProPayment === 'function' && (qrisOn || pendingOrder !== null);
  const signedInAccount = account?.signedIn ?? false;

  return (
    <section className="settings-section" data-testid="pro-research-section">
      <div className="settings-section-head">
        <h2>Pro Research (Scanner & Backtest)</h2>
        <span className={`settings-badge ${activePro ? 'settings-badge--ok' : 'settings-badge--muted'}`}>
          {activePro ? 'Active' : 'Free preview'}
        </span>
      </div>
      <p className="settings-status" data-testid="license-state">
        {!keyPro && accountPro && proEnt
          ? `Pro Research (${proEnt.plan}) active on ${account?.email ?? 'your account'} until ${unixToIso(proEnt.paidUntil)}.`
          : stateLine(view)}
      </p>
      <p className="settings-note">
        Unlocks unlimited Daily/Weekly Scanner results, Intraday Scanner (1h/4h), full Pattern Backtest stats, Signal Drilldown, and Exit-Rule Strategy replay. {hasQrisApi ? 'Pay via instant QRIS or Lynk.id — both unlock the same Pro Research features.' : 'Buy via Lynk.id.'}
      </p>

      <div className="payment-methods-grid">
        {hasQrisApi && (
          <div className="payment-method-card payment-method-card--primary" data-testid="pro-payment-box">
            <div className="addon-subsection-head">
              <h3>Option 1 · Instant QRIS (Sumopod)</h3>
              <span className="settings-badge settings-badge--accent">Auto-activate</span>
            </div>
            {signedInAccount ? (
              <>
                <p className="settings-note">
                  Linked directly to <strong>{account?.email ?? 'your account'}</strong>. Activates automatically after QRIS payment.
                </p>
                <div className="settings-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || payingPlan !== null}
                    onClick={() => void startQrisPayment('monthly')}
                  >
                    {payingPlan === 'monthly' ? 'Creating QRIS…' : `${activePro ? 'Renew' : 'Pay'} Monthly · Rp 149.000`}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy || payingPlan !== null}
                    onClick={() => void startQrisPayment('yearly')}
                  >
                    {payingPlan === 'yearly' ? 'Creating QRIS…' : `${activePro ? 'Renew' : 'Pay'} Yearly · Rp 1.490.000`}
                  </button>
                </div>
              </>
            ) : (
              <div className="settings-row">
                <span className="settings-note">Sign in to your Chartwizard Account above to pay instantly with QRIS.</span>
                {onJumpToAccount && (
                  <button type="button" className="btn btn-primary" onClick={onJumpToAccount}>Sign in</button>
                )}
              </div>
            )}
            {pendingOrder !== null && (
              <div className="payment-order-card" data-testid="pro-payment-order">
                <div className="addon-card-top">
                  <div className="addon-card-title">
                    <strong>Order {pendingOrder.orderId}</strong>
                    <span className="settings-note">Rp {pendingOrder.amount.toLocaleString('id-ID')} ({pendingOrder.plan})</span>
                    <span className={`settings-badge ${pendingOrder.status === 'completed' ? 'settings-badge--ok' : pendingOrder.status === 'pending' ? 'settings-badge--warn' : 'settings-badge--danger'}`}>
                      {pendingOrder.status === 'pending' ? 'Waiting for QRIS' : pendingOrder.status}
                    </span>
                  </div>
                  {pendingOrder.status === 'pending' && (
                    <div className="addon-card-actions">
                      <button type="button" disabled={busy} onClick={() => void reopenQrisLink()}>Open QRIS page</button>
                      <button type="button" disabled={busy} onClick={() => void checkQrisPayment()}>Check status</button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="payment-method-card">
          <div className="addon-subsection-head">
            <h3>{hasQrisApi ? 'Option 2 · Buy via Lynk.id' : 'Buy via Lynk.id'}</h3>
            <span className="settings-badge settings-badge--muted">Receipt or Key</span>
          </div>
          <div className="settings-row">
            <button type="button" className="btn btn-primary" onClick={() => { api.openLicenseLink('monthly').catch(e => setError(errorText(e))); }}>Buy monthly</button>
            <button type="button" className="btn btn-primary" onClick={() => { api.openLicenseLink('yearly').catch(e => setError(errorText(e))); }}>Buy yearly</button>
            {!signedOut && <span className="settings-note">Bought a renewal? Choose Refresh.</span>}
          </div>
          {!keyPro && (
            <>
              <p className="settings-note">Bought on Lynk? Enter the email you paid with and the order ID from your Lynk receipt.</p>
              <form className="settings-row license-claim" noValidate onSubmit={submitClaim}>
                <input type="email" aria-label="Email used to pay" placeholder="Email used to pay" autoComplete="email" spellCheck={false}
                  value={email} onChange={e => setEmail(e.target.value)} />
                <input type="text" aria-label="Order ID" placeholder="Order ID" autoComplete="off" spellCheck={false}
                  value={orderId} onChange={e => setOrderId(e.target.value)} />
                <button type="submit" className="btn btn-primary" disabled={busy}>Activate</button>
              </form>
              <p className="settings-note">Have a licence key from your first PC, or one we sent you? Enter it instead.</p>
              <form className="settings-row license-form" noValidate onSubmit={submit}>
                <input type="text" aria-label="Licence key" placeholder="Licence key" autoComplete="off" spellCheck={false}
                  value={key} onChange={e => setKey(e.target.value)} />
                <button type="submit" disabled={busy}>Activate with key</button>
              </form>
            </>
          )}
          {storedKey !== null && (
            <div className="settings-row">
              <span className="settings-note">Licence key</span>
              <span className="license-key" data-testid="license-key">{storedKey}</span>
              <button type="button" onClick={() => copyKey(storedKey)}>Copy</button>
              {copied && <span className="settings-note">Copied</span>}
            </div>
          )}
          {!signedOut && (
            <div className="settings-row">
              <button type="button" disabled={busy} onClick={() => run(() => api.refreshLicense())}>Refresh</button>
              <button type="button" disabled={busy} onClick={() => run(() => api.signOutLicense())}>Sign out</button>
            </div>
          )}
          {devices !== null && (
            <ul className="license-devices">
              {devices.map(d => (
                <li key={d.deviceId} className="settings-row">
                  <span>{d.name}</span>
                  <span className="settings-note">last seen {unixToIso(d.lastSeen)}</span>
                  <button type="button" disabled={busy} onClick={() => run(() => api.releaseDevice(releaseKey, d.deviceId))}>Release</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <p className="settings-note">{PRO_PAYS_FOR}</p>
      {paymentMessage !== null && <p className="settings-status">{paymentMessage}</p>}
      {error !== null && <p className="settings-error">{error}</p>}
      <p><button type="button" className="link-button" onClick={() => { api.openLicenseLink('support').catch(e => setError(errorText(e))); }}>Contact support</button></p>
    </section>
  );
}
