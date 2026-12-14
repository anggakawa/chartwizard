// Settings → Account: Chartwizard Account sign-in (Email OTP), active add-on entitlements,
// and UU PDP data-subject rights (JSON data export & permanent account erasure).
import { useEffect, useState, type FormEvent } from 'react';
import type { AccountView } from '../../shared/entitlements';
import { api } from '../api';
import { errorText } from '../format';

function formatDay(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

const ENTITLEMENT_LABELS: Record<string, string> = {
  pro_research: 'Pro Research (Scanner & Backtest)',
  arthara_live: 'Arthara Live Data',
  legacy_pro: 'Chartwizard Pro',
  cloud_alerts: 'Cloud Sync & Alerts',
};

type AccountSectionProps = {
  syncTick?: number;
  onAccountChange?: () => void;
};

export function AccountSection({ syncTick = 0, onAccountChange }: AccountSectionProps) {
  const [account, setAccount] = useState<AccountView | null>(null);
  const [email, setEmail] = useState('');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof api.getAccount !== 'function') return;
    let live = true;
    api.getAccount().then(
      v => { if (live) setAccount(v); },
      e => { if (live) setError(errorText(e)); },
    );
    return () => { live = false; };
  }, [syncTick]);

  if (account === null) return null;

  async function sendOtp(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await api.startAccountOtp(email);
      if (r.ok) {
        setChallengeId(r.challengeId);
        setMessage('A 6-digit verification code has been sent to your email.');
      } else {
        setError(`Could not send code: ${r.error}`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function verifyOtp(e: FormEvent) {
    e.preventDefault();
    if (!challengeId) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await api.verifyAccountOtp(challengeId, code);
      if (r.ok) {
        setAccount(r.account);
        setChallengeId(null);
        setCode('');
        setMessage('Signed in.');
        onAccountChange?.();
      } else {
        setError(`Verification failed: ${r.error}`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await api.refreshAccount();
      setAccount(r.account);
      if (r.ok) {
        setMessage('Entitlements refreshed.');
        onAccountChange?.();
      } else {
        setError(`Refresh failed: ${r.error ?? 'unknown'}`);
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      setAccount(await api.signOutAccount());
      setMessage('Signed out on this device.');
      onAccountChange?.();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function exportData() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const file = await api.exportAccountData();
      if (file !== null) setMessage(`Exported personal account data to ${file}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function deleteAccount() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const next = await api.deleteAccount();
      setAccount(next);
      if (!next.signedIn) {
        setMessage('Account erased under UU PDP. Local SQLite data on this PC was kept.');
        onAccountChange?.();
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const entitlements = Object.entries(account.entitlements);

  return (
    <section className="settings-section" data-testid="account-section">
      <div className="settings-section-head">
        <h2>Chartwizard Account</h2>
        <span className={`settings-badge ${account.signedIn ? 'settings-badge--ok' : 'settings-badge--muted'}`}>
          {account.signedIn ? 'Signed in' : 'Not signed in'}
        </span>
      </div>
      {!account.signedIn ? (
        <>
          <p className="settings-note">
            Sign in with a one-time email code to pay via QRIS, download paid add-ons, and manage device seats. Partners such as Arthara never receive your email (UU PDP).
          </p>
          {challengeId === null ? (
            <form className="settings-row" onSubmit={e => void sendOtp(e)}>
              <input
                type="email"
                aria-label="Account email"
                placeholder="you@example.com"
                value={email}
                disabled={busy}
                onChange={e => setEmail(e.target.value)}
              />
              <button type="submit" className="btn btn-primary" disabled={busy || !email.includes('@')}>
                Send sign-in code
              </button>
            </form>
          ) : (
            <form className="settings-row" onSubmit={e => void verifyOtp(e)}>
              <input
                type="text"
                inputMode="numeric"
                aria-label="6-digit verification code"
                placeholder="6-digit code"
                value={code}
                disabled={busy}
                onChange={e => setCode(e.target.value)}
              />
              <button type="submit" className="btn btn-primary" disabled={busy || code.trim().length < 6}>
                Verify & Sign In
              </button>
              <button type="button" disabled={busy} onClick={() => { setChallengeId(null); setCode(''); }}>
                Cancel
              </button>
            </form>
          )}
        </>
      ) : (
        <>
          <div className="account-identity">
            <strong>{account.email ?? account.userId}</strong>
            <span className="settings-note">Device ID: {account.deviceId.slice(0, 8)}…</span>
          </div>
          {entitlements.length === 0 ? (
            <p className="settings-note">No active paid add-on entitlements on this account yet.</p>
          ) : (
            <div className="entitlement-list">
              {entitlements.map(([id, ent]) => (
                <div className="entitlement-item" key={id}>
                  <div>
                    <strong>{ENTITLEMENT_LABELS[id] ?? id}</strong>
                    <span className="settings-note"> · {ent.plan} · paid until {formatDay(ent.paidUntil)}</span>
                  </div>
                  <span className={`settings-badge ${ent.state === 'active' || ent.state === 'grace' ? 'settings-badge--ok' : 'settings-badge--warn'}`}>
                    {ent.state}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="settings-row">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void refresh()}>Refresh entitlements</button>
            <button type="button" disabled={busy} onClick={() => void signOut()}>Sign out</button>
          </div>
          <details className="account-privacy">
            <summary>Privacy & data rights (UU PDP)</summary>
            <p className="settings-note">
              Export your account data as JSON or permanently erase your account from Chartwizard servers. Local SQLite databases on this PC are never deleted.
            </p>
            <div className="settings-row">
              <button type="button" disabled={busy} onClick={() => void exportData()}>Export my data (UU PDP)</button>
              <button type="button" className="btn-danger-ghost" disabled={busy} onClick={() => void deleteAccount()}>Delete account</button>
            </div>
          </details>
        </>
      )}
      {message !== null && <p className="settings-status">{message}</p>}
      {error !== null && <p className="settings-error">{error}</p>}
    </section>
  );
}
