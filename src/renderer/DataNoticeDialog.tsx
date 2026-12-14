// A data notice dialog: the data-source notice, agreed to once per provider before Chartwizard downloads from it (at start-up for the
// active provider, in Settings when switching to one not agreed to yet), and the foreign-flow notice. The wording lives in shared/data-notice.ts.
import { useEffect, useState } from 'react';
import { errorText } from './format';
import { CloseIcon } from './icons';

type Props = {
  title: string;
  paragraphs: readonly string[];
  /** Records the agreement; the dialog stays open, showing the error, when it is rejected. */
  onAgree(): Promise<unknown>;
  onCancel(): void;
  /** The dismiss button's text: Cancel when switching, Not now at start-up. */
  cancelLabel?: string;
  /** The confirm button's text: I agree for a notice, Save anyway before a costly setting. */
  agreeLabel?: string;
};

export function DataNoticeDialog({ title, paragraphs, onAgree, onCancel, cancelLabel = 'Cancel', agreeLabel = 'I agree' }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onCancel();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [onCancel]);

  function agree() {
    setBusy(true);
    onAgree().then(() => setError(null), e => { setError(errorText(e)); setBusy(false); });
  }

  return (
    <div className="modal-backdrop">
      <div className="modal notice-dialog" role="dialog" aria-modal="true" aria-labelledby="notice-title" data-testid="data-notice">
        <div className="modal-head">
          <h2 id="notice-title">{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onCancel}><CloseIcon /></button>
        </div>
        <div className="notice-dialog-body">
          {paragraphs.map(p => <p key={p}>{p}</p>)}
          {error !== null && <p className="settings-error">{error}</p>}
        </div>
        <div className="modal-foot">
          <span className="spacer" />
          <button type="button" className="btn" onClick={onCancel}>{cancelLabel}</button>
          <button type="button" className="btn btn-primary" autoFocus disabled={busy} onClick={agree}>{agreeLabel}</button>
        </div>
      </div>
    </div>
  );
}
