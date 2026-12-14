// Settings -> Local live feed (HTTP): enable/disable the local 127.0.0.1 HTTP ingest listener,
// configure its port, copy or rotate its pairing token, and monitor live incoming data.
import { useEffect, useState, type FormEvent } from 'react';
import { LIVE_BRIDGE_NOTICE_TITLE, liveBridgeNoticeParagraphs } from '../../shared/data-notice';
import {
  DEFAULT_LIVE_BRIDGE_PORT,
  LIVE_BRIDGE_PORT_MAX,
  LIVE_BRIDGE_PORT_MIN,
} from '../../shared/live-feed';
import { DataNoticeDialog } from '../DataNoticeDialog';
import { errorText } from '../format';
import { updateLiveBridgeSettings, useLiveBridgeView } from '../live-feed';

const COPIED_MS = 2000;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function lastSeenText(ts: number | null): string {
  if (ts === null) return 'No data received yet';
  const d = new Date(ts);
  return `Last update at ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function LiveBridgeSection() {
  const view = useLiveBridgeView();
  const [portInput, setPortInput] = useState(String(DEFAULT_LIVE_BRIDGE_PORT));
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (view) setPortInput(String(view.port));
  }, [view?.port]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(t);
  }, [copied]);

  async function apply(patch: { enabled?: boolean; port?: number; regenerateToken?: boolean }) {
    setBusy(true);
    setError(null);
    try {
      await updateLiveBridgeSettings(patch);
    } catch (e) {
      setError(errorText(e));
      throw e;
    } finally {
      setBusy(false);
    }
  }

  function handleToggle(nextEnabled: boolean) {
    if (nextEnabled) {
      setNoticeOpen(true);
    } else {
      void apply({ enabled: false }).catch(() => {});
    }
  }

  function savePort(e: FormEvent) {
    e.preventDefault();
    const parsed = Number(portInput.trim());
    if (!Number.isInteger(parsed) || parsed < LIVE_BRIDGE_PORT_MIN || parsed > LIVE_BRIDGE_PORT_MAX) {
      setError(`Port must be a whole number between ${LIVE_BRIDGE_PORT_MIN} and ${LIVE_BRIDGE_PORT_MAX}.`);
      return;
    }
    void apply({ port: parsed }).catch(() => {});
  }

  function copyToken() {
    if (!view?.token) return;
    Promise.resolve().then(() => navigator.clipboard.writeText(view.token)).then(() => setCopied(true), () => {});
  }

  return (
    <section className="settings-section" data-testid="live-bridge-section">
      <h2>Local live feed (HTTP)</h2>
      {view === null ? (
        <p className="settings-note">Loading…</p>
      ) : (
        <>
          <label className="settings-row">
            <input
              type="checkbox"
              data-testid="live-bridge-toggle"
              checked={view.enabled}
              disabled={busy}
              onChange={e => handleToggle(e.target.checked)}
            />
            <span>Listen on 127.0.0.1 for user-supplied real-time order books, tape prints, and alerts</span>
          </label>
          <p className="settings-note">
            Loopback only (this PC). Chartwizard does not fetch from any broker; connect your own local script or browser tool via <code>POST /ingest</code> with header <code>X-Bridge-Token</code>.
          </p>
          {view.enabled && (
            <>
              <form className="settings-row" onSubmit={savePort}>
                <label className="settings-row" style={{ gap: 6 }}>
                  <span className="settings-note">Endpoint</span>
                  <code>http://127.0.0.1:</code>
                  <input
                    type="number"
                    min={LIVE_BRIDGE_PORT_MIN}
                    max={LIVE_BRIDGE_PORT_MAX}
                    value={portInput}
                    disabled={busy}
                    style={{ width: 88 }}
                    aria-label="Live feed port"
                    onChange={e => setPortInput(e.target.value)}
                  />
                  <code>/ingest</code>
                </label>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || Number(portInput) === view.port}
                >
                  Save port
                </button>
              </form>
              <div className="mcp-snippet">
                <pre data-testid="live-bridge-token">{view.token}</pre>
                <div className="settings-row">
                  <button type="button" onClick={copyToken}>Copy token</button>
                  <button type="button" disabled={busy} onClick={() => void apply({ regenerateToken: true }).catch(() => {})}>Regenerate</button>
                  {copied && <span className="settings-note">Copied</span>}
                </div>
              </div>
              <p className="settings-status" data-testid="live-bridge-status">
                {view.listening
                  ? `Listening on 127.0.0.1:${view.port} · ${lastSeenText(view.lastSeenAt)} · ${view.activeOrderbooks.length} active book${view.activeOrderbooks.length === 1 ? '' : 's'} · ${view.ticksReceived.toLocaleString('en-US')} ticks · ${view.alertsReceived.toLocaleString('en-US')} alerts`
                  : 'Server not listening'}
              </p>
              {view.error && <p className="settings-error">{view.error}</p>}
              <p className="settings-note">
                Free personal-research feature. You are responsible for ensuring any external data source you connect complies with its provider&apos;s terms.
              </p>
            </>
          )}
        </>
      )}
      {error !== null && <p className="settings-error">{error}</p>}
      {noticeOpen && (
        <DataNoticeDialog
          title={LIVE_BRIDGE_NOTICE_TITLE}
          paragraphs={liveBridgeNoticeParagraphs()}
          cancelLabel="Cancel"
          onAgree={async () => {
            await apply({ enabled: true });
            setNoticeOpen(false);
          }}
          onCancel={() => setNoticeOpen(false)}
        />
      )}
    </section>
  );
}
