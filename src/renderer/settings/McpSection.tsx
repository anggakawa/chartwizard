// Settings → AI agents (MCP): the Pro-only switch that lets AI agents (Claude Desktop, Claude Code) read the app's data, the
// snippets that connect them, when one last did, and where what it reads goes. Every rejected `api` call shows `errorText(e)`.
import { useEffect, useState } from 'react';
import type { AppStatus, McpView } from '../../shared/ipc';
import { isProState } from '../../shared/license';
import { api } from '../api';
import { errorText } from '../format';
import { LockIcon } from '../icons';

/** How long "Copied" shows after a snippet is copied. */
const COPIED_MS = 2000;

type Snippet = 'desktop' | 'code';

const pad2 = (n: number) => String(n).padStart(2, '0');

/** The status line: the last tool call in local HH:MM, or none since the app started. */
export function lastUsedText(lastUsed: number | null): string {
  if (lastUsed === null) return 'Not used yet';
  const t = new Date(lastUsed);
  return `Last used by an agent: ${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
}

type PanelProps = {
  view: McpView;
  pro: boolean;
  busy: boolean;
  /** Which snippet was just copied, for its "Copied" note. */
  copied: Snippet | null;
  onToggle(on: boolean): void;
  onToggleWrite(on: boolean): void;
  onCopy(which: Snippet, text: string): void;
  onUnlock(): void;
};

/** The section's body for a loaded view; stateless so it renders the same under a test. */
export function McpPanel({ view, pro, busy, copied, onToggle, onToggleWrite, onCopy, onUnlock }: PanelProps) {
  const toggle = (
    <label className="settings-row">
      <input type="checkbox" data-testid="mcp-toggle" checked={view.enabled} disabled={busy}
        onChange={e => onToggle(e.target.checked)} />
      <span>Allow AI agents to read Chartwizard data and change the engine thresholds</span>
    </label>
  );

  if (!pro) {
    return (
      <>
        <div className="settings-row mcp-locked">
          <span className="locked-icon"><LockIcon size={18} /></span>
          <span className="settings-note">Let AI agents such as Claude read your charts, patterns, screens and sectors. Needs Chartwizard Pro.</span>
          <button type="button" className="btn btn-primary" onClick={onUnlock}>Unlock Pro</button>
        </div>
        {/* A licence that lapsed with the switch on: the pipe stays open until it is turned off, so it can be. */}
        {view.enabled && toggle}
      </>
    );
  }

  return (
    <>
      {toggle}
      {view.enabled && (
        <>
          <label className="settings-row">
            <input type="checkbox" data-testid="mcp-write-toggle" checked={view.write} disabled={busy}
              onChange={e => onToggleWrite(e.target.checked)} />
            <span>Let AI agents make changes</span>
          </label>
          <p className="settings-note">
            Paper orders, the trade journal, the watchlist, saved screens, price alerts and starting a sync. Paper trading only: an agent can never place a real order.
          </p>
          <p className="settings-note">Claude Desktop: add this to claude_desktop_config.json, then restart Claude Desktop.</p>
          <div className="mcp-snippet">
            <pre data-testid="mcp-desktop-config">{view.desktopConfig}</pre>
            <div className="settings-row">
              <button type="button" onClick={() => onCopy('desktop', view.desktopConfig)}>Copy</button>
              {copied === 'desktop' && <span className="settings-note">Copied</span>}
            </div>
          </div>
          <p className="settings-note">Claude Code: run this once in a terminal.</p>
          <div className="mcp-snippet">
            <pre data-testid="mcp-code-command">{view.codeCommand}</pre>
            <div className="settings-row">
              <button type="button" onClick={() => onCopy('code', view.codeCommand)}>Copy</button>
              {copied === 'code' && <span className="settings-note">Copied</span>}
            </div>
          </div>
          <p className="settings-status" data-testid="mcp-last-used">{lastUsedText(view.lastUsed)}</p>
          <p className="settings-note">What an agent reads is sent to that agent&apos;s AI provider.</p>
        </>
      )}
    </>
  );
}

/** `onUnlock` brings the licence section into view. */
export function McpSection({ status, onUnlock }: { status: AppStatus | null; onUnlock(): void }) {
  const [view, setView] = useState<McpView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<Snippet | null>(null);

  // Loaded when the section mounts, which also refreshes the last use; toggling loads it again.
  useEffect(() => {
    let live = true;
    api.getMcp().then(
      v => { if (live) setView(v); },
      e => { if (live) setError(errorText(e)); },
    );
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => setCopied(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);

  function change(to: Promise<McpView>) {
    setBusy(true);
    to.then(
      v => { setView(v); setError(null); },
      e => setError(errorText(e)),
    ).finally(() => setBusy(false));
  }

  // A failed clipboard write (or no clipboard at all) shows nothing: the snippet stays on screen to copy by hand.
  const copy = (which: Snippet, text: string) => {
    Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => setCopied(which), () => {});
  };

  return (
    <section className="settings-section">
      <h2>AI agents (MCP)</h2>
      {view === null || status === null
        ? error === null && <p className="settings-note">Loading…</p>
        : <McpPanel view={view} pro={true} busy={busy} copied={copied} onToggle={on => change(api.setMcpEnabled(on))} onToggleWrite={on => change(api.setMcpWrite(on))} onCopy={copy} onUnlock={onUnlock} />}
      {error !== null && <p className="settings-error">{error}</p>}
    </section>
  );
}
