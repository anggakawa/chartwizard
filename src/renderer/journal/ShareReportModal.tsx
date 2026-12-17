// Share report modal: live Markdown journal report preview with Public / Coach / Full presets.
import { useEffect, useMemo, useRef, useState } from 'react';
import { buildJournalReport } from '../../shared/trading/journal-export';
import type { JournalBookDetail } from '../../shared/trading/journal-types';
import type { JournalReportPreset } from '../../shared/trading/journal-v2-types';
import { CloseIcon } from '../icons';

export type ShareReportModalProps = {
  detail: JournalBookDetail;
  onClose(): void;
};

const PRESETS: readonly { id: JournalReportPreset; label: string; hint: string }[] = [
  { id: 'public', label: 'Public', hint: 'Anonymous trade numbers' },
  { id: 'coach', label: 'Coach', hint: 'Trades, notes and metadata' },
  { id: 'full', label: 'Full', hint: 'Everything, including IDs' },
];

function fallbackCopy(text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.focus();
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}

export function ShareReportModal({ detail, onClose }: ShareReportModalProps) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [preset, setPresetState] = useState<JournalReportPreset>('public');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);

  const markdown = useMemo(
    () => buildJournalReport(detail, preset, new Date().toISOString()),
    [detail, preset],
  );

  useEffect(() => {
    modalRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  function selectPreset(next: JournalReportPreset) {
    setPresetState(next);
    setCopied(false);
    setCopyError(null);
  }

  async function handleCopy() {
    setCopyError(null);
    try {
      if (navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(markdown);
        setCopied(true);
        return;
      }
    } catch {
      // Clipboard API unavailable or denied; fall through to the textarea fallback.
    }
    if (fallbackCopy(markdown)) {
      setCopied(true);
    } else {
      setCopied(false);
      setCopyError('Copy failed. Select the preview text and copy it manually.');
    }
  }

  return (
    <div
      className="journal-modal-backdrop"
      onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        className="journal-modal journal-report-modal"
        data-testid="journal-report-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Share report"
        tabIndex={-1}
        ref={modalRef}
      >
        <div className="journal-modal-head">
          <div>
            <h2>Share report</h2>
            <span className="journal-card-sub">{detail.book.name} · {detail.book.currency}</span>
          </div>
          <button
            type="button"
            className="journal-icon-btn"
            aria-label="Close report"
            data-testid="journal-report-close"
            onClick={onClose}
          >
            <CloseIcon size={15} />
          </button>
        </div>

        <div className="journal-modal-body journal-report-body">
          <div className="journal-report-presets" role="group" aria-label="Report preset">
            {PRESETS.map(p => (
              <button
                key={p.id}
                type="button"
                className={`journal-report-preset${preset === p.id ? ' is-on' : ''}`}
                data-testid={`journal-report-preset-${p.id}`}
                aria-pressed={preset === p.id}
                title={p.hint}
                onClick={() => selectPreset(p.id)}
              >
                <b>{p.label}</b>
                <span>{p.hint}</span>
              </button>
            ))}
          </div>

          <p className="journal-insights-note">
            Public hides tickers, absolute P&amp;L and notes; Coach hides internal IDs; Full includes everything.
          </p>

          <pre className="journal-report-preview" data-testid="journal-report-preview">{markdown}</pre>

          {copyError !== null && (
            <div className="journal-form-error" role="alert">{copyError}</div>
          )}

          <div className="journal-report-actions">
            <span className="journal-report-status" role="status" data-testid="journal-report-copied" aria-live="polite">
              {copied ? 'Copied' : ''}
            </span>
            <button
              type="button"
              className="btn-primary journal-save-btn"
              data-testid="journal-report-copy"
              onClick={() => { void handleCopy(); }}
            >
              Copy Markdown
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
